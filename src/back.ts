// Back display (160x80, 16 shades of grey): a summary dashboard so the 72x16 front display can
// stay clean and readable from afar. Elements carry `display: 'back'`; ids start with `k`.
//
//   JENKINS TEST                                  #143
//   HEALTH        PASS 4
//   95%           FAIL 1
//                 RUN  0
//   IVAN.U / MAIN / 5M AGO
//   [#][#][#][#][#]     <- last 5 builds, bar height = duration, hollow = failed
//   #139 #140 ...
// Notifications (full screen): BUILD FAILED (alert), FIXED! (recovered build), NEW BUILD (finished unseen).
import type { DisplayElement, HistoryItem, Model, SceneName, Snapshot } from './types.js';
import { TIMING } from './config.js';
import { asciiSafe, fmtAgo } from './util.js';

export const BACK_W = 160;
export const BACK_H = 80;
// The panel draws status icons (Wi-Fi, sound, USB, battery) over the right-hand ~16 px:
// content stays inside x = 4 .. SAFE_R.
export const SAFE_R = 140;
const SAFE_W = SAFE_R - 4; // 136

// The panel shows 16 greys: state is told by shape (solid / hollow / blinking), not by colour.
const G = { white: '#FFFFFFFF', light: '#D2D2D2FF', mid: '#8C8C8CFF', dim: '#5A5A5AFF', dark: '#2A2A2AFF' } as const;

type Extra = Record<string, string | number | string[] | undefined>;

const rect = (id: string, x: number, y: number, w: number, h: number, color: string, extra?: Extra): DisplayElement => ({
  id, type: 'rectangle', display: 'back', x, y, align: 'top_left', width: w, height: h,
  fill: 'solid', fill_colors: [color], border_width: 0, ...extra,
});

const hollow = (id: string, x: number, y: number, w: number, h: number, color: string): DisplayElement => ({
  id, type: 'rectangle', display: 'back', x, y, align: 'top_left', width: w, height: h,
  fill: 'none', border_width: 2, border_color: color,
});

const text = (id: string, x: number, y: number, str: string, color: string, font: string, extra?: Extra): DisplayElement => ({
  id, type: 'text', display: 'back', x, y, align: 'top_left', text: str, font, color, ...extra,
});

const scroll = (width: number): Extra => ({ width, scroll_rate: 900, scroll_start_delay: 1500, scroll_repeat_delay: 1500 });
const up = (s: unknown): string => asciiSafe(s).toUpperCase();
const blinkOn = (tick: number): boolean => ((tick >> 1) & 1) === 0;

const PROVIDER: Record<string, string> = { jenkins: 'JENKINS', github: 'GITHUB', demo: 'DEMO' };

const ERROR_TEXT: Record<string, [string, string]> = {
  auth: ['AUTH ERR', 'CHECK USER ID AND API TOKEN (JENKINS) OR THE GITHUB TOKEN'],
  notfound: ['NOT FOUND', 'CHECK THE JOB NAME OR OWNER/REPO. PRIVATE REPOS NEED A TOKEN'],
  badurl: ['BAD URL', 'THE ADDRESS MUST START WITH HTTP:// OR HTTPS://'],
  network: ['NO NET', 'CHECK WI-FI AND THE SERVER ADDRESS'],
  timeout: ['TIMEOUT', 'THE SERVER DOES NOT ANSWER IN TIME'],
  ratelimit: ['RATE LIMIT', 'API QUOTA USED UP. WAITING FOR THE RESET. A TOKEN RAISES THE LIMIT'],
  toobig: ['TOO BIG', 'THE API ANSWER IS TOO LARGE FOR THE APP MEMORY'],
  parse: ['BAD JSON', 'NOT JSON: A LOGIN PAGE OR A PROXY IN BETWEEN?'],
  http: ['HTTP ERR', 'THE SERVER ANSWERED WITH AN ERROR. SEE THE CONSOLE'],
};

function messageBack(m: Model): DisplayElement[] {
  const head = up(PROVIDER[m.provider] ?? 'CI') + ' WEATHER';
  if (m.mode === 'setup') {
    return [
      text('kh', 4, 4, head, G.light, 'small'),
      text('k1', 4, 22, 'NOT SET UP', G.white, 'large'),
      text('k2', 4, 46, 'OPEN WEB UI > APPS > SETTINGS', G.mid, 'small', scroll(SAFE_W)),
      text('k3', 4, 58, 'PRESS START FOR DEMO', G.mid, 'small', scroll(SAFE_W)),
    ];
  }
  if (m.error) {
    const e = ERROR_TEXT[m.error.kind] ?? ['ERROR', 'SEE THE CONSOLE'];
    return [
      text('kh', 4, 4, head, G.light, 'small'),
      text('k1', 4, 22, e[0], G.white, 'large'),
      text('k2', 4, 50, e[1], G.mid, 'small', scroll(SAFE_W)),
    ];
  }
  return [text('kh', 4, 4, head, G.light, 'small'), text('k1', 4, 30, 'LOADING', G.mid, 'large')];
}

