// Pipeline Forecast - entry point.
// Owns the two clocks (data poll + animation tick), input handling, alerts and cleanup.
//
// Controls:  Start/Pause  next mode: main -> deploy -> history -> main; dismisses a failure alert
//            OK (wheel)   who ran the selected build (info view) <-> back
//            wheel        walks through the last 5 builds in history / info
//            hold Start   next job / repo (several targets) or refresh now
//            Back         quit
//  Demo:     nothing advances by itself: Start turns to the next scenario, OK and the wheel work as in real use
import manifest from './appmeta/manifest.json';
import type { ApiError, BuildDetail, DataSource, DemoSource, Mode, Model, Settings, Snapshot, View } from './types.js';
import { DEFAULT_SETTINGS, POLL, TICK_MS, TIMING, isConfigured, normalizeSettings, pollSeconds, providerOf, targetsOf } from './config.js';
import { playStock, readSettings } from './device.js';
import { createJenkinsClient } from './jenkins.js';
import { createGithubClient } from './github.js';
import { createMock } from './mock.js';
import { detectEvent, type Finished } from './events.js';
import { createRenderer } from './renderer.js';
import { composeFrame, last5, pickScene } from './scenes.js';
import { clamp } from './util.js';

interface InputEvent { key: string; action: string; delta?: number }

/** Start/Pause is the main confirm button; OK (the wheel push) works too. */
const isConfirm = (e: InputEvent): boolean => e.key === 'start' || e.key === 'ok';

const APP: string = manifest.id;

const model: Model = {
  mode: 'setup',
  provider: 'jenkins',
  snapshot: null,
  error: null,
  ackBuild: null,
  view: 'main',
  sel: 4,
  detail: null,
  trans: null,
  flashUntil: 0,
  unseen: null,
  replay: null,
  tick: 0,
};

let cfg: Settings = DEFAULT_SETTINGS;
let targets: string[] = []; // Jenkins jobs or GitHub repositories
let jobIndex = 0;
const sources: Record<string, DataSource> = {};
let details: Record<number, BuildDetail> = {};
let finished: Finished | null = null;
let demoEvent: 'fail' | 'recover' | 'pass' | undefined;
let watched: number | null = null; // build we saw running (its stage animation was seen)
let viewSince = 0;
let infoFrom: View = 'main';
let demoTouched = false; // the user took over the demo's own wheel play
let transStart = 0;
let transTimer: ReturnType<typeof setTimeout> | undefined;
let demoPinned = false;
let fails = 0;
let polling = false;
let stopped = false;
// The device runtime throws on clearing an unknown / already-fired timer, so ids are
// tracked here and cleared at most once.
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let setupTimer: ReturnType<typeof setTimeout> | undefined;
let detailTimer: ReturnType<typeof setTimeout> | undefined;
let pendingDetail: number | null = null; // build whose stages are being fetched
let animTimer: ReturnType<typeof setInterval> | undefined;
let unbind: (() => void) | undefined;
let renderer = createRenderer(APP, true);

function cancel(id: ReturnType<typeof setTimeout> | undefined): void {
  if (id !== undefined) clearTimeout(id);
}
const cancelPoll = (): void => { const t = pollTimer; pollTimer = undefined; cancel(t); };
const cancelSetup = (): void => { const t = setupTimer; setupTimer = undefined; cancel(t); };
const cancelTrans = (): void => { const t = transTimer; transTimer = undefined; cancel(t); };
const cancelDetail = (): void => { const t = detailTimer; detailTimer = undefined; pendingDetail = null; cancel(t); };

function source(): DataSource {
  const key = model.mode === 'demo' ? 'demo' : String(jobIndex);
  let s = sources[key];
  if (!s) {
    const target = targets[jobIndex] ?? '';
    if (model.mode === 'demo') s = createMock();
    else if (cfg.github) s = createGithubClient({ repo: target, workflow: cfg.gh_workflow, branch: cfg.gh_branch, token: cfg.gh_token });
    else s = createJenkinsClient({ url: cfg.jenkins_url, job: target, user: cfg.user, token: cfg.api_token });
    sources[key] = s;
  }
  return s;
}

