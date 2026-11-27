// Pure scene composition: Model -> Frame (display elements + LED colour).
//
// Views:  main    general info: weather icon, rotating info line, last-5 diamonds
//         deploy  pipeline bar of the running / last build (Start button)
//         history pipeline bar of one of the last 5 builds (wheel)
//         info    when / who / branch / duration of one of the last 5 builds (OK, wheel scrolls)
// Overlays: alert (failed build), flash (build fixed), setup / error / boot.
import type { BuildDetail, DisplayElement, Frame, HistoryItem, Model, SceneName, Snapshot, Stage, StageState } from './types.js';
import { COLOR, LAYOUT, SCREEN, TIMING } from './config.js';
import { weatherKind, weatherRects } from './sprites.js';
import { composeBack } from './back.js';
import { asciiSafe, clamp, fmtAgo, fmtDuration } from './util.js';

// ---- element helpers -------------------------------------------------------------------
type Extra = Record<string, string | number | string[] | undefined>;

// border_width is explicit: the firmware/emulator draws a white border by default.
const rect = (id: string, x: number, y: number, w: number, h: number, color: string, extra?: Extra): DisplayElement => ({
  id, type: 'rectangle', x, y, align: 'top_left', width: w, height: h, fill: 'solid', fill_colors: [color], border_width: 0, ...extra,
});

const text = (id: string, x: number, y: number, str: string, color: string, extra?: Extra): DisplayElement => ({
  id, type: 'text', x, y, align: 'top_left', text: str, font: 'small', color, ...extra,
});

const scrolling = (width: number): Extra => ({
  width,
  scroll_rate: LAYOUT.scroll.rate,
  scroll_start_delay: LAYOUT.scroll.startDelay,
  scroll_repeat_delay: LAYOUT.scroll.repeatDelay,
});

/** Capitals only: the 5-row capitals of the small font read far better than its 3-row lowercase. */
const up = (s: unknown): string => asciiSafe(s).toUpperCase();
const blinkOn = (tick: number): boolean => ((tick >> 1) & 1) === 0;

const STATUS: Record<string, [string, string]> = {
  SUCCESS: ['PASS', COLOR.green],
  FAILURE: ['FAIL', COLOR.red],
  UNSTABLE: ['WARN', COLOR.amber],
  ABORTED: ['ABRT', COLOR.dim],
};

/** Multiply the alpha of an #RRGGBBAA colour. */
function withAlpha(c: string, a: number): string {
  const base = parseInt(c.slice(7, 9), 16) / 255;
  const v = Math.round(clamp(base * a, 0, 1) * 255);
  return c.slice(0, 7) + (v < 16 ? '0' : '') + v.toString(16).toUpperCase();
}
const ease = (p: number): number => p * p * (3 - 2 * p);
const lerp = (a: number, b: number, p: number): number => a + (b - a) * p;

/** Blinking soft shadow (a dim halo of the build's colour) marks the build you are on. */
const shadow = (id: string, x: number, y: number, w: number, h: number, color: string, tick: number): DisplayElement =>
  rect(id, Math.round(x), Math.round(y), w, h, withAlpha(color, blinkOn(tick) ? 0.5 : 0.14));

export const last5 = (s: Snapshot): HistoryItem[] => s.history.slice(-5);

function resultColor(r: string | null, building: boolean, tick: number): string {
  if (building) return blinkOn(tick) ? COLOR.blue : COLOR.yellow;
  if (r === 'SUCCESS') return COLOR.green;
  if (r === 'FAILURE') return COLOR.red;
  if (r === 'UNSTABLE') return COLOR.amber;
  return COLOR.pending; // ABORTED / NOT_BUILT / unknown
}

/** Total length of the replay animation in ticks. */
export const replayTicks = (stageCount: number): number =>
  Math.max(1, stageCount) * TIMING.replayStepTicks + TIMING.replayHoldTicks;

