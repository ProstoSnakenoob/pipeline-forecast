// Jenkins REST client. Produces a normalised Snapshot (see types.ts).
import type { ApiError, BuildDetail, BuildInfo, DataSource, ErrorKind, HistoryItem, Snapshot, Stage, StageState } from './types.js';
import { POLL } from './config.js';
import { clamp, toBase64, withTimeout } from './util.js';

interface JenkinsStage { name: string; status: string }
interface WfDescribe { durationMillis?: number; stages?: JenkinsStage[] }
interface JobJson {
  displayName?: string;
  healthReport?: { score: number }[];
  lastBuild?: { number: number } | null;
  builds?: BuildJson[];
}
interface BuildJson {
  number: number;
  building?: boolean;
  result?: string | null;
  timestamp?: number;
  estimatedDuration?: number;
  duration?: number;
  culprits?: { fullName: string }[];
  changeSets?: { items?: { author?: { fullName: string } }[] }[];
}

export interface JenkinsConfig {
  url: string;
  job: string;
  user: string;
  token: string;
  timeoutMs?: number;
}

/** Why a fetch() threw: the device runtime says "Invalid URL" for malformed addresses. */
const netKind = (msg: string): ErrorKind => (msg === 'timeout' ? 'timeout' : /invalid url|bad url/i.test(msg) ? 'badurl' : 'network');

function apiError(kind: ErrorKind, message: string): ApiError {
  const e = new Error(message) as ApiError;
  e.kind = kind;
  return e;
}

function mapStage(s: JenkinsStage): Stage {
  let state: StageState = 'pending';
  if (s.status === 'SUCCESS') state = 'done';
  else if (s.status === 'IN_PROGRESS' || s.status === 'PAUSED_PENDING_INPUT') state = 'active';
  else if (s.status === 'FAILED' || s.status === 'ABORTED') state = 'failed';
  else if (s.status === 'UNSTABLE') state = 'unstable';
  return { name: s.name, state };
}

function firstBad(stages: Stage[]): string | null {
  for (const s of stages) if (s.state === 'failed' || s.state === 'unstable') return s.name;
  return null;
}

function culpritOf(b: BuildJson): string | null {
  const c = b.culprits;
  if (c && c.length > 0 && c[0]) return c[0].fullName;
  for (const set of b.changeSets ?? []) {
    const first = set.items && set.items[0];
    if (first && first.author) return first.author.fullName;
  }
  return null;
}

/** `?tree=...` with every special character percent-encoded: raw [ ] { } are rejected by strict URL parsers. */
const treeQuery = (spec: string): string => '?tree=' + encodeURIComponent(spec);