/** Adaptive polling: fast while a build runs, slow when idle, never faster than the API allows. */
function nextDelay(): number {
  if (model.mode === 'demo') return POLL.demoMs;
  const hint = source().minDelayMs ? (source().minDelayMs as () => number)() : 0;
  if (model.error) {
    const backoff = Math.min(POLL.maxBackoffMs, 5000 * Math.pow(2, Math.max(0, fails - 1)));
    return model.error.kind === 'ratelimit' ? Math.max(backoff, hint) : backoff;
  }
  const b = model.snapshot && model.snapshot.build;
  const p = pollSeconds(cfg);
  return Math.max((b && b.building ? p.build : p.idle) * 1000, hint);
}

function beep(stockPath: string): void {
  if (!stockPath) return;
  playStock(APP, stockPath).catch((e: unknown) => {
    console.error(APP + ': sound: ' + (e instanceof Error ? e.message : String(e)));
  });
}

async function pollOnce(): Promise<void> {
  if (stopped || polling || model.mode === 'setup') return;
  polling = true;
  const index = jobIndex;
  const mode = model.mode;
  let stale = false; // job / mode changed while the request was in flight
  try {
    const snap = await source().fetchSnapshot();
    if (index !== jobIndex || mode !== model.mode) stale = true;
    else {
      model.snapshot = snap;
      model.error = null;
      fails = 0;
      if (snap.build && snap.build.building) watched = snap.build.number;
      // demo scenarios can be skipped, so they announce their events themselves
      let event: 'fail' | 'recover' | 'pass' | null;
      let fresh: boolean;
      if (snap.demo) {
        event = snap.demoEvent !== demoEvent ? snap.demoEvent ?? null : null;
        fresh = event !== null;
        demoEvent = snap.demoEvent;
      } else {
        const r = detectEvent(finished, snap, watched);
        finished = r.next;
        event = r.event;
        fresh = r.fresh;
      }
      if (fresh && snap.build) model.unseen = snap.build.number; // pulses until the next button press
      if (event === 'recover') {
        model.flashUntil = model.tick + TIMING.flashTicks;
        beep(cfg.ok_sound);
      } else if (event === 'fail') {
        beep(cfg.fail_sound);
      } else if (event === 'pass' && snap.build) {
        model.replay = { start: model.tick, number: snap.build.number, stages: snap.stages };
      }
    }
  } catch (e) {
    if (index === jobIndex && mode === model.mode) { model.error = e as ApiError; fails++; } else stale = true;
    console.error(APP + ': poll: ' + (e instanceof Error ? e.message : String(e)));
  }
  polling = false;
  if (!stopped) {
    pollTimer = setTimeout(() => {
      pollTimer = undefined; // fired: nothing left to cancel
      void pollOnce();
    }, stale ? 0 : nextDelay());
  }
}

function pollNow(): void {
  cancelPoll();
  void pollOnce();
}

// ---- views & build details -----------------------------------------------------------------
function setView(view: View): void {
  if (view !== model.view) { model.trans = null; cancelTrans(); }
  model.view = view;
  viewSince = model.tick;
}

/** Smooth switch between two builds: frames at ~14 fps for a third of a second. */
function stepTrans(): void {
  if (stopped || !model.trans) return;
  const p = (Date.now() - transStart) / TIMING.transMs;
  if (p >= 1) model.trans = null;
  else model.trans.p = p;
  renderer.submit(composeFrame(model));
  if (model.trans) transTimer = setTimeout(() => { transTimer = undefined; stepTrans(); }, TIMING.transFrameMs);
}