// ---- scene selection -------------------------------------------------------------------
export function pickScene(m: Model): SceneName {
  if (m.mode === 'setup') return 'setup';
  if (!m.snapshot) return m.error ? 'error' : 'boot';
  const b = m.snapshot.build;
  if (m.flashUntil > m.tick) return 'flash';
  if (m.view === 'history' && last5(m.snapshot).length > 0) return 'history';
  if (m.view === 'info' && last5(m.snapshot).length > 0) return 'info';
  if (m.replay && m.tick < m.replay.start + replayTicks(m.replay.stages.length)) return 'replay';
  if (b && !b.building && b.result === 'FAILURE' && m.ackBuild !== b.number && m.view === 'main') return 'alert';
  if (b && b.building) return 'deploy';
  if (m.view === 'deploy' && b) return 'deploy';
  return 'main';
}

// ---- main (general info) ---------------------------------------------------------------
function spriteElements(kindScore: number | null, tick: number): DisplayElement[] {
  return weatherRects(weatherKind(kindScore), tick, 0, 0).map((r, i) => rect('w' + String(i), r.x, r.y, r.w, r.h, r.color));
}

/** Pixel diamond of radius r (r=2 -> 5x5, r=3 -> 7x7), one rectangle per row. */
function diamond(id: string, cx: number, cy: number, r: number, color: string): DisplayElement[] {
  const out: DisplayElement[] = [];
  for (let dy = -r; dy <= r; dy++) {
    const half = r - Math.abs(dy);
    out.push(rect(id + String(dy + r), cx - half, cy + dy, 2 * half + 1, 1, color));
  }
  return out;
}

function mainScene(m: Model, tick: number): DisplayElement[] {
  const s = m.snapshot;
  if (!s) return [];
  const els = spriteElements(s.health, tick);

  // info line rotates: build status -> job name -> health. With bad weather the health shows
  // twice as often, so a green build under a storm cloud explains itself.
  const bad = s.health !== null && s.health < 60;
  const order = bad ? ['status', 'health', 'job', 'health'] : ['status', 'job', 'health'];
  if (m.unseen !== null && s.build && s.build.number === m.unseen) order.unshift('new');
  if (s.demo) order.push('demo');
  const kind = order[Math.floor(tick / TIMING.infoTicks) % order.length];
  let info = 'NO BUILDS';
  let color: string = COLOR.dim;
  if (kind === 'new' && s.build) {
    const st = STATUS[s.build.result ?? ''] ?? [String(s.build.result ?? 'N/A').slice(0, 4), COLOR.dim];
    info = 'NEW #' + String(s.build.number) + ' ' + st[0];
    color = st[1];
  } else if (kind === 'status' && s.build) {
    const st = STATUS[s.build.result ?? ''] ?? [String(s.build.result ?? 'N/A').slice(0, 4), COLOR.dim];
    info = '#' + String(s.build.number) + ' ' + st[0];
    color = st[1];
  } else if (kind === 'demo') {
    info = 'DEMO: PRESS START FOR NEXT';
    color = COLOR.violet;
  } else if (kind === 'job') {
    info = up(s.job);
    color = s.demo ? COLOR.violet : COLOR.white;
  } else if (kind === 'health') {
    info = s.health === null ? 'NO HEALTH' : 'HEALTH ' + String(s.health) + '%';
    color = COLOR.dim;
  }
  els.push(text('in', LAYOUT.textX, LAYOUT.line1Y, info, color, scrolling(LAYOUT.textW)));

  // last 5 builds as diamonds, newest on the right
  const list = last5(s);
  const x0 = LAYOUT.textX + Math.floor((LAYOUT.textW - (5 * LAYOUT.diamondW + 4 * (LAYOUT.diamondStep - LAYOUT.diamondW))) / 2);
  list.forEach((h, i) => {
    const slotIdx = 5 - list.length + i;
    const cx = x0 + slotIdx * LAYOUT.diamondStep + 2;
    const color = resultColor(h.result, h.building, tick);
    if (m.unseen !== null && h.number === m.unseen) {
      // something new happened while nobody was looking: the diamond pops (7x7 colour <-> 5x5 white)
      if (blinkOn(tick)) els.push(...diamond('m' + String(i), cx, LAYOUT.diamondY + 2, 3, color));
      else els.push(...diamond('m' + String(i), cx, LAYOUT.diamondY + 2, 2, COLOR.white));
    } else {
      els.push(...diamond('m' + String(i), cx, LAYOUT.diamondY + 2, 2, color));
    }
  });
  return els;
}