export function createJenkinsClient(cfg: JenkinsConfig): DataSource {
  const root = cfg.url.replace(/\/+$/, '');
  const jobPath = cfg.job.split('/').filter((p) => p.length > 0)
    .map((p) => 'job/' + encodeURIComponent(p)).join('/');
  const base = root + '/' + jobPath;
  const timeoutMs = cfg.timeoutMs ?? POLL.timeoutMs;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (cfg.user && cfg.token) headers.Authorization = 'Basic ' + toBase64(cfg.user + ':' + cfg.token);

  // Caches keep the request count low: the pipeline "template" and the failed stage
  // only change when a new build number appears.
  let template = { build: -1, names: [] as string[] };
  let lastStages = { build: -1, stages: [] as Stage[] };
  const details: Record<number, BuildDetail> = {}; // finished builds only, bounded below


  async function getJson<T>(path: string, optional: true): Promise<T | null>;
  async function getJson<T>(path: string, optional?: false): Promise<T>;
  async function getJson<T>(path: string, optional = false): Promise<T | null> {
    let res: Response;
    try {
      res = await withTimeout(fetch(base + path, { headers }), timeoutMs);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw apiError(netKind(msg), msg);
    }
    if (res.status === 401 || res.status === 403) {
      // Diagnostics without secrets: did we send credentials, and who does Jenkins think we are?
      const who = res.headers && typeof res.headers.get === 'function' ? res.headers.get('x-you-are-authenticated-as') : null;
      console.error('jenkins: HTTP ' + String(res.status) + ' for ' + path.split('?')[0]
        + '; credentials sent: ' + (headers.Authorization ? 'yes (user ' + String(cfg.user.length) + ' chars, token ' + String(cfg.token.length) + ' chars)' : 'NO (user or token empty)')
        + '; Jenkins sees: ' + (who ?? 'unknown') + '; base64 self-check: ' + toBase64('Man') + ' (expect TWFu)');
      throw apiError('auth', 'HTTP ' + String(res.status));
    }
    if (res.status === 404) {
      if (optional) return null; // e.g. freestyle job without /wfapi
      throw apiError('notfound', 'HTTP 404');
    }
    if (!res.ok) throw apiError('http', 'HTTP ' + String(res.status));
    try {
      return (await withTimeout(res.json(), timeoutMs)) as T;
    } catch {
      throw apiError('parse', 'bad JSON'); // usually a login page instead of JSON
    }
  }

  async function stageTemplate(buildNo: number): Promise<string[]> {
    if (template.build === buildNo) return template.names;
    let names: string[] = [];
    try {
      const d = await getJson<WfDescribe>('/lastCompletedBuild/wfapi/describe', true);
      if (d && d.stages) names = d.stages.map((s) => s.name);
    } catch { /* best effort: the bar just shows fewer pending segments */ }
    template = { build: buildNo, names };
    return names;
  }

  async function fetchSnapshot(): Promise<Snapshot> {
    if (!/^https?:\/\/[^\s/]+/i.test(root)) throw apiError('badurl', 'bad Jenkins URL: ' + root);
    // 1) job -> health "weather" + last 10 builds for the trend page
    const job = await getJson<JobJson>(
      '/api/json' + treeQuery('displayName,healthReport[score],lastBuild[number],builds[number,result,building,timestamp,duration,culprits[fullName],changeSets[items[author[fullName]]]]{0,5}'));
    const health = job.healthReport && job.healthReport.length > 0 && job.healthReport[0]
      ? job.healthReport[0].score : null;
    const history: HistoryItem[] = (job.builds ?? [])
      .map((b): HistoryItem => ({
        number: b.number, result: b.result ?? null, building: !!b.building, culprit: culpritOf(b), branch: null,
        finishedAt: !b.building && b.timestamp && typeof b.duration === 'number' ? b.timestamp + b.duration : null,
        durationMs: !b.building && typeof b.duration === 'number' && b.duration > 0 ? b.duration : null,
      }))
      .sort((a, b) => a.number - b.number);
    const snap: Snapshot = {
      job: job.displayName || cfg.job, health, build: null, stages: [],
      activeName: null, failedStage: null, history, demo: false,
    };
    if (!job.lastBuild) return snap;

    // 2) last build -> state, culprit, timing
    const b = await getJson<BuildJson>(
      '/lastBuild/api/json' + treeQuery('number,building,result,timestamp,duration,estimatedDuration,culprits[fullName],changeSets[items[author[fullName]]]'));
    const build: BuildInfo = {
      number: b.number, building: !!b.building, result: b.result ?? null,
      percent: null, elapsedMs: null, etaMs: null, culprit: culpritOf(b),
      finishedAt: !b.building && b.timestamp && typeof b.duration === 'number' ? b.timestamp + b.duration : null,
      durationMs: !b.building && typeof b.duration === 'number' && b.duration > 0 ? b.duration : null,
      branch: null,
    };
    snap.build = build;

    if (build.building) {
      // 3) pipeline stages (wfapi lists only stages started so far -> pad with the last good run)
      const d = await getJson<WfDescribe>('/lastBuild/wfapi/describe', true);
      const stages: Stage[] = d && d.stages ? d.stages.map(mapStage) : [];
      const names = await stageTemplate(b.number);
      for (let i = stages.length; i < names.length; i++) stages.push({ name: names[i] as string, state: 'pending' });
      snap.stages = stages;

      let done = 0;
      for (const s of stages) {
        if (s.state === 'done') done++;
        if (s.state === 'active' && !snap.activeName) snap.activeName = s.name;
      }
      if (!snap.activeName && stages.length > 0) {
        snap.activeName = (stages[Math.min(done, stages.length - 1)] as Stage).name;
      }

      if (d && typeof d.durationMillis === 'number') build.elapsedMs = d.durationMillis;
      else if (b.timestamp) {
        const e = Date.now() - b.timestamp; // device clock may drift -> sanity check
        if (e >= 0 && e < 86400000) build.elapsedMs = e;
      }
      const est = b.estimatedDuration ?? 0;
      if (build.elapsedMs !== null && est > 0) build.etaMs = Math.max(0, est - build.elapsedMs);
      if (build.elapsedMs !== null && est > 0) {
        build.percent = clamp(Math.floor((build.elapsedMs / est) * 100), 0, 99);
      } else if (stages.length > 0) {
        build.percent = Math.floor((done / stages.length) * 100);
      }
    } else {
      // Finished build: its stages feed the Start-button "deploy" view (once per build number).
      if (lastStages.build !== b.number) {
        const d = await getJson<WfDescribe>('/lastBuild/wfapi/describe', true);
        lastStages = { build: b.number, stages: d && d.stages ? d.stages.map(mapStage) : [] };
      }
      snap.stages = lastStages.stages;
      if (build.result === 'FAILURE' || build.result === 'UNSTABLE') snap.failedStage = firstBad(lastStages.stages);
    }
    return snap;
  }

  /** Stages / culprit of one build, for the wheel-driven "last 5" browser. */
  async function fetchDetail(number: number): Promise<BuildDetail> {
    const cached = details[number];
    if (cached) return cached;
    const b = await getJson<BuildJson>(
      '/' + String(number) + '/api/json' + treeQuery('number,building,result,culprits[fullName],changeSets[items[author[fullName]]]'));
    const d = await getJson<WfDescribe>('/' + String(number) + '/wfapi/describe', true);
    const stages = d && d.stages ? d.stages.map(mapStage) : [];
    const detail: BuildDetail = {
      number, result: b.result ?? null, building: !!b.building, stages,
      failedStage: firstBad(stages), culprit: culpritOf(b),
    };
    if (!detail.building) {
      const keys = Object.keys(details);
      if (keys.length >= 12) delete details[Number(keys[0])]; // keep memory bounded
      details[number] = detail;
    }
    return detail;
  }

  return { fetchSnapshot, fetchDetail };
}
