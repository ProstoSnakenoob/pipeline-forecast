import type { Provider, Settings } from './types.js';

export const SCREEN = { w: 72, h: 16 } as const;
export const PRIORITY = 50;
export const TICK_MS = 250; // animation clock; every visual effect is a multiple of it

// All colours are #RRGGBBAA (8 digits are required by the firmware).
export const COLOR = {
  white: '#FFFFFFFF',
  dim: '#FFFFFF80',
  green: '#22C55EFF',
  greenDark: '#0B3D1EFF',
  red: '#FF4D4DFF',
  redDark: '#7A1010FF',
  pink: '#FFC9C9FF',
  amber: '#FFB000FF',
  blue: '#3B82F6FF',
  yellow: '#FACC15FF',
  violet: '#B388FFFF',
  ledOff: '#000000FF',
  ledBuild: '#2F6BFFFF',
  pending: '#2A2F3AFF',
  clear: '#00000000',
} as const;

// The `small` font has 5-row capitals with 2 empty rows above them: a text element at y
// puts its capitals on rows y+2 .. y+6. Two lines therefore sit at y=0 (rows 2-6) and y=7 (rows 9-13).
export const LAYOUT = {
  textX: 18,
  textW: 54,
  line1Y: 0,
  line2Y: 7,
  barY: 10,
  barH: 6,
  diamondY: 9,
  diamondW: 5,
  diamondStep: 8,
  dotsY: 8,
  scroll: { rate: 900, startDelay: 1500, repeatDelay: 1500 }, // rate = px / minute
} as const;

export const POLL = {
  idleS: 30,
  buildS: 3,
  demoMs: 500,
  maxBackoffMs: 120000,
  timeoutMs: 8000,
} as const;

/** Timings in animation ticks (1 tick = TICK_MS). */
export const TIMING = {
  flashTicks: 12,        // green "fixed" flash
  setupGraceMs: 8000,    // how long the setup hint shows before demo starts
  viewTicks: 40,         // deploy / history view returns to main after 10 s
  detailDebounceMs: 300, // wheel spinning: wait before requesting a build's stages
  infoTicks: 16,         // main screen info line rotates every 4 s
  transMs: 360,          // smooth switch between two builds
  transFrameMs: 70,      // frame period while it runs (faster than the 250 ms tick)
  replayStepTicks: 2,    // replay: one stage per 0.5 s
  replayHoldTicks: 8,    // replay: the final green bar stays for 2 s
} as const;

export const DEFAULT_SETTINGS: Settings = {
  demo: false,
  github: false,
  jenkins_url: '',
  job: '',
  user: '',
  api_token: '',
  gh_token: '',
  gh_repo: '',
  gh_workflow: '',
  gh_branch: '',
  poll_idle_s: POLL.idleS,
  poll_build_s: POLL.buildS,
  fail_sound: '',
  ok_sound: '',
  led_alerts: true,
};

function str(v: unknown, d: string): string {
  return typeof v === 'string' ? v.trim() : d;
}
function bool(v: unknown, d: boolean): boolean {
  return typeof v === 'boolean' ? v : d;
}
function int(v: unknown, d: number, lo: number, hi: number): number {
  const n = typeof v === 'number' && isFinite(v) ? Math.round(v) : d;
  return n < lo ? lo : n > hi ? hi : n;
}

/** Validate the raw settings object coming from the device. */
export function normalizeSettings(raw: Record<string, unknown>): Settings {
  const d = DEFAULT_SETTINGS;
  return {
    demo: bool(raw.demo, d.demo),
    github: bool(raw.github, d.github),
    jenkins_url: str(raw.jenkins_url, d.jenkins_url),
    job: str(raw.job, d.job),
    user: str(raw.user, d.user),
    api_token: str(raw.api_token, d.api_token),
    gh_token: str(raw.gh_token, d.gh_token),
    gh_repo: str(raw.gh_repo, d.gh_repo),
    gh_workflow: str(raw.gh_workflow, d.gh_workflow),
    gh_branch: str(raw.gh_branch, d.gh_branch),
    poll_idle_s: int(raw.poll_idle_s, d.poll_idle_s, 10, 300),
    poll_build_s: int(raw.poll_build_s, d.poll_build_s, 2, 15),
    fail_sound: str(raw.fail_sound, d.fail_sound),
    ok_sound: str(raw.ok_sound, d.ok_sound),
    led_alerts: bool(raw.led_alerts, d.led_alerts),
  };
}

export function splitJobs(job: string): string[] {
  return job.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
}

export function providerOf(s: Settings): Provider {
  return s.github ? 'github' : 'jenkins';
}

/** Jobs (Jenkins) or repositories (GitHub) to watch; several are separated by commas. */
export function targetsOf(s: Settings): string[] {
  return s.github ? splitJobs(s.gh_repo).filter((r) => r.indexOf('/') > 0) : splitJobs(s.job);
}

/** True when the selected provider has everything it needs to start polling. */
export function isConfigured(s: Settings): boolean {
  return s.github ? targetsOf(s).length > 0 : s.jenkins_url !== '' && targetsOf(s).length > 0;
}

/** GitHub allows 60 requests/h without a token (5000 with one): keep sane floors. */
export function pollSeconds(s: Settings): { idle: number; build: number } {
  if (!s.github) return { idle: s.poll_idle_s, build: s.poll_build_s };
  return { idle: Math.max(s.poll_idle_s, 30), build: Math.max(s.poll_build_s, 5) };
}