// ---- pipeline bar (deploy + history) ---------------------------------------------------
const STAGE_COLOR = (state: StageState, tick: number): string => {
  switch (state) {
    case 'done': return COLOR.green;
    case 'active': return blinkOn(tick) ? COLOR.blue : COLOR.yellow;
    case 'failed': return COLOR.red;
    case 'unstable': return COLOR.amber;
    default: return COLOR.pending;
  }
};

function segmentBounds(i: number, n: number): [number, number] {
  const a = Math.round((i * (SCREEN.w + 1)) / n);
  const b = Math.round(((i + 1) * (SCREEN.w + 1)) / n);
  return [a, b - a - 1]; // x, width (1 px gap between segments)
}

interface PipeView {
  left: string;
  leftColor: string;
  right: string;
  rightColor: string;
  stages: Stage[];
  fallback: StageState; // used when the job has no stages (freestyle)
}

function pipelineElements(v: PipeView, tick: number): DisplayElement[] {
  const els: DisplayElement[] = [
    // the scrolling zone ends before the right-hand text (about 5 px per character)
    text('sn', 1, LAYOUT.line1Y, v.left, v.leftColor, scrolling(Math.max(20, SCREEN.w - 6 - v.right.length * 5))),
    text('pc', SCREEN.w - 1, LAYOUT.line1Y, v.right, v.rightColor, { align: 'top_right' }),
  ];
  const stages = v.stages.length > 0 ? v.stages.slice(0, 16) : [{ name: '', state: v.fallback }];
  stages.forEach((st, i) => {
    const seg = segmentBounds(i, stages.length);
    els.push(rect('b' + String(i), seg[0], LAYOUT.barY, seg[1], LAYOUT.barH, STAGE_COLOR(st.state, tick)));
  });
  return els;
}

/** Left-hand label of the pipeline views; the build number is shown on the right, so not repeated here. */
function failedLabel(result: string | null, stage: string | null): [string, string] {
  if (result === 'FAILURE') return [stage ? 'FAIL: ' + up(stage) : 'FAIL', COLOR.red];
  if (result === 'UNSTABLE') return [stage ? 'WARN: ' + up(stage) : 'WARN', COLOR.amber];
  if (result === 'SUCCESS') return ['PASS', COLOR.green];
  if (result === 'ABORTED') return ['ABRT', COLOR.dim];
  return ['RUN', COLOR.dim];
}

const fallbackState = (r: string | null): StageState =>
  r === 'SUCCESS' ? 'done' : r === 'FAILURE' ? 'failed' : r === 'UNSTABLE' ? 'unstable' : 'pending';

function deployScene(m: Model, tick: number): DisplayElement[] {
  const s = m.snapshot;
  const b = s && s.build;
  if (!s || !b) return [];
  if (b.building) {
    // right field cycles: percent -> elapsed time -> time left -> (demo only) "DEMO"
    const fields: string[] = [];
    if (b.percent !== null) fields.push(String(b.percent) + '%');
    if (b.elapsedMs !== null) fields.push(fmtDuration(b.elapsedMs));
    if (b.etaMs !== null) fields.push('-' + fmtDuration(b.etaMs));
    if (s.demo) fields.push('DEMO');
    const right = fields.length > 0 ? (fields[(tick >> 3) % fields.length] as string) : '...';
    return pipelineElements({
      left: up(s.activeName ?? 'RUNNING'), leftColor: COLOR.white,
      right, rightColor: right === 'DEMO' ? COLOR.violet : COLOR.dim,
      stages: s.stages, fallback: 'active',
    }, tick);
  }
  const lab = failedLabel(b.result, s.failedStage);
  return pipelineElements({
    left: lab[0], leftColor: lab[1], right: '#' + String(b.number), rightColor: COLOR.dim,
    stages: s.stages, fallback: fallbackState(b.result),
  }, tick);
}

