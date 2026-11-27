// Procedural 16x16 weather sprites. Each frame is composed on a tiny grid and then
// run-length merged into the fewest rectangles (the firmware draws rectangles, not raw bitmaps).

const N = 16;

type Grid = string[]; // N*N cells; '' = transparent, otherwise a PAL key
export interface Rect { x: number; y: number; w: number; h: number; color: string }

const PAL: Record<string, string> = {
  Y: '#FFD60AFF', // sun
  O: '#FF9F0AFF', // rays
  L: '#DCE6F2FF', // light cloud
  S: '#9FB0C5FF', // light cloud shade
  D: '#6B788AFF', // dark cloud
  K: '#3D4655FF', // dark cloud shade
  B: '#2F8CFFFF', // rain
  F: '#FFE600FF', // lightning
};

const CLOUD = [
  '....aaaa......',
  '...aaaaaa.aa..',
  '.aaaaaaaaaaaa.',
  'aaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaa',
  '.bbbbbbbbbbbb.',
];
const BOLT = ['..###', '.###.', '###..', '.####', '..##.', '.##..', '.#...'];
const CLOUD_LIGHT: Record<string, string> = { a: 'L', b: 'S' };
const CLOUD_DARK: Record<string, string> = { a: 'D', b: 'K' };

function blank(): Grid { return new Array<string>(N * N).fill(''); }
function put(g: Grid, x: number, y: number, c: string): void {
  if (x >= 0 && x < N && y >= 0 && y < N) g[y * N + x] = c;
}
function stamp(g: Grid, rows: string[], ox: number, oy: number, map: Record<string, string> | null): void {
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const ch = row.charAt(x);
      if (ch !== '.') put(g, ox + x, oy + y, map ? (map[ch] ?? '') : 'F');
    }
  });
}
function disc(g: Grid, cx: number, cy: number, r2: number, c: string): void {
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2) put(g, x, y, c);
    }
  }
}

// --- the five weather kinds ---------------------------------------------------------

function sun(f: number): Grid {
  const g = blank();
  disc(g, 8, 8, 10, 'Y');
  for (const d of [5, 6]) {
    if (f % 2 === 0) {
      put(g, 8, 8 - d, 'O'); put(g, 8, 8 + d, 'O'); put(g, 8 - d, 8, 'O'); put(g, 8 + d, 8, 'O');
    } else {
      put(g, 9 - d, 9 - d, 'O'); put(g, 7 + d, 9 - d, 'O'); put(g, 9 - d, 7 + d, 'O'); put(g, 7 + d, 7 + d, 'O');
    }
  }
  return g;
}

function sunCloud(f: number): Grid {
  const g = blank();
  disc(g, 5, 6, 7, 'Y');
  const rays = f % 2 === 0 ? [[5, 2], [1, 6], [9, 6]] : [[2, 3], [8, 3], [2, 9]];
  rays.forEach((p) => put(g, p[0] as number, p[1] as number, 'O'));
  stamp(g, CLOUD, 2, 8, CLOUD_LIGHT);
  return g;
}

function cloud(f: number): Grid {
  const g = blank();
  stamp(g, CLOUD, [0, 1, 2, 1][f % 4] as number, 5, CLOUD_LIGHT);
  return g;
}

function rain(f: number): Grid {
  const g = blank();
  stamp(g, CLOUD, 1, 2, CLOUD_DARK);
  [4, 8, 12].forEach((x, i) => {
    const y = 9 + ((f * 2 + i * 2) % 6);
    put(g, x, y, 'B');
    put(g, x, y + 1, 'B');
  });
  return g;
}

const FLASH = [0, 0, 0, 0, 1, 0, 1, 1];
function storm(f: number): Grid {
  const g = blank();
  const flash = FLASH[f % FLASH.length] === 1;
  stamp(g, CLOUD, 1, 1, flash ? CLOUD_LIGHT : CLOUD_DARK);
  if (flash) stamp(g, BOLT, 6, 7, null);
  return g;
}

export type WeatherKind = 'sun' | 'suncloud' | 'cloud' | 'rain' | 'storm';

/** frames = distinct frames, div = animation ticks per frame (tick = 250 ms). */
export const KINDS: Record<WeatherKind, { draw: (f: number) => Grid; frames: number; div: number }> = {
  sun: { draw: sun, frames: 2, div: 3 },
  suncloud: { draw: sunCloud, frames: 2, div: 3 },
  cloud: { draw: cloud, frames: 4, div: 3 },
  rain: { draw: rain, frames: 3, div: 2 },
  storm: { draw: storm, frames: 8, div: 1 },
};

/** Jenkins health score -> weather kind. */
export function weatherKind(score: number | null): WeatherKind {
  if (score === null) return 'cloud';
  if (score >= 80) return 'sun';
  if (score >= 60) return 'suncloud';
  if (score >= 40) return 'cloud';
  if (score >= 20) return 'rain';
  return 'storm';
}

/** Merge a grid into rectangles: horizontal runs first, then identical runs stacked vertically. */
export function gridToRects(g: Grid, ox: number, oy: number): Rect[] {
  const rects: Rect[] = [];
  const open: Record<string, Rect & { bottom: number }> = {};
  for (let y = 0; y < N; y++) {
    let x = 0;
    while (x < N) {
      const c = g[y * N + x] as string;
      if (!c) { x++; continue; }
      let w = 1;
      while (x + w < N && g[y * N + x + w] === c) w++;
      const key = String(x) + ',' + String(w) + ',' + c;
      const prev = open[key];
      if (prev && prev.bottom === y) {
        prev.h++;
        prev.bottom++;
      } else {
        const r = { x: ox + x, y: oy + y, w, h: 1, color: PAL[c] as string, bottom: y + 1 };
        open[key] = r;
        rects.push(r);
      }
      x += w;
    }
  }
  return rects.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h, color: r.color }));
}

/** Rectangles for the sprite of `kind` at animation `tick`, placed at (ox, oy). */
export function weatherRects(kind: WeatherKind, tick: number, ox: number, oy: number): Rect[] {
  const k = KINDS[kind];
  const f = Math.floor(tick / k.div) % k.frames;
  return gridToRects(k.draw(f), ox, oy);
}
