// Shared data model. `Snapshot` is the single contract between data sources
// (Jenkins client, demo mock) and the renderer.

export type StageState = 'done' | 'active' | 'failed' | 'unstable' | 'pending';

export interface Stage {
  name: string;
  state: StageState;
}

export interface BuildInfo {
  number: number;
  building: boolean;
  result: string | null;
  percent: number | null;
  elapsedMs: number | null;
  /** Estimated time left (from the previous builds), null when unknown. */
  etaMs: number | null;
  culprit: string | null;
  /** Epoch ms when the build ended (finished builds), for "5M AGO". */
  finishedAt: number | null;
  /** Total run time of a finished build. */
  durationMs: number | null;
  /** Branch the build ran on, when the provider tells. */
  branch: string | null;
}

export interface HistoryItem {
  number: number;
  result: string | null;
  building: boolean;
  /** Who started it, when it ended, how long it took, on which branch (when the provider tells). */
  culprit?: string | null;
  finishedAt?: number | null;
  durationMs?: number | null;
  branch?: string | null;
}

/** One finished (or running) build seen through the "last 5" browser. */
export interface BuildDetail {
  number: number;
  result: string | null;
  building: boolean;
  stages: Stage[];
  failedStage: string | null;
  culprit: string | null;
  /** Stages could not be fetched (API quota): show a plain bar, do not cache. */
  partial?: boolean;
}

export interface Snapshot {
  job: string;
  health: number | null;
  build: BuildInfo | null;
  stages: Stage[];
  activeName: string | null;
  failedStage: string | null;
  /** Newest build last, at most 10 entries. */
  history: HistoryItem[];
  demo: boolean;
  /** Demo only: edge-triggered build events (flash / sound), since demo scenarios can be skipped. */
  demoEvent?: 'fail' | 'recover' | 'pass';
  /** Demo only: pins the UI to a view (the demo plays the wheel for the judges). */
  demoView?: { view: View; sel?: number };
}

export interface DataSource {
  fetchSnapshot(): Promise<Snapshot>;
  fetchDetail(number: number): Promise<BuildDetail>;
  /** Minimum delay before the next poll (API rate limits); 0 = no constraint. */
  minDelayMs?(): number;
}

/** Demo source: scenarios can be skipped with Start / the wheel. */
export interface DemoSource extends DataSource {
  jump(delta: number): void;
}

export type ErrorKind = 'auth' | 'notfound' | 'timeout' | 'network' | 'http' | 'parse' | 'ratelimit' | 'toobig' | 'badurl';
export type Provider = 'jenkins' | 'github';

export interface ApiError extends Error {
  kind: ErrorKind;
}

export interface Settings {
  demo: boolean;
  /** false = Jenkins, true = GitHub Actions. */
  github: boolean;
  jenkins_url: string;
  job: string;
  user: string;
  api_token: string;
  gh_token: string;
  gh_repo: string;
  gh_workflow: string;
  gh_branch: string;
  poll_idle_s: number;
  poll_build_s: number;
  fail_sound: string;
  ok_sound: string;
  led_alerts: boolean;
}

export type Mode = 'setup' | 'demo' | 'live';
/** main = general info, deploy = pipeline bar (Start), history = last-5 browser (wheel), info = when/who/branch/duration (OK). */
export type View = 'main' | 'deploy' | 'history' | 'info';
export type SceneName = 'boot' | 'setup' | 'main' | 'deploy' | 'history' | 'info' | 'replay' | 'alert' | 'flash' | 'error';

/** Everything the scenes need to draw one frame. */
export interface Model {
  mode: Mode;
  provider: Provider | 'demo';
  snapshot: Snapshot | null;
  error: ApiError | null;
  ackBuild: number | null;
  view: View;
  /** Index inside the last-5 list (0 = oldest on the left). */
  sel: number;
  detail: BuildDetail | null;
  flashUntil: number;
  /** Smooth switch between two builds in the history / info views (p = 0..1). */
  trans: { from: number; to: number; p: number } | null;
  /** Build that finished while nobody pressed a button: its diamond keeps pulsing until the next input. */
  unseen: number | null;
  /** Fast replay of a build that passed between two polls (its stage animation was missed). */
  replay: { start: number; number: number; stages: Stage[] } | null;
  tick: number;
}

export type ElementValue = string | number | string[] | undefined;
export interface DisplayElement {
  id: string;
  [key: string]: ElementValue;
}

export interface Frame {
  scene: SceneName;
  elements: DisplayElement[];
  /** Side LED colour for this frame (opaque black = off). */
  led: string;
}