/** Replays a build that passed between two polls: its stages light up one by one. */
function replayScene(m: Model, tick: number): DisplayElement[] {
  const r = m.replay;
  if (!r) return [];
  const names = r.stages.length > 0 ? r.stages.map((x) => x.name) : [''];
  const step = Math.floor((tick - r.start) / TIMING.replayStepTicks);
  const allDone = step >= names.length;
  const stages: Stage[] = names.map((name, i) => ({
    name, state: i < step ? 'done' : i === step && !allDone ? 'active' : 'pending',
  }));
  return pipelineElements({
    left: allDone ? 'PASS' : up(names[step] || 'RUNNING'), leftColor: allDone ? COLOR.green : COLOR.white,
    right: '#' + String(r.number), rightColor: COLOR.dim, stages, fallback: 'done',
  }, tick);
}

function historyScene(m: Model, tick: number): DisplayElement[] {
  const s = m.snapshot;
  if (!s) return [];
  const list = last5(s);
  const item = list[Math.min(m.sel, list.length - 1)];
  if (!item) return [];
  const d: BuildDetail | null = m.detail && m.detail.number === item.number ? m.detail : null;
  const lab = d ? failedLabel(d.result, d.failedStage) : ['#' + String(item.number) + ' ...', COLOR.dim] as [string, string];
  const els = pipelineElements({
    left: lab[0], leftColor: lab[1], right: '#' + String(item.number), rightColor: COLOR.dim,
    stages: d ? d.stages : [], fallback: d ? (d.building ? 'active' : fallbackState(d.result)) : 'pending',
  }, tick);
  // one marker per build in its state colour; a blinking shadow sits behind the build you are on
  const x0 = Math.floor((SCREEN.w - ((list.length - 1) * 6 + 4)) / 2);
  const at = (i: number): number => x0 + i * 6;
  const selX = m.trans ? lerp(at(m.trans.from), at(m.trans.to), ease(m.trans.p)) : at(m.sel);
  const selI = clamp(m.sel, 0, list.length - 1);
  els.push(shadow('ps', selX - 1, 7, 6, 3, resultColor((list[selI] as HistoryItem).result, (list[selI] as HistoryItem).building, tick), tick));
  list.forEach((h, i) => {
    els.push(rect('p' + String(i), at(i), 8, 4, 1, resultColor(h.result, h.building, tick)));
  });
  return els;
}

// ---- info: who / when / branch / duration of the selected build ------------------------
interface InfoText { head: string; headColor: string; who: string }

function describeBuild(s: Snapshot, item: HistoryItem): InfoText {
  const b = s.build;
  const latest = b !== null && b.number === item.number ? b : null; // richer data for the newest build
  const culprit = item.culprit ?? (latest ? latest.culprit : null);
  const branch = item.branch ?? (latest ? latest.branch : null);
  const finishedAt = item.finishedAt ?? (latest ? latest.finishedAt : null);
  const duration = item.durationMs ?? (latest ? latest.durationMs : null);
  let head: string;
  let headColor: string = COLOR.dim;
  if (item.building) {
    head = 'RUNNING' + (latest && latest.elapsedMs !== null ? ' ' + fmtDuration(latest.elapsedMs) : '');
    headColor = COLOR.blue;
  } else {
    const st = STATUS[item.result ?? ''] ?? [String(item.result ?? 'N/A').slice(0, 4), COLOR.dim];
    head = st[0] + (finishedAt !== null ? ' ' + fmtAgo(Date.now() - finishedAt) : '');
    headColor = st[1];
  }
  const who: string[] = [];
  if (culprit) who.push(up(culprit));
  if (branch) who.push(up(branch));
  if (!item.building && duration !== null) who.push(fmtDuration(duration));
  if (who.length === 0) who.push('#' + String(item.number));
  return { head, headColor, who: who.join(' / ') };
}

