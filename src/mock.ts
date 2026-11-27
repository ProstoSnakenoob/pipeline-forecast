// Demo Mode: eight scenarios that together show every screen.
// Nothing advances by itself: Start (or the wheel) steps to the next / previous scenario, and the
// current one loops its little animation until you move on.
//
//  1 SUNNY    main screen: sun, last 5 builds
//  2 BUILD    build #143: five stages turn green, LED blue
//  3 WEATHER  weather tour: sun+cloud -> cloud -> rain -> storm
//  4 WHEEL    last 5 builds, stops on the failed #140 (FAIL: PACKAGE)
//  5 INFO     who ran each of the last five builds
//  6 FAIL     build #144 dies in TEST -> alert, LED red
//  7 FIXED    #145 is green again -> "FIXED!" flash, LED green
//  8 MISSED   #146 passed unseen -> fast stage replay, then the new diamond pops
import type { BuildDetail, DemoSource, HistoryItem, Snapshot, Stage } from './types.js';

const NAMES = ['Checkout', 'Build', 'Test', 'Package', 'Deploy'];
const JOB = 'DEMO-pipeline';

function resultOf(n: number): string {
  return n === 144 || n % 7 === 0 ? 'FAILURE' : 'SUCCESS';
}
/** Index of the stage that fails in a failed demo build. */
function failIndex(n: number): number {
  return n === 144 ? 2 : 1 + (n % 3);
}

const PEOPLE = ['maria.d', 'alex.k', 'ivan.u'];

function itemFor(n: number, latest: number, building: boolean): HistoryItem {
  const failed = resultOf(n) === 'FAILURE';
  return {
    number: n, result: building ? null : resultOf(n), building,
    culprit: failed ? 'alex.k' : (PEOPLE[n % PEOPLE.length] as string),
    branch: n % 4 === 0 ? 'dev' : 'main',
    finishedAt: building ? null : Date.now() - (latest - n) * 47 * 60000 - 5 * 60000,
    durationMs: building ? null : 60000 + (n % 5) * 7000,
  };
}

function historyUpTo(latestFinished: number, running: boolean): HistoryItem[] {
  const out: HistoryItem[] = [];
  const count = running ? 9 : 10;
  for (let n = latestFinished - count + 1; n <= latestFinished; n++) out.push(itemFor(n, latestFinished, false));
  if (running) out.push(itemFor(latestFinished + 1, latestFinished + 1, true));
  return out;
}

/** Stages of a finished demo build. */
export function detailFor(n: number): BuildDetail {
  const failed = resultOf(n) === 'FAILURE';
  const fi = failIndex(n);
  const stages: Stage[] = NAMES.map((name, i) => ({
    name,
    state: !failed || i < fi ? 'done' : i === fi ? 'failed' : 'pending',
  }));
  return {
    number: n, result: resultOf(n), building: false, stages,
    failedStage: failed ? (NAMES[fi] as string) : null, culprit: failed ? 'alex.k' : null,
  };
}

function stagesAt(t: number, per: number, failIdx: number): { stages: Stage[]; active: string | null } {
  const stages: Stage[] = [];
  let active: string | null = null;
  NAMES.forEach((name, i) => {
    const start = i * per;
    let state: Stage['state'] = 'pending';
    if (t >= start + per) state = i === failIdx ? 'failed' : 'done';
    else if (t >= start) state = 'active';
    if (state === 'active') active = name;
    stages.push({ name, state });
  });
  return { stages, active };
}

function idle(health: number, number: number, extra?: Partial<Snapshot>): Snapshot {
  const d = detailFor(number);
  return {
    job: JOB, health,
    build: {
      number, building: false, result: d.result, percent: null, elapsedMs: null, etaMs: null, culprit: d.culprit ?? 'maria.d',
      finishedAt: Date.now() - 5 * 60000 - 20000, durationMs: 83000, branch: 'main',
    },
    stages: d.stages, activeName: null, failedStage: d.failedStage, history: historyUpTo(number, false), demo: true,
    ...extra,
  };
}

function running(number: number, health: number, t: number, per: number, failIdx: number, total: number): Snapshot {
  const s = stagesAt(t, per, failIdx);
  return {
    job: JOB, health,
    build: {
      number, building: true, result: null, percent: Math.min(99, Math.floor((t / total) * 100)),
      elapsedMs: t, etaMs: Math.max(0, total - t), culprit: 'maria.d', finishedAt: null, durationMs: null, branch: 'main',
    },
    stages: s.stages, activeName: s.active, failedStage: null, history: historyUpTo(number - 1, true), demo: true,
  };
}

interface Scenario { name: string; ms: number; at(t: number): Snapshot }

export const SCENARIOS: Scenario[] = [
  { name: 'SUNNY', ms: 6000, at: () => idle(95, 142) },
  { name: 'BUILD', ms: 7500, at: (t) => running(143, 95, t, 1500, -1, 7500) },
  { name: 'WEATHER', ms: 6000, at: (t) => idle([70, 50, 30, 10][Math.min(3, Math.floor(t / 1500))] as number, 143) },
  {
    name: 'WHEEL', ms: 6000,
    // newest -> #141 -> failed #140 (index 1 of the last five 139..143)
    at: (t) => idle(30, 143, { demoView: { view: 'history', sel: t < 1500 ? 4 : t < 3000 ? 2 : 1 } }),
  },
  {
    name: 'INFO', ms: 7500, // who ran each of the last five builds (the demo turns the wheel)
    at: (t) => idle(95, 143, { demoView: { view: 'info', sel: [4, 3, 2, 1, 0][Math.min(4, Math.floor(t / 1500))] as number } }),
  },
  {
    name: 'FAIL', ms: 8000,
    at: (t) => (t < 3000 ? running(144, 65, t, 1000, 2, 3000) : idle(10, 144, { demoEvent: 'fail' })),
  },
  { name: 'FIXED', ms: 6000, at: (t) => idle(40, 145, t < 500 ? {} : { demoEvent: 'recover' }) },
  // a build passed while nobody watched: stage replay, then the newest diamond pops
  { name: 'MISSED', ms: 8000, at: (t) => idle(60, 146, t < 500 ? {} : { demoEvent: 'pass' }) },
];

const CYCLE = SCENARIOS.reduce((sum, s) => sum + s.ms, 0);

/** The whole story on one timeline (used by tests and the simulator). */
export function snapshotAt(ms: number): Snapshot {
  let t = ((ms % CYCLE) + CYCLE) % CYCLE;
  for (const s of SCENARIOS) {
    if (t < s.ms) return s.at(t);
    t -= s.ms;
  }
  return (SCENARIOS[0] as Scenario).at(0);
}

export function createMock(): DemoSource {
  let idx = 0;
  let started = Date.now();
  return {
    fetchSnapshot(): Promise<Snapshot> {
      const cur = SCENARIOS[idx] as Scenario;
      return Promise.resolve(cur.at((Date.now() - started) % cur.ms)); // loop, never advance on its own
    },
    fetchDetail: (n: number) => Promise.resolve(detailFor(n)),
    jump(delta: number): void {
      idx = (idx + (delta < 0 ? -1 : 1) + SCENARIOS.length) % SCENARIOS.length;
      started = Date.now();
    },
  };
}