function moveSel(to: number): void {
  const from = model.trans ? (model.trans.p < 0.5 ? model.trans.from : model.trans.to) : model.sel;
  model.sel = to;
  if (to === from || (model.view !== 'info' && model.view !== 'history')) return;
  cancelTrans();
  model.trans = { from, to, p: 0 };
  transStart = Date.now();
  stepTrans();
}

/** Stages of the build under the cursor: from the snapshot when it is the latest, else fetched. */
function updateDetail(): void {
  const s = model.snapshot;
  if (!s || model.view !== 'history') return;
  const list = last5(s);
  const item = list[clamp(model.sel, 0, list.length - 1)];
  if (!item) return;
  const b = s.build;
  if (b && b.number === item.number) {
    model.detail = { number: b.number, result: b.result, building: b.building, stages: s.stages, failedStage: s.failedStage, culprit: b.culprit };
    return;
  }
  if (model.detail && model.detail.number === item.number) return; // already showing it
  const cached = details[item.number];
  if (cached) { model.detail = cached; return; }
  if (pendingDetail === item.number) return; // already on its way: do not restart the debounce
  model.detail = null;
  cancelDetail();
  pendingDetail = item.number;
  const number = item.number;
  const mode = model.mode;
  const index = jobIndex;
  detailTimer = setTimeout(() => { // debounce: the wheel may still be spinning
    detailTimer = undefined;
    source().fetchDetail(number).then((d) => {
      if (pendingDetail === number) pendingDetail = null;
      if (stopped || mode !== model.mode || index !== jobIndex) return;
      if (d.partial) { model.detail = d; return; } // no quota: plain bar, retried when you come back
      details[number] = d;
      const keys = Object.keys(details);
      if (keys.length > 12) delete details[Number(keys[0])]; // bounded memory
      updateDetail();
    }).catch((e: unknown) => {
      if (pendingDetail === number) pendingDetail = null;
      console.error(APP + ': detail: ' + (e instanceof Error ? e.message : String(e)));
      // e.g. rate limit: show a plain bar in the build's colour instead of "loading" forever
      const h = model.snapshot ? model.snapshot.history.find((x) => x.number === number) : undefined;
      if (h && !stopped) {
        model.detail = { number, result: h.result, building: h.building, stages: [], failedStage: null, culprit: h.culprit ?? null, partial: true };
      }
    });
  }, TIMING.detailDebounceMs);
}

function resetBrowsing(): void {
  cancelDetail();
  details = {};
  model.detail = null;
  model.sel = 4;
  setView('main');
}

/** Demo plays the wheel itself; real use returns to main after 10 s of inactivity. */
function updateViews(): void {
  const s = model.snapshot;
  if (!s) return;
  if (s.demo && s.demoView && !demoTouched) { // the demo plays the wheel until the user takes over
    demoPinned = true;
    if (model.view !== s.demoView.view) setView(s.demoView.view);
    const want = s.demoView.sel ?? model.sel;
    if (want !== model.sel) moveSel(want);
    updateDetail();
    return;
  }
  if (demoPinned) { demoPinned = false; if (!demoTouched) { setView('main'); return; } }
  if (model.view !== 'main' && model.tick - viewSince >= TIMING.viewTicks) setView('main');
  else if (model.view === 'history') updateDetail();
}

function onTick(): void {
  model.tick++;
  updateViews();
  renderer.submit(composeFrame(model));
}

function startMode(mode: Mode): void {
  cancelSetup();
  model.mode = mode;
  model.snapshot = null;
  model.error = null;
  finished = null;
  demoEvent = undefined;
  watched = null;
  demoTouched = false;
  model.trans = null;
  cancelTrans();
  model.unseen = null;
  model.replay = null;
  fails = 0;
  model.provider = mode === 'demo' ? 'demo' : providerOf(cfg);
  resetBrowsing();
  if (mode !== 'setup') pollNow();
}

