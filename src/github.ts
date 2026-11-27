// GitHub Actions client. Produces the same Snapshot as the Jenkins client:
//   workflow run -> build, run's jobs -> stages, run actor -> culprit.
// GitHub has no "health score": it is the success rate of the last 5 finished runs.
// Rate limits (60 req/h anonymous, 5000 with a token) are read from the response headers
// and turned into a minimum polling delay.
import type { ApiError, BuildDetail, BuildInfo, DataSource, ErrorKind, HistoryItem, Snapshot, Stage, StageState } from './types.js';
import { POLL } from './config.js';
import { clamp, withTimeout } from './util.js';

interface GhRun {
  id: number;
  run_number: number;
  head_branch?: string | null;
  workflow_id?: number;
  name?: string | null;
  status: string | null;
  conclusion: string | null;
  actor?: { login: string } | null;
  triggering_actor?: { login: string } | null;
  run_started_at?: string | null;
  created_at?: string;
  updated_at?: string;
}
interface GhJob { name: string; status: string; conclusion: string | null }

export interface GithubConfig {
  repo: string;       // owner/name
  workflow: string;   // workflow file name or id; empty = all workflows
  branch: string;     // empty = all branches
  token: string;      // optional; raises the rate limit to 5000/h
  timeoutMs?: number;
}

const API = 'https://api.github.com';
const MAX_BODY = 150000; // bytes (heap 512 KiB: a parsed body takes ~2x its size on top of the app)
const LOW_QUOTA = 12;    // requests kept for polling

const netKind = (msg: string): ErrorKind => (msg === 'timeout' ? 'timeout' : /invalid url|bad url/i.test(msg) ? 'badurl' : 'network');

function apiError(kind: ErrorKind, message: string): ApiError {
  const e = new Error(message) as ApiError;
  e.kind = kind;
  return e;
}

/** Jenkins-style result names so scenes need no provider knowledge. */
export function mapRunResult(status: string | null, conclusion: string | null): string | null {
  if (status !== 'completed') return null;
  switch (conclusion) {
    case 'success': return 'SUCCESS';
    case 'failure':
    case 'timed_out':
    case 'startup_failure': return 'FAILURE';
    case 'cancelled': return 'ABORTED';
    case 'action_required': return 'UNSTABLE';
    default: return 'NOT_BUILT'; // neutral, skipped, stale
  }
}

export function mapJob(j: GhJob): Stage {
  let state: StageState = 'pending';
  if (j.status === 'completed') {
    if (j.conclusion === 'success' || j.conclusion === 'neutral') state = 'done';
    else if (j.conclusion === 'skipped') state = 'pending';
    else state = 'failed'; // failure, timed_out, cancelled, ...
  } else if (j.status === 'in_progress') state = 'active';
  return { name: j.name, state };
}

const firstBad = (stages: Stage[]): string | null => {
  for (const s of stages) if (s.state === 'failed') return s.name;
  return null;
};

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return isNaN(t) ? null : t;
}