function infoScene(m: Model, tick: number): DisplayElement[] {
  const s = m.snapshot;
  if (!s) return [];
  const list = last5(s);
  if (list.length === 0) return [];
  const sel = clamp(m.sel, 0, list.length - 1);
  const tr = m.trans;

  // while switching builds the text fades out, then the next build's text fades in
  const shown = tr ? clamp(tr.p < 0.5 ? tr.from : tr.to, 0, list.length - 1) : sel;
  const alpha = tr ? Math.abs(1 - 2 * tr.p) : 1;
  const txt = describeBuild(s, list[shown] as HistoryItem);

  // left strip: one segment per build in its own state colour; a blinking shadow glides to the new one
  const segY = (i: number): number => 1 + i * 3;
  const selY = tr ? lerp(segY(tr.from), segY(tr.to), ease(tr.p)) : segY(sel);
  const cur = list[sel] as HistoryItem;
  // segment 2x2 at x=2, halo 6x4 at x=0: centred on the segment both ways
  const els: DisplayElement[] = [shadow('ss', 0, selY - 1, 6, 4, resultColor(cur.result, cur.building, tick), tick)];
  list.forEach((h, i) => els.push(rect('s' + String(i), 2, segY(i), 2, 2, resultColor(h.result, h.building, tick))));
  els.push(text('i1', 8, LAYOUT.line1Y, txt.head, withAlpha(txt.headColor, alpha), scrolling(62)));
  els.push(text('i2', 8, LAYOUT.line2Y, txt.who, withAlpha(s.demo ? COLOR.violet : COLOR.white, alpha), scrolling(62)));
  return els;
}

// ---- overlays --------------------------------------------------------------------------
function alertScene(m: Model, tick: number): DisplayElement[] {
  const s = m.snapshot;
  const b = s && s.build;
  if (!s || !b) return [];
  const edge = blinkOn(tick) ? COLOR.red : COLOR.redDark;
  const head = s.failedStage ? 'FAIL: ' + up(s.failedStage) : 'BUILD #' + String(b.number) + ' FAILED';
  const who = s.demo ? 'DEMO FAIL' : b.culprit ? up(b.culprit) : '#' + String(b.number);
  return [
    // side bars only: top/bottom edges would collide with the two text lines
    rect('bl', 0, 0, 1, SCREEN.h, edge),
    rect('br', SCREEN.w - 1, 0, 1, SCREEN.h, edge),
    text('f1', 3, LAYOUT.line1Y, head, COLOR.red, scrolling(66)),
    text('f2', 3, LAYOUT.line2Y, who, COLOR.pink, scrolling(66)),
  ];
}

function flashScene(m: Model, tick: number): DisplayElement[] {
  const b = m.snapshot && m.snapshot.build;
  if (!b) return [];
  return [
    rect('fl', 0, 0, SCREEN.w, SCREEN.h, blinkOn(tick) ? COLOR.green : COLOR.greenDark),
    text('g1', 3, LAYOUT.line1Y, 'FIXED!', COLOR.white),
    text('g2', 3, LAYOUT.line2Y, '#' + String(b.number) + ' PASS', COLOR.white),
  ];
}

const ERRORS: Record<string, string> = {
  auth: 'AUTH ERR', notfound: 'NOT FOUND', timeout: 'TIMEOUT', network: 'NO NET',
  http: 'HTTP ERR', parse: 'BAD JSON', ratelimit: 'RATE LIMIT', toobig: 'TOO BIG', badurl: 'BAD URL',
};

