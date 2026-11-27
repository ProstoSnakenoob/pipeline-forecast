// Headless simulator: runs src/ in Node with a fake device + fake clock and dumps screen states.
// Usage: node --import ./tools/register.mjs tools/sim.mjs out.json [settingsJSON] [samplesCSV] [durationMs]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [outFile, settingsArg = '{"demo":true,"fail_sound":"shared/fail.wav","ok_sound":"shared/ok.wav"}', samplesArg, durArg, inputsArg] = process.argv.slice(2);
const inputs = JSON.parse(inputsArg || '[]'); // [[ms, {key, action}], ...]
const samples = (samplesArg || '1000,2500,4000,6000,8000,9500,11000,13000,14200,16500,17750,20000,22000,24500,27000,29500,30800,31500').split(',').map(Number);
const duration = Number(durArg || 33000);

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jwb-'));
fs.cpSync(path.join(here, '..', 'src'), tmp, { recursive: true });
fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
const mainPath = path.join(tmp, 'main.ts');
fs.writeFileSync(mainPath, fs.readFileSync(mainPath, 'utf8')
  .replace("'./appmeta/manifest.json';", "'./appmeta/manifest.json' with { type: 'json' };"));

// ---- fake clock -----------------------------------------------------------------------
let now = 1_000_000;
let seq = 0;
const timers = new Map();
const errors = [];
const origError = console.error;
console.error = (...a) => { errors.push(a.join(' ')); };
globalThis.Date.now = () => now;
// Like the device runtime: ids start at 0 and clearing an unknown / already-fired timer throws.
globalThis.setTimeout = (fn, ms = 0) => { const id = seq++; timers.set(id, { at: now + ms, fn, every: 0 }); return id; };
globalThis.setInterval = (fn, ms) => { const id = seq++; timers.set(id, { at: now + ms, fn, every: ms }); return id; };
globalThis.clearTimeout = globalThis.clearInterval = (id) => {
  const key = id === undefined ? 0 : id;
  if (!timers.has(key)) throw new Error(`[JsInterval] Interval with ID ${key} is not found`);
  timers.delete(key);
};

// ---- fake device ----------------------------------------------------------------------
const screen = new Map();
const log = { draws: 0, elements: 0, sounds: [], leds: [] };
globalThis.fetch = async (url, opts = {}) => {
  const method = opts.method || 'GET';
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  if (url.includes('/display/draw')) {
    if (method === 'DELETE') screen.clear();
    else {
      const req = JSON.parse(opts.body);
      log.draws++;
      log.elements += req.elements.length;
      if (req.led_notification_color) log.leds.push([now - 1_000_000, req.led_notification_color]);
      req.elements.forEach((e) => screen.set(e.id, e));
    }
    return ok({});
  }
  if (url.includes('/audio/play')) { log.sounds.push([now - 1_000_000, JSON.parse(opts.body).stock_path]); return ok({}); }
  if (url.startsWith('http://ci.local')) { // a tiny fake Jenkins for live-mode checks
    const u = new URL(url);
    const ago = (h) => Date.now() - h * 3600000;
    const bj = (n, result, who) => ({ number: n, result, building: false, timestamp: ago(6 - (n - 40)), duration: 90000, culprits: [{ fullName: who }] });
    const builds = [bj(44, 'SUCCESS', 'maria'), bj(43, 'FAILURE', 'alex'), bj(42, 'SUCCESS', 'ivan'), bj(41, 'SUCCESS', 'maria'), bj(40, 'UNSTABLE', 'ivan')];
    const stages = (bad) => ({ stages: [{ name: 'Build', status: 'SUCCESS' }, { name: 'Test', status: bad ? 'FAILED' : 'SUCCESS' }, { name: 'Deploy', status: bad ? 'NOT_EXECUTED' : 'SUCCESS' }] });
    if (u.pathname === '/job/Test/api/json') return ok({ displayName: 'Test', healthReport: [{ score: 80 }], lastBuild: { number: 44 }, builds });
    if (u.pathname === '/job/Test/lastBuild/api/json') return ok(builds[0]);
    if (u.pathname === '/job/Test/lastBuild/wfapi/describe') return ok(stages(false));
    const m = u.pathname.match(/^\/job\/Test\/(\d+)\/(api\/json|wfapi\/describe)$/);
    if (m) { const b = builds.find((x) => x.number === Number(m[1])); return ok(m[2] === 'api/json' ? b : stages(b.result === 'FAILURE')); }
    return { ok: false, status: 404, json: async () => ({}) };
  }
  if (url.includes('/apps/settings')) return ok({ version: 1, values: JSON.parse(settingsArg) });
  throw new Error('unexpected fetch ' + url);
};
globalThis.listen = (_t, fn) => { globalThis.__input = fn; return () => { globalThis.__input = null; }; };

await import(pathToFileURL(mainPath).href);

const frames = [];
const t0 = now;
const flush = () => new Promise((r) => setImmediate(r));
for (let step = 0; step <= duration; step += 25) {
  now = t0 + step;
  for (;;) {
    let due = null;
    for (const [id, t] of timers) if (t.at <= now && (!due || t.at < due[1].at)) due = [id, t];
    if (!due) break;
    const [id, t] = due;
    if (t.every) t.at += t.every; else timers.delete(id);
    t.fn();
    await flush();
  }
  await flush();
  for (const [at, ev] of inputs) {
    if (at >= step && at < step + 25 && globalThis.__input) { globalThis.__input(ev); await flush(); }
  }
  const s = samples.find((x) => x >= step - 12 && x < step + 13);
  if (s !== undefined && !frames.some((f) => f.t === s)) frames.push({ t: s, elements: [...screen.values()] });
}
fs.writeFileSync(outFile, JSON.stringify(frames));
console.log(`draw requests: ${log.draws} in ${duration / 1000} s (${(log.draws / (duration / 1000)).toFixed(1)}/s), elements sent: ${log.elements}`);
console.log('sounds:', JSON.stringify(log.sounds));
console.log('led:', JSON.stringify(log.leds));
console.log('errors:', JSON.stringify(errors));
console.error = origError;
process.exit(0);