export function createGithubClient(cfg: GithubConfig): DataSource {
  const timeoutMs = cfg.timeoutMs ?? POLL.timeoutMs;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'busy-bar-ci-weather', // GitHub rejects requests without one
  };
  if (cfg.token) headers.Authorization = 'Bearer ' + cfg.token;

  // Without a workflow the runs of ALL workflows, branches and events are mixed (numbers from
  // different series, PR / dependabot noise). So by default we follow what GitHub shows for the
  // repository: the default branch, push events, and the workflow of its newest run.
  let defaultBranch: string | null = null;
  let pinned: { id: number; name: string } | null = null;
  let relaxed = false; // filters returned nothing -> retry once without them

  const runsPath = (): string => {
    if (cfg.workflow) return '/repos/' + cfg.repo + '/actions/workflows/' + encodeURIComponent(cfg.workflow) + '/runs';
    if (pinned) return '/repos/' + cfg.repo + '/actions/workflows/' + String(pinned.id) + '/runs';
    return '/repos/' + cfg.repo + '/actions/runs';
  };
  // 5 runs ~ 45 KiB of JSON (every run carries two repository objects): that parses inside the heap.
  // Big repositories send ~25 KiB per run: when the list is refused as too big, ask for fewer runs.
  let pageSize = 5;
  const runsQuery = (): string => {
    let q = '?per_page=' + String(pageSize) + '&exclude_pull_requests=true';
    const branch = relaxed ? '' : cfg.branch || defaultBranch || '';
    if (branch) q += '&branch=' + encodeURIComponent(branch);
    if (!cfg.workflow && !pinned && !relaxed) q += '&event=push';
    return q;
  };

  let remaining: number | null = null;
  let resetMs: number | null = null;
  const runs: Record<number, GhRun> = {};                 // run_number -> run (last list)
  const jobsCache: Record<number, Stage[]> = {};          // run id -> stages, finished runs only

  async function getJson<T>(path: string): Promise<T> {
    let res: Response;
    try {
      res = await withTimeout(fetch(API + path, { headers }), timeoutMs);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw apiError(netKind(msg), msg);
    }
    const h = res.headers && typeof res.headers.get === 'function' ? res.headers : null;
    if (h) {
      const rem = h.get('x-ratelimit-remaining');
      const rst = h.get('x-ratelimit-reset');
      if (rem !== null) remaining = parseInt(rem, 10);
      if (rst !== null) resetMs = parseInt(rst, 10) * 1000;
      const len = h.get('content-length');
      // the JS heap cannot take a huge body: refuse it instead of crashing the app
      if (len !== null && parseInt(len, 10) > MAX_BODY) throw apiError('toobig', 'body ' + len);
    }
    if (res.status === 429 || (res.status === 403 && remaining === 0)) throw apiError('ratelimit', 'rate limit');
    if (res.status === 401 || res.status === 403) throw apiError('auth', 'HTTP ' + String(res.status));
    if (res.status === 404) throw apiError('notfound', 'HTTP 404'); // also what GitHub says for a private repo without a token
    if (!res.ok) throw apiError('http', 'HTTP ' + String(res.status));
    try {
      return (await withTimeout(res.json(), timeoutMs)) as T;
    } catch {
      throw apiError('parse', 'bad JSON');
    }
  }

  async function stagesOf(run: GhRun): Promise<Stage[]> {
    const cached = jobsCache[run.id];
    if (cached) return cached;
    const d = await getJson<{ jobs?: GhJob[] }>('/repos/' + cfg.repo + '/actions/runs/' + String(run.id) + '/jobs?per_page=20');
    const stages = (d.jobs ?? []).map(mapJob);
    if (run.status === 'completed') {
      const keys = Object.keys(jobsCache);
      if (keys.length >= 12) delete jobsCache[Number(keys[0])]; // bounded memory
      jobsCache[run.id] = stages;
    }
    return stages;
  }

  const finishedOf = (r: GhRun): number | null => (r.status === 'completed' ? ms(r.updated_at) : null);
  const durationOf = (r: GhRun): number | null => {
    const a = ms(r.run_started_at);
    const b = finishedOf(r);
    return a !== null && b !== null && b > a ? b - a : null;
  };

  const culpritOf = (r: GhRun): string | null =>
    (r.triggering_actor && r.triggering_actor.login) || (r.actor && r.actor.login) || null;

  async function getRuns(): Promise<GhRun[]> {
    for (;;) {
      try {
        return (await getJson<{ workflow_runs?: GhRun[] }>(runsPath() + runsQuery())).workflow_runs ?? [];
      } catch (e) {
        if ((e as ApiError).kind !== 'toobig' || pageSize <= 1) throw e;
        pageSize = pageSize > 3 ? 3 : pageSize - 1; // 5 -> 3 -> 2 -> 1
      }
    }
  }

  async function fetchSnapshot(): Promise<Snapshot> {
    if (!cfg.branch && defaultBranch === null) {
      const repo = await getJson<{ default_branch?: string }>('/repos/' + cfg.repo);
      defaultBranch = repo.default_branch ?? '';
    }
    let list = await getRuns();
    if (list.length === 0 && !relaxed && (cfg.branch || defaultBranch || !cfg.workflow)) {
      relaxed = true; // e.g. a workflow that only runs on pull requests
      list = await getRuns();
    }
    if (!cfg.workflow && !pinned && list[0] && list[0].workflow_id !== undefined) {
      const first = list[0];
      pinned = { id: first.workflow_id as number, name: first.name ?? 'workflow' };
      if (list.some((r) => r.workflow_id !== first.workflow_id)) { // mixed series: keep one workflow
        list = await getRuns();
      }
    }
    for (const r of list) runs[r.run_number] = r;
    const sorted = [...list].sort((a, b) => a.run_number - b.run_number); // old -> new
    const history: HistoryItem[] = sorted.map((r): HistoryItem => ({
      number: r.run_number, result: mapRunResult(r.status, r.conclusion), building: r.status !== 'completed',
      culprit: culpritOf(r), finishedAt: finishedOf(r), durationMs: durationOf(r), branch: r.head_branch ?? null,
    }));

    // "weather": success rate of the last 5 finished runs
    const done = sorted.filter((r) => r.status === 'completed' && r.conclusion !== 'cancelled' && r.conclusion !== 'skipped').slice(-5);
    const health = done.length > 0
      ? Math.round((done.filter((r) => r.conclusion === 'success').length / done.length) * 100) : null;

    const snap: Snapshot = {
      job: (cfg.repo.split('/').pop() ?? cfg.repo) + (pinned ? ' ' + pinned.name : ''), health, build: null, stages: [],
      activeName: null, failedStage: null, history, demo: false,
    };
    const latest = list[0];
    if (!latest) return snap;

    const building = latest.status !== 'completed';
    const build: BuildInfo = {
      number: latest.run_number, building, result: mapRunResult(latest.status, latest.conclusion),
      percent: null, elapsedMs: null, etaMs: null, culprit: culpritOf(latest),
      finishedAt: finishedOf(latest), durationMs: durationOf(latest), branch: latest.head_branch ?? null,
    };
    snap.build = build;
    const stages = await stagesOf(latest);
    snap.stages = stages;

    if (building) {
      let doneCount = 0;
      for (const s of stages) {
        if (s.state === 'done') doneCount++;
        if (s.state === 'active' && !snap.activeName) snap.activeName = s.name;
      }
      if (!snap.activeName) snap.activeName = latest.status === 'queued' ? 'QUEUED' : (stages[Math.min(doneCount, stages.length - 1)]?.name ?? 'RUNNING');

      const started = ms(latest.run_started_at) ?? ms(latest.created_at);
      if (started !== null) {
        const e = Date.now() - started; // device clock may drift -> sanity check
        if (e >= 0 && e < 86400000) build.elapsedMs = e;
      }
      // estimate = average duration of the recent successful runs
      let sum = 0;
      let n = 0;
      for (const r of sorted) {
        const a = ms(r.run_started_at);
        const b = ms(r.updated_at);
        if (r.conclusion === 'success' && a !== null && b !== null && b > a) { sum += b - a; n++; }
      }
      const est = n > 0 ? sum / n : 0;
      if (build.elapsedMs !== null && est > 0) {
        build.etaMs = Math.max(0, Math.round(est - build.elapsedMs));
        build.percent = clamp(Math.floor((build.elapsedMs / est) * 100), 0, 99);
      } else if (stages.length > 0) {
        build.percent = Math.floor((doneCount / stages.length) * 100);
      }
    } else if (build.result === 'FAILURE' || build.result === 'UNSTABLE') {
      snap.failedStage = firstBad(stages);
    }
    return snap;
  }

  /** Jobs of an older run, for the wheel-driven "last 5" browser. */
  async function fetchDetail(number: number): Promise<BuildDetail> {
    const run = runs[number];
    if (!run) throw apiError('notfound', 'unknown run #' + String(number));
    const base = {
      number, result: mapRunResult(run.status, run.conclusion), building: run.status !== 'completed', culprit: culpritOf(run),
    };
    // Scrolling through old runs must not eat the quota the polling needs: when little is left the
    // bar falls back to one segment in the run's colour (`partial`, not cached, retried later).
    if (!jobsCache[run.id] && remaining !== null && remaining <= LOW_QUOTA) {
      return { ...base, stages: [], failedStage: null, partial: true };
    }
    const stages = await stagesOf(run);
    return { ...base, stages, failedStage: firstBad(stages) };
  }

  /** Spread the remaining quota over the time until it resets (with 30 % headroom). */
  function minDelayMs(): number {
    if (remaining === null || resetMs === null) return 0;
    const left = Math.max(0, resetMs - Date.now());
    if (remaining <= 2) return left + 1000;
    return Math.ceil((left / remaining) * 1.3);
  }

  return { fetchSnapshot, fetchDetail, minDelayMs };
}