function alertBack(s: Snapshot): DisplayElement[] {
  const b = s.build;
  if (!b) return [];
  const who: string[] = [];
  if (b.culprit) who.push(up(b.culprit));
  if (b.branch) who.push(up(b.branch));
  return [
    rect('kb', 0, 0, SAFE_R + 4, 3, G.white),
    text('kh', 4, 6, up(s.job), G.light, 'small', scroll(104)),
    text('kn', SAFE_R, 6, '#' + String(b.number), G.mid, 'small', { align: 'top_right' }),
    text('k1', 4, 20, 'BUILD FAILED', G.white, 'large'),
    text('k2', 4, 46, s.failedStage ? 'STAGE: ' + up(s.failedStage) : 'NO STAGE INFO', G.light, 'small', scroll(SAFE_W)),
    text('k3', 4, 58, s.demo ? 'DEMO FAIL' : who.join(' / ') || 'UNKNOWN AUTHOR', G.mid, 'small', scroll(SAFE_W)),
    rect('ke', 0, BACK_H - 3, SAFE_R + 4, 3, G.white),
  ];
}

/** Who / branch of the newest build, for the notification screens. */
function whoOf(b: NonNullable<Snapshot['build']>, demo: boolean): string {
  if (demo) return 'DEMO';
  const who: string[] = [];
  if (b.culprit) who.push(up(b.culprit));
  if (b.branch) who.push(up(b.branch));
  return who.join(' / ');
}

/** Build fixed (green again after a failure): shown together with the front "FIXED!" flash. */
function fixedBack(s: Snapshot, tick: number): DisplayElement[] {
  const b = s.build;
  if (!b) return [];
  const edge = blinkOn(tick) ? G.white : G.dim;
  return [
    rect('kb', 0, 0, SAFE_R + 4, 3, edge),
    text('kh', 4, 6, up(s.job), G.light, 'small', scroll(104)),
    text('kn', SAFE_R, 6, '#' + String(b.number), G.mid, 'small', { align: 'top_right' }),
    text('k1', 4, 20, 'FIXED!', G.white, 'large'),
    text('k2', 4, 46, 'BUILD #' + String(b.number) + ' PASS', G.light, 'small', scroll(SAFE_W)),
    text('k3', 4, 58, whoOf(b, s.demo) || 'BACK TO PASS', G.mid, 'small', scroll(SAFE_W)),
    rect('ke', 0, BACK_H - 3, SAFE_R + 4, 3, edge),
  ];
}

/** A build finished while nobody pressed a button (same moment the front diamond pulses). */
function newBuildBack(s: Snapshot): DisplayElement[] {
  const b = s.build;
  if (!b) return [];
  const st = b.result === 'SUCCESS' ? 'PASS' : b.result === 'FAILURE' ? 'FAIL' : b.result === 'UNSTABLE' ? 'WARN' : b.result === 'ABORTED' ? 'ABRT' : String(b.result ?? 'N/A').slice(0, 4);
  return [
    text('kh', 4, 6, up(s.job), G.light, 'small', scroll(104)),
    text('kn', SAFE_R, 6, '#' + String(b.number), G.mid, 'small', { align: 'top_right' }),
    text('k1', 4, 20, 'NEW BUILD', G.white, 'large'),
    text('k2', 4, 46, '#' + String(b.number) + ' ' + st + (b.finishedAt !== null ? ' ' + fmtAgo(Date.now() - b.finishedAt) : ''), G.light, 'small', scroll(SAFE_W)),
    text('k3', 4, 58, whoOf(b, s.demo) || 'PRESS ANY BUTTON', G.mid, 'small', scroll(SAFE_W)),
  ];
}

/** The newest build is unseen: its notification alternates with the dashboard (4 s each), like the front info line. */
function newBuildShown(m: Model, s: Snapshot): boolean {
  const b = s.build;
  if (m.unseen === null || !b || b.building || b.number !== m.unseen) return false;
  return Math.floor(m.tick / TIMING.infoTicks) % 2 === 0;
}