function stop(): void {
  if (stopped) return;
  stopped = true;
  cancelPoll();
  cancelSetup();
  cancelDetail();
  cancelTrans();
  if (animTimer !== undefined) {
    const t = animTimer;
    animTimer = undefined;
    clearInterval(t);
  }
  renderer.dispose();
  // Removing the last listener closes the app; do it after this handler returns.
  setTimeout(() => { if (unbind) unbind(); }, 0);
}

/** Start: main -> deploy -> history -> main (and out of the info view into deploy). */
function cycleMode(s: Snapshot): void {
  const next: Record<View, View> = { main: 'deploy', deploy: 'history', history: 'main', info: 'deploy' };
  const to = next[model.view];
  if (to === 'history') model.sel = Math.max(0, last5(s).length - 1);
  setView(to);
  updateDetail();
}

/** OK: who ran the selected build (the newest one unless the wheel chose another); OK again goes back. */
function toggleInfo(s: Snapshot): void {
  if (model.view === 'info') { setView(infoFrom); return; }
  infoFrom = model.view;
  if (model.view !== 'history') model.sel = Math.max(0, last5(s).length - 1);
  setView('info');
}

function onInput(event: InputEvent): void {
  if (stopped) return;
  model.unseen = null; // any button press means "I have seen it"
  model.replay = null;
  if (event.key === 'back' && event.action === 'short') {
    // Back: out of the history / deploy / info views to the main screen; from the main screen (or the hint) leave the app
    if (model.mode !== 'setup' && model.view !== 'main') resetBrowsing();
    else stop();
    return;
  }

  if (model.mode === 'setup') {
    if (isConfirm(event) && event.action === 'short') startMode('demo'); // skip the hint
    return;
  }
  const s = model.snapshot;
  if (model.mode === 'demo') {
    if (event.key === 'start' && event.action === 'short') { // the big button turns the demo
      (source() as DemoSource).jump(1);
      model.flashUntil = 0;
      demoEvent = undefined;
      demoTouched = false;
      model.unseen = null;
      model.replay = null;
      model.ackBuild = null;
      resetBrowsing();
      pollNow();
      return;
    }
    if (event.key === 'start') return;
    demoTouched = true; // OK and the wheel work as in real use: browse the builds
  }
  if (isConfirm(event) && event.action === 'short') {
    if (pickScene(model) === 'alert' && s && s.build) model.ackBuild = s.build.number; // dismiss alert
    else if (s && event.key === 'ok') toggleInfo(s);   // OK: who ran it
    else if (s) cycleMode(s);                          // Start: next mode
    return;
  }
  if (isConfirm(event) && event.action === 'long' && model.mode === 'live') {
    if (targets.length > 1) {
      jobIndex = (jobIndex + 1) % targets.length; // next job / repo
      model.snapshot = null; model.error = null; finished = null; watched = null; fails = 0; model.ackBuild = null;
      resetBrowsing();
    }
    pollNow();
    return;
  }
  if (event.key === 'encoder' && s) {
    const list = last5(s);
    if (list.length === 0) return;
    if (model.view === 'history' || model.view === 'info') { // the wheel walks through the last 5 builds
      moveSel(clamp(model.sel + (event.delta ?? 0), 0, list.length - 1));
      viewSince = model.tick;
    } else { model.sel = list.length - 1; setView('history'); }
    updateDetail();
  }
}

async function main(): Promise<void> {
  unbind = listen('input', onInput as never) as unknown as () => void;
  animTimer = setInterval(onTick, TICK_MS); // also keeps the app alive
  onTick();

  cfg = normalizeSettings(await readSettings(APP));
  targets = targetsOf(cfg);
  renderer.dispose();
  renderer = createRenderer(APP, cfg.led_alerts);
  if (stopped) { renderer.dispose(); return; }

  if (cfg.demo) startMode('demo');
  else if (!isConfigured(cfg)) {
    startMode('setup'); // not configured: explain, then fall back to the demo
    setupTimer = setTimeout(() => {
      setupTimer = undefined;
      startMode('demo');
    }, TIMING.setupGraceMs);
  } else startMode('live');
}

void main();