/** One-line fix suggestions, scrolled on the error screen (capitals only, see `up`). */
function errorHint(kind: string, provider: string): string {
  switch (kind) {
    case 'auth': return provider === 'github' ? 'CHECK TOKEN (ACTIONS READ)' : 'CHECK USER ID AND API TOKEN';
    case 'notfound': return provider === 'github' ? 'CHECK OWNER/REPO (PRIVATE NEEDS TOKEN)' : 'CHECK JOB NAME';
    case 'badurl': return 'ADDRESS MUST START WITH HTTP:// OR HTTPS://';
    case 'network': return 'CHECK WI-FI AND THE ADDRESS';
    case 'timeout': return 'SERVER DOES NOT ANSWER';
    case 'ratelimit': return 'WAIT FOR RESET OR ADD A TOKEN';
    case 'toobig': return 'RESPONSE IS TOO LARGE';
    case 'parse': return 'NOT JSON: LOGIN PAGE OR PROXY?';
    default: return 'SEE THE CONSOLE';
  }
}

function errorScene(m: Model): DisplayElement[] {
  const kind = m.error ? m.error.kind : 'http';
  const provider = m.provider === 'github' ? 'GITHUB' : m.provider === 'demo' ? 'DEMO' : 'JENKINS';
  return [
    text('e1', 2, LAYOUT.line1Y, provider + ': ' + errorHint(kind, m.provider), COLOR.dim, scrolling(68)),
    text('e2', 2, LAYOUT.line2Y, ERRORS[kind] ?? 'ERROR', COLOR.red),
  ];
}

function setupScene(tick: number): DisplayElement[] {
  return [
    ...spriteElements(50, tick),
    text('u1', LAYOUT.textX, LAYOUT.line1Y, 'NOT SET UP', COLOR.amber),
    text('u2', LAYOUT.textX, LAYOUT.line2Y, 'OPEN WEB UI > APPS > SETTINGS. PRESS START FOR DEMO', COLOR.dim, scrolling(LAYOUT.textW)),
  ];
}

const bootScene = (): DisplayElement[] => [text('e1', 2, 3, 'LOADING', COLOR.dim)];

// ---- LED -------------------------------------------------------------------------------
function ledFor(scene: SceneName, m: Model): string {
  if (scene === 'alert') return COLOR.red;
  if (scene === 'flash') return COLOR.green;
  if (scene === 'replay' && m.replay) {
    const n = Math.max(1, m.replay.stages.length);
    return m.tick - m.replay.start >= n * TIMING.replayStepTicks ? COLOR.green : COLOR.ledBuild;
  }
  if (scene === 'deploy' && m.snapshot && m.snapshot.build && m.snapshot.build.building) {
    const st = m.snapshot.stages;
    if (st.some((x) => x.state === 'failed')) return COLOR.red;     // a stage already failed
    if (st.some((x) => x.state === 'unstable')) return COLOR.amber; // unstable so far
    return COLOR.ledBuild;                                           // running normally
  }
  return COLOR.ledOff;
}

/** Build the full frame for the current model. */
export function composeFrame(m: Model): Frame {
  const scene = pickScene(m);
  const tick = m.tick;
  let elements: DisplayElement[];
  switch (scene) {
    case 'main': elements = mainScene(m, tick); break;
    case 'deploy': elements = deployScene(m, tick); break;
    case 'history': elements = historyScene(m, tick); break;
    case 'info': elements = infoScene(m, tick); break;
    case 'replay': elements = replayScene(m, tick); break;
    case 'alert': elements = alertScene(m, tick); break;
    case 'flash': elements = flashScene(m, tick); break;
    case 'error': elements = errorScene(m); break;
    case 'setup': elements = setupScene(tick); break;
    default: elements = bootScene();
  }
  // 1-px "stale data" marker: last poll failed but we still show the previous snapshot.
  if (m.snapshot && m.error && scene !== 'error') {
    elements.push(rect('sd', SCREEN.w - 1, 0, 1, 1, blinkOn(tick) ? COLOR.amber : COLOR.clear));
  }
  elements.push(...composeBack(m, scene));
  return { scene, elements, led: ledFor(scene, m) };
}