const countOf = (list: HistoryItem[], r: string): number => list.filter((h) => !h.building && h.result === r).length;

function dashboard(m: Model, s: Snapshot, tick: number): DisplayElement[] {
  const list = s.history.slice(-5);
  const b = s.build;
  const els: DisplayElement[] = [
    text('kh', 4, 0, ([m.provider === 'demo' ? '' : up(PROVIDER[m.provider] ?? ''), up(s.job)].filter((x) => x !== '').join(' ')), G.light, 'small', scroll(104)),
    rect('kl', 4, 11, SAFE_W, 1, G.dark),
  ];
  if (b) els.push(text('kn', SAFE_R, 0, '#' + String(b.number), G.mid, 'small', { align: 'top_right' }));

  // health + counts
  els.push(text('kt', 4, 12, 'HEALTH', G.mid, 'small'));
  els.push(text('kv', 4, 19, s.health === null ? '--' : String(s.health) + '%', G.white, 'large'));
  const running = list.filter((h) => h.building).length;
  els.push(text('k1', 80, 12, 'PASS ' + String(countOf(list, 'SUCCESS')), G.light, 'small'));
  els.push(text('k2', 80, 22, 'FAIL ' + String(countOf(list, 'FAILURE')), G.white, 'small'));
  els.push(text('k3', 80, 32, 'RUN ' + String(running), G.mid, 'small'));

  // who / when / branch of the newest build
  const last = list[list.length - 1];
  if (last) {
    const bits: string[] = [];
    const who = last.culprit ?? (b ? b.culprit : null);
    const branch = last.branch ?? (b ? b.branch : null);
    const at = last.finishedAt ?? (b ? b.finishedAt : null);
    if (who) bits.push(up(who));
    if (branch) bits.push(up(branch));
    if (last.building) bits.push('RUNNING');
    else if (at !== null) bits.push(fmtAgo(Date.now() - at));
    if (bits.length > 0) els.push(text('kw', 4, 42, bits.join(' / '), G.light, 'small', scroll(SAFE_W)));
  }

  // sparkline: bar height = duration, hollow = failed, blinking = running; the selected build has a glow.
  // The glow element always exists and is always sent first: elements are drawn in the order they were
  // created, so one created later (when you start browsing) would cover the bars.
  const durs = list.map((h) => h.durationMs ?? 0);
  const max = Math.max(1, ...durs);
  const baseY = 68;
  const geo = list.map((h, i) => {
    const ht = h.building ? 10 : durs[i] ? 5 + Math.round((11 * (durs[i] as number)) / max) : 8;
    return { x: 8 + (i + 5 - list.length) * 27, y: baseY - ht, ht }; // 5 bars of 20 px centred in the free area
  });
  const g = m.view === 'history' || m.view === 'info' ? geo[m.sel] : undefined;
  els.push(g
    // opaque greys, not alpha: the panel is greyscale and blending is not guaranteed
    ? rect('kq', g.x - 3, g.y - 3, 26, g.ht + 6, blinkOn(tick) ? G.dim : G.dark)
    : rect('kq', BACK_W, BACK_H, 1, 1, G.dark)); // no selection: parked off-screen, keeps its place in the order
  list.forEach((h, i) => {
    const { x, y, ht } = geo[i] as { x: number; y: number; ht: number };
    if (h.building) els.push(hollow('kc' + String(i), x, y, 20, ht, blinkOn(tick) ? G.white : G.dim));
    else if (h.result === 'FAILURE') els.push(hollow('kc' + String(i), x, y, 20, ht, G.white));
    else els.push(rect('kc' + String(i), x, y, 20, ht, h.result === 'SUCCESS' ? G.light : G.dim));
    els.push(text('kd' + String(i), x, baseY + 1, '#' + String(h.number % 1000), G.mid, 'small'));
  });
  return els;
}

/** True while the back display shows the NEW BUILD notice instead of the dashboard. */
function backNotice(m: Model, scene: SceneName): boolean {
  return !!m.snapshot && m.mode !== 'setup' && scene !== 'alert' && scene !== 'flash' && newBuildShown(m, m.snapshot);
}

/** Elements for the back display. */
export function composeBack(m: Model, scene: SceneName): DisplayElement[] {
  if (m.mode === 'setup' || !m.snapshot) return messageBack(m);
  if (scene === 'alert') return alertBack(m.snapshot);
  if (scene === 'flash') return fixedBack(m.snapshot, m.tick);
  if (backNotice(m, scene)) return newBuildBack(m.snapshot);
  return dashboard(m, m.snapshot, m.tick);
}
