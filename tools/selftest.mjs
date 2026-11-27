// Unit tests + fake Jenkins. Run: npm test  (node --import ./tools/register.mjs tools/selftest.mjs)
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const load = (f) => import(pathToFileURL(path.join(src, f)).href);
const util = await load('util.ts');
const config = await load('config.ts');
const sprites = await load('sprites.ts');
const mock = await load('mock.ts');
const events = await load('events.ts');
const scenes = await load('scenes.ts');
const { createJenkinsClient } = await load('jenkins.ts');
const gh = await load('github.ts');

let n = 0;
const ok = (name, fn) => { fn(); n++; };

// ---- util ----
ok('base64', () => {
  for (const s of ['Man', 'ab', 'a', '', 'user:tok\u00e9n', '\u0431\u043e\u0431:x']) {
    assert.equal(util.toBase64(s), Buffer.from(s).toString('base64'));
  }
});
ok('ago / ascii / duration', () => {
  assert.equal(util.fmtAgo(12000), '12S AGO');
  assert.equal(util.fmtAgo(5 * 60000 + 1), '5M AGO');
  assert.equal(util.fmtAgo(3 * 3600000), '3H AGO');
  assert.equal(util.fmtAgo(72 * 3600000), '3D AGO');
  assert.equal(util.fmtAgo(-5), '0S AGO');
  assert.equal(util.asciiSafe('\u041e\u043b\u0435\u043a\u0441\u0456\u0439 K.'), 'Oleksii K.');
  assert.equal(util.fmtDuration(83000), '1:23');
});

// ---- settings ----
ok('settings defaults + clamping', () => {
  const s = config.normalizeSettings({ poll_idle_s: 5, poll_build_s: 99, job: ' a , b/c ', led_alerts: 'x' });
  assert.equal(s.poll_idle_s, 10);
  assert.equal(s.poll_build_s, 15);
  assert.equal(s.led_alerts, true);
  assert.deepEqual(config.splitJobs(s.job), ['a', 'b/c']);
  assert.equal(config.normalizeSettings({}).demo, false);
  assert.equal(config.normalizeSettings({}).auto_rotate, undefined);
  const gs = config.normalizeSettings({ github: true, gh_repo: 'a/b, junk, c/d', poll_idle_s: 10, poll_build_s: 2 });
  assert.equal(config.providerOf(gs), 'github');
  assert.deepEqual(config.targetsOf(gs), ['a/b', 'c/d']);
  assert.equal(config.normalizeSettings({ gh_token: ' t ', api_token: 'j' }).gh_token, 't'); // separate from the Jenkins token
  assert.ok(config.isConfigured(gs));
  assert.deepEqual(config.pollSeconds(gs), { idle: 30, build: 5 }); // GitHub floors
  assert.equal(config.isConfigured(config.normalizeSettings({ jenkins_url: 'http://x' })), false);
  assert.ok(config.isConfigured(config.normalizeSettings({ jenkins_url: 'http://x', job: 'j' })));
});

// ---- sprites ----
ok('weather mapping', () => {
  const m = { 100: 'sun', 80: 'sun', 79: 'suncloud', 60: 'suncloud', 59: 'cloud', 40: 'cloud', 39: 'rain', 20: 'rain', 19: 'storm', 0: 'storm' };
  for (const [s, k] of Object.entries(m)) assert.equal(sprites.weatherKind(+s), k);
  assert.equal(sprites.weatherKind(null), 'cloud');
});
let maxRects = 0;
ok('sprite frames fit 16x16', () => {
  for (const k of Object.keys(sprites.KINDS)) {
    for (let t = 0; t < 64; t++) {
      const rs = sprites.weatherRects(k, t, 0, 0);
      maxRects = Math.max(maxRects, rs.length);
      rs.forEach((r) => assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 16 && r.y + r.h <= 16));
    }
  }
});

// ---- events ----
const snap = (number, result, building = false) => ({ build: { number, result, building }, history: [], stages: [] });
ok('failure / recovery / unwatched-pass detection', () => {
  let r = events.detectEvent(null, snap(5, 'FAILURE'));
  assert.deepEqual([r.event, r.fresh], [null, false]); // first sight: show the alert, no sound
  r = events.detectEvent(r.next, snap(5, 'FAILURE'));
  assert.deepEqual([r.event, r.fresh], [null, false]);
  r = events.detectEvent(r.next, snap(6, 'SUCCESS'));
  assert.deepEqual([r.event, r.fresh], ['recover', true]);
  r = events.detectEvent(r.next, snap(7, 'SUCCESS')); // finished between two polls: its animation was missed
  assert.deepEqual([r.event, r.fresh], ['pass', true]);
  r = events.detectEvent(r.next, snap(8, 'SUCCESS'), 8); // we watched #8 run: no replay, still "new"
  assert.deepEqual([r.event, r.fresh], [null, true]);
  r = events.detectEvent(r.next, snap(9, 'FAILURE'));
  assert.deepEqual([r.event, r.fresh], ['fail', true]);
  r = events.detectEvent(r.next, snap(10, null, true));
  assert.deepEqual([r.event, r.fresh], [null, false]);
  assert.equal(r.next.number, 9); // a running build does not overwrite the last finished one
  r = events.detectEvent(r.next, snap(11, 'ABORTED'));
  assert.deepEqual([r.event, r.fresh], [null, true]);
});

// ---- mock + scenes ----
const at = (name, t = 0) => mock.SCENARIOS.find((x) => x.name === name).at(t);
const model = (snapshot, extra = {}) => ({ mode: 'live', snapshot, error: null, ackBuild: null, view: 'main', sel: 4, detail: null, flashUntil: 0, unseen: null, replay: null, trans: null, tick: 0, ...extra });
const demoModel = (ms, extra = {}) => {
  const s = mock.snapshotAt(ms);
  return model(s, { mode: 'demo', view: s.demoView ? s.demoView.view : 'main', sel: s.demoView ? s.demoView.sel : 4, tick: Math.floor(ms / 250), ...extra });
};
ok('demo timeline hits every scene', () => {
  const seen = new Set();
  for (let ms = 0; ms < 56000; ms += 250) {
    const m = demoModel(ms);
    if (m.view === 'history') m.detail = mock.detailFor(mock.snapshotAt(ms).history.slice(-5)[m.sel].number);
    seen.add(scenes.pickScene(m));
  }
  assert.deepEqual([...seen].sort(), ['alert', 'deploy', 'history', 'info', 'main']);
  const ev = new Set(); for (let ms = 0; ms < 56000; ms += 250) ev.add(mock.snapshotAt(ms).demoEvent);
  assert.ok(ev.has('fail') && ev.has('recover') && ev.has('pass'));
});
ok('overlays and view switching', () => {
  const failed = at('FAIL', 5000);
  assert.equal(scenes.pickScene(model(failed)), 'alert');
  assert.equal(scenes.pickScene(model(failed, { ackBuild: 144 })), 'main');
  assert.equal(scenes.pickScene(model(failed, { ackBuild: 144, view: 'deploy' })), 'deploy');
  assert.equal(scenes.pickScene(model(failed, { view: 'history' })), 'history'); // wheel beats the alert
  assert.equal(scenes.pickScene(model(failed, { flashUntil: 5, tick: 1 })), 'flash');
  assert.equal(scenes.pickScene(model(at('BUILD', 3000))), 'deploy'); // running build
  assert.equal(scenes.pickScene(model(null, { mode: 'setup' })), 'setup');
  assert.equal(scenes.pickScene(model(null)), 'boot');
  assert.equal(scenes.pickScene(model(null, { error: { kind: 'auth' } })), 'error');
});
ok('error screen: provider, hint and short code', () => {
  const f = scenes.composeFrame(model(null, { error: { kind: 'auth' }, provider: 'jenkins' }));
  assert.equal(f.scene, 'error');
  assert.equal(f.elements.find((e) => e.id === 'e2').text, 'AUTH ERR');
  assert.equal(f.elements.find((e) => e.id === 'e1').text, 'JENKINS: CHECK USER ID AND API TOKEN');
  const g = scenes.composeFrame(model(null, { error: { kind: 'notfound' }, provider: 'github' }));
  assert.ok(g.elements.find((e) => e.id === 'e1').text.startsWith('GITHUB: CHECK OWNER/REPO'));
  for (const k of ['auth', 'notfound', 'timeout', 'network', 'http', 'parse', 'ratelimit', 'toobig', 'badurl']) {
    const e = scenes.composeFrame(model(null, { error: { kind: k } })).elements;
    assert.equal(e.find((x) => x.id === 'e1').text, e.find((x) => x.id === 'e1').text.toUpperCase());
  }
});
ok('main: info line + 5 diamonds, newest on the right', () => {
  const f = scenes.composeFrame(demoModel(1000));
  assert.equal(f.scene, 'main');
  const rows = new Set(f.elements.filter((e) => /^m\d\d$/.test(e.id)).map((e) => e.id[1]));
  assert.equal(rows.size, 5);
  const last = f.elements.find((e) => e.id === 'm42'); // widest row of the newest diamond
  assert.ok(last.x + last.width <= 72);
  const info = f.elements.find((e) => e.id === 'in');
  assert.equal(info.text, '#142 PASS');
  assert.equal(f.led, '#000000FF');
});
ok('rectangles never inherit the default white border; text is capitals', () => {
  for (let ms = 0; ms < 56000; ms += 250) {
    const m = demoModel(ms);
    if (m.view === 'history') m.detail = mock.detailFor(mock.snapshotAt(ms).history.slice(-5)[m.sel].number);
    const f = scenes.composeFrame(m);
    for (const e of f.elements) {
      if (e.type === 'rectangle' && e.fill !== 'none') assert.equal(e.border_width, 0, e.id);
      if (e.type === 'text') assert.equal(e.text, e.text.toUpperCase(), e.id);
    }
  }
});
ok('history: failed build shows its failing stage in red', () => {
  const s = at('WHEEL', 4000);
  const list = s.history.slice(-5);
  const idx = list.findIndex((h) => h.number === 140);
  const m = model(s, { view: 'history', sel: idx, detail: mock.detailFor(140) });
  const f = scenes.composeFrame(m);
  assert.equal(f.scene, 'history');
  assert.equal(f.elements.find((e) => e.id === 'sn').text, 'FAIL: PACKAGE');
  assert.equal(f.elements.filter((e) => /^b\d$/.test(e.id)).filter((e) => e.fill_colors[0] === '#FF4D4DFF').length, 1);
  const loading = scenes.composeFrame(model(s, { view: 'history', sel: idx, detail: null }));
  assert.equal(loading.elements.find((e) => e.id === 'sn').text, '#140 ...');
});
ok('replay: stages light up one by one, then PASS and green LED, then back to main', () => {
  const s = at('MISSED'); // build #146, five green stages
  const m = (tick) => model(s, { replay: { start: 10, number: 146, stages: s.stages }, tick });
  const bars = (f) => f.elements.filter((e) => /^b\d$/.test(e.id)).map((e) => e.fill_colors[0]);
  const GREEN = '#22C55EFF', GREY = '#2A2F3AFF';
  assert.equal(scenes.pickScene(m(10)), 'replay');
  let f = scenes.composeFrame(m(10)); // step 0: first stage running (blue/yellow), the rest waiting
  assert.equal(f.elements.find((e) => e.id === 'sn').text, 'CHECKOUT');
  assert.equal(bars(f).filter((c) => c === GREY).length, 4);
  assert.equal(f.led, '#2F6BFFFF');
  f = scenes.composeFrame(m(14)); // step 2: two done
  assert.equal(bars(f).filter((c) => c === GREEN).length, 2);
  f = scenes.composeFrame(m(20)); // all done
  assert.deepEqual(bars(f), [GREEN, GREEN, GREEN, GREEN, GREEN]);
  assert.equal(f.elements.find((e) => e.id === 'sn').text, 'PASS');
  assert.equal(f.led, '#22C55EFF');
  assert.equal(scenes.pickScene(m(10 + scenes.replayTicks(5))), 'main'); // replay is over
  assert.equal(scenes.pickScene(model(s, { replay: { start: 10, number: 146, stages: s.stages }, tick: 14, view: 'history' })), 'history'); // the user can always take over
});
ok('unseen: newest diamond pops (7x7 colour <-> 5x5 white), info says NEW', () => {
  const s = at('SUNNY'); // newest build #142
  const rows = (f) => f.elements.filter((e) => /^m4\d$/.test(e.id));
  const a = scenes.composeFrame(model(s, { unseen: 142, tick: 0 }));
  assert.equal(rows(a).length, 7);
  assert.equal(rows(a)[3].width, 7);
  const b = scenes.composeFrame(model(s, { unseen: 142, tick: 2 }));
  assert.equal(rows(b).length, 5);
  assert.equal(rows(b)[2].fill_colors[0], '#FFFFFFFF');
  const quiet = scenes.composeFrame(model(s, { unseen: null, tick: 0 }));
  assert.equal(rows(quiet).length, 5);
  assert.equal(a.elements.find((e) => e.id === 'in').text, 'NEW #142 PASS');
  assert.equal(quiet.elements.find((e) => e.id === 'in').text, '#142 PASS');
});
ok('info: who / when / branch / duration of the selected build, state colours', () => {
  const f = scenes.composeFrame(model(at('INFO'), { view: 'info' })); // newest build #143
  assert.equal(f.scene, 'info');
  assert.equal(f.elements.find((e) => e.id === 'i1').text, 'PASS 5M AGO');
  assert.equal(f.elements.find((e) => e.id === 'i2').text, 'IVAN.U / MAIN / 1:21');
  // the wheel moves to the failed #140: its own state, its own author
  const sel = scenes.composeFrame(model(at('INFO'), { view: 'info', sel: 1 }));
  assert.ok(sel.elements.find((e) => e.id === 'i1').text.startsWith('FAIL '));
  assert.equal(sel.elements.find((e) => e.id === 'i1').color, '#FF4D4DFF');
  assert.ok(sel.elements.find((e) => e.id === 'i2').text.startsWith('ALEX.K / DEV')); // 140 % 4 === 0 -> dev
  // left strip: five segments, each in its build's colour, the selected one wide
  const strip = (fr) => fr.elements.filter((e) => /^s\d$/.test(e.id));
  assert.equal(strip(sel).length, 5);
  assert.deepEqual(strip(sel).map((e) => e.width), [2, 2, 2, 2, 2]); // same size: the shadow marks the selection
  const sh = sel.elements.find((e) => e.id === 'ss');
  assert.equal(sh.y, 1 + 3 - 1); // shadow behind segment 1
  assert.deepEqual([sh.x, sh.width, sh.height], [0, 6, 4]); // 6x4 halo...
  assert.deepEqual([strip(sel)[1].x, strip(sel)[1].width, strip(sel)[1].height], [2, 2, 2]); // ...centred on the 2x2 segment
  assert.match(sh.fill_colors[0], /^#FF4D4D/); // in the build's own colour
  assert.equal(strip(sel)[1].fill_colors[0], '#FF4D4DFF');
  assert.equal(strip(sel)[0].fill_colors[0], '#22C55EFF');
  const run = scenes.composeFrame(model(at('BUILD', 3000), { view: 'info' }));
  assert.equal(run.elements.find((e) => e.id === 'i1').text, 'RUNNING 0:03');
  assert.equal(run.elements.find((e) => e.id === 'i2').text, 'IVAN.U / MAIN');
  const bare = at('INFO');
  const nobody = scenes.composeFrame(model({
    ...bare,
    history: bare.history.map((h) => ({ ...h, culprit: null, branch: null, finishedAt: null, durationMs: null })),
    build: { ...bare.build, culprit: null, branch: null, durationMs: null, finishedAt: null },
  }, { view: 'info' }));
  assert.equal(nobody.elements.find((e) => e.id === 'i1').text, 'PASS');
  assert.equal(nobody.elements.find((e) => e.id === 'i2').text, '#143');
  assert.equal(scenes.pickScene(model(at('FAIL', 5000), { view: 'info' })), 'info'); // beats the alert
});
ok('history: state-coloured markers, selected one is bigger', () => {
  const s = at('WHEEL', 4000);
  const f = scenes.composeFrame(model(s, { view: 'history', sel: 1, detail: mock.detailFor(140) }));
  const dots = f.elements.filter((e) => /^p\d$/.test(e.id));
  assert.equal(dots.length, 5);
  assert.deepEqual(dots.map((e) => e.width), [4, 4, 4, 4, 4]);
  const ps = f.elements.find((e) => e.id === 'ps'); // blinking shadow behind the selected marker
  assert.deepEqual([ps.x, ps.y, ps.width, ps.height], [27, 7, 6, 3]);
  const dim = scenes.composeFrame(model(s, { view: 'history', sel: 1, tick: 2 })).elements.find((e) => e.id === 'ps');
  assert.notEqual(ps.fill_colors[0], dim.fill_colors[0]); // it blinks
  assert.equal(dots[1].fill_colors[0], '#FF4D4DFF'); // #140 failed
  assert.equal(dots[0].fill_colors[0], '#22C55EFF');
});
ok('smooth switch between builds: fade out / fade in, shadow glides', () => {
  const s = at('INFO');
  const f = (p, extra = {}) => scenes.composeFrame(model(s, { view: 'info', sel: 2, trans: { from: 1, to: 2, p }, ...extra }));
  const alpha = (fr) => parseInt(fr.elements.find((e) => e.id === 'i1').color.slice(7, 9), 16);
  assert.equal(f(0).elements.find((e) => e.id === 'i1').text.startsWith('FAIL'), true); // old build still shown
  assert.equal(alpha(f(0)), 255);
  assert.equal(alpha(f(0.5)), 0); // fully faded between the two
  assert.equal(f(0.75).elements.find((e) => e.id === 'i1').text.startsWith('PASS'), true); // new build fading in
  assert.ok(alpha(f(0.75)) > 100 && alpha(f(0.75)) < 160);
  const y = (p) => f(p).elements.find((e) => e.id === 'ss').y;
  assert.ok(y(0) < y(0.5) && y(0.5) < y(1)); // glides downwards, no jump
  assert.equal(f(1).elements.find((e) => e.id === 'ss').y, 1 + 6 - 1);
});
ok('marquee: scrolling text is never re-sent while nothing changes (the firmware keeps scrolling)', () => {
  const same = (m1, m2, id) => JSON.stringify(scenes.composeFrame(m1).elements.find((e) => e.id === id)) === JSON.stringify(scenes.composeFrame(m2).elements.find((e) => e.id === id));
  const base = at('INFO');
  for (const [view, ids] of [['main', ['in']], ['info', ['i1', 'i2']], ['history', ['sn']]]) {
    for (const id of ids) {
      for (const t of [1, 2, 3]) {
        const a = model(base, { view, tick: t, detail: mock.detailFor(143) });
        const b = model(base, { view, tick: t + 1, detail: mock.detailFor(143) });
        assert.ok(same(a, b, id), view + '/' + id + ' restarts at tick ' + t);
      }
    }
  }
  const el = scenes.composeFrame(model(base, { view: 'info' })).elements.find((e) => e.id === 'i2');
  assert.ok(el.scroll_rate > 0 && el.width === 62 && el.x === 8);
});
ok('back display stays clear of the status icons on the right', () => {
  const SAFE = 160 + 1; // (the parked glow sits at the corner)
  const SAFE_REAL = 142; // Wi-Fi / sound / USB / battery icons are drawn over x >= ~145
  const inside = (e, limit) => {
    const w = e.align === 'top_right' ? 0 : e.width ?? 0; // right-aligned text ends at its x
    return e.x + (e.type === 'rectangle' ? e.width : w) <= limit + (e.id === 'kb' || e.id === 'ke' ? 2 : 0);
  };
  for (let ms = 0; ms < 56000; ms += 500) {
    const m = demoModel(ms);
    if (m.view === 'history' || m.view === 'info') m.sel = 4;
    for (const e of scenes.composeFrame(m).elements.filter((x) => x.display === 'back')) {
      if (e.id !== 'kq' || e.x < 160) assert.ok(inside({ ...e }, SAFE_REAL), e.id + ' reaches ' + (e.x + (e.width ?? 0)));
      if (e.type === 'text' && e.scroll_rate) assert.ok(e.x + e.width <= SAFE_REAL, e.id + ' scroll zone');
    }
  }
  const head = scenes.composeFrame(demoModel(1000)).elements.find((e) => e.id === 'kn');
  assert.deepEqual([head.x, head.align], [140, 'top_right']); // "#142" ends before the Wi-Fi icon
  const bars = scenes.composeFrame(demoModel(1000)).elements.filter((e) => /^kc\d$/.test(e.id));
  assert.equal(bars[4].x + bars[4].width, 136); // the newest bar ends before the battery icon
});
ok('back display: dashboard, alert, setup and error messages', () => {
  const back = (fr) => fr.elements.filter((e) => e.display === 'back');
  const d = scenes.composeFrame(demoModel(1000)); // SUNNY: #142, last five 138..142
  const bd = back(d);
  assert.ok(bd.length > 10 && bd.every((e) => e.id.startsWith('k')));
  const t = (id) => bd.find((e) => e.id === id)?.text;
  assert.equal(t('kh'), 'DEMO-PIPELINE'); // no "DEMO DEMO"
  assert.equal(t('kv'), '95%');
  assert.equal(t('k1'), 'PASS 4');
  assert.equal(t('k2'), 'FAIL 1');
  assert.equal(t('k3'), 'RUN 0');
  assert.match(t('kw'), /^\w+\.\w+ \/ (MAIN|DEV) \/ \d+M AGO$/);
  assert.equal(bd.filter((e) => /^kc\d$/.test(e.id)).length, 5);
  assert.equal(bd.find((e) => e.id === 'kc2').fill, 'none'); // the failed build is hollow
  const q0 = bd.find((e) => e.id === 'kq'); // always present (z-order), parked off-screen without a selection
  assert.deepEqual([q0.x, q0.y], [160, 80]);
  assert.ok(bd.findIndex((e) => e.id === 'kq') < bd.findIndex((e) => e.id === 'kc0')); // created before the bars
  const sel = back(scenes.composeFrame(demoModel(1000, { view: 'info', sel: 1 })));
  assert.ok(sel.some((e) => e.id === 'kq')); // the build you are on glows on the back too
  const q = (tick) => back(scenes.composeFrame(demoModel(1000, { view: 'info', sel: 1, tick }))).find((e) => e.id === 'kq').fill_colors[0];
  assert.notEqual(q(0), q(2)); // it blinks...
  assert.match(q(0), /^#[0-9A-F]{6}FF$/); // ...in opaque greys (no alpha blending on the greyscale panel)
  assert.equal(back(scenes.composeFrame(demoModel(37500))).find((e) => e.id === 'k1').text, 'BUILD FAILED');
  assert.equal(back(scenes.composeFrame(model(null, { mode: 'setup' }))).find((e) => e.id === 'k1').text, 'NOT SET UP');
  const err = back(scenes.composeFrame(model(null, { error: { kind: 'ratelimit' }, provider: 'github' })));
  assert.equal(err.find((e) => e.id === 'k1').text, 'RATE LIMIT');
  assert.ok(err.find((e) => e.id === 'k2').text.includes('TOKEN'));
  assert.ok(err.find((e) => e.id === 'kh').text.startsWith('GITHUB'));
});
ok('back display: FIXED! and NEW BUILD notifications', () => {
  const back = (fr) => fr.elements.filter((e) => e.display === 'back');
  const t = (els, id) => els.find((e) => e.id === id)?.text;
  const fixed = at('FIXED', 3000); // #145 green again
  const f = scenes.composeFrame(model(fixed, { flashUntil: 5, tick: 1 }));
  assert.equal(f.scene, 'flash');
  assert.equal(t(back(f), 'k1'), 'FIXED!');
  assert.equal(t(back(f), 'k2'), 'BUILD #145 PASS');
  // finished unseen: notification and dashboard alternate every 4 s
  const un = (tick) => back(scenes.composeFrame(model(fixed, { unseen: 145, tick })));
  assert.equal(t(un(0), 'k1'), 'NEW BUILD');
  assert.match(t(un(0), 'k2'), /^#145 PASS \d+M AGO$/);
  assert.ok(un(16).some((e) => e.id === 'kv')); // dashboard phase (health value present)
  assert.ok(!un(0).some((e) => e.id === 'kv'));
  // nothing unseen / another build unseen / running build: plain dashboard
  assert.ok(back(scenes.composeFrame(model(fixed, { unseen: null, tick: 0 }))).some((e) => e.id === 'kv'));
  assert.ok(back(scenes.composeFrame(model(fixed, { unseen: 144, tick: 0 }))).some((e) => e.id === 'kv'));
  // all notification ids are ones the dashboard also uses or parks cleanly
  for (const e of un(0)) assert.ok(e.id.startsWith('k') && e.display === 'back');
  // inside the safe area (status icons on the right)
  for (const e of [...back(f), ...un(0)]) {
    if (e.type === 'text' && e.scroll_rate) assert.ok(e.x + e.width <= 142, e.id);
    if (e.align === 'top_right') assert.ok(e.x <= 140, e.id);
  }
});
ok('alert: no "by", DEMO FAIL in demo, culprit in live; LED red', () => {
  const demo = scenes.composeFrame(demoModel(37500));
  assert.equal(demo.scene, 'alert');
  assert.equal(demo.elements.find((e) => e.id === 'f2').text, 'DEMO FAIL');
  assert.equal(demo.elements.find((e) => e.id === 'f1').text, 'FAIL: TEST');
  assert.equal(demo.led, '#FF4D4DFF');
  const live = scenes.composeFrame(model({ ...at('FAIL', 5000), demo: false }));
  assert.equal(live.elements.find((e) => e.id === 'f2').text, 'ALEX.K');
});
ok('LED follows the situation during a build', () => {
  const run = at('BUILD', 3000);
  assert.equal(scenes.composeFrame(model(run)).led, '#2F6BFFFF'); // blue
  const unstable = { ...run, stages: run.stages.map((s, i) => (i === 0 ? { ...s, state: 'unstable' } : s)) };
  assert.equal(scenes.composeFrame(model(unstable)).led, '#FFB000FF'); // amber
  const bad = { ...run, stages: run.stages.map((s, i) => (i === 0 ? { ...s, state: 'failed' } : s)) };
  assert.equal(scenes.composeFrame(model(bad)).led, '#FF4D4DFF'); // red
  assert.equal(scenes.composeFrame(model(run, { flashUntil: 99 })).led, '#22C55EFF'); // green flash
});
ok('every scene stays inside 72x16', () => {
  for (let ms = 0; ms < 56000; ms += 250) {
    for (const flashUntil of [0, 99]) {
      const m = demoModel(ms, { flashUntil });
      if (m.view === 'history') m.detail = mock.detailFor(mock.snapshotAt(ms).history.slice(-5)[m.sel].number);
      for (const e of scenes.composeFrame(m).elements) {
        if (e.type !== 'rectangle') continue;
        const [w, h] = e.display === 'back' ? [160, 80] : [72, 16];
        if (e.x === w && e.y === h) continue; // deliberately parked off-screen (keeps its z-order slot)
        assert.ok(e.x >= 0 && e.y >= 0 && e.x + e.width <= w && e.y + e.height <= h, e.id);
      }
    }
  }
});

// ---- Jenkins client against a fake server ----
const calls = [];
let phase = 'idle';
globalThis.fetch = async (url, opts) => {
  assert.doesNotMatch(url, /[\[\]{}]/, 'raw [ ] { } in URL: ' + url); // strict URL parsers reject them
  calls.push({ url, auth: opts.headers.Authorization });
  const u = new URL(url);
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  if (u.pathname === '/job/team/job/app%20x/api/json') {
    assert.ok(u.search.includes('builds'));
    return json({ displayName: 'app x', healthReport: [{ score: 18 }], lastBuild: { number: 7 },
      builds: [{ number: 7, result: null, building: phase === 'building' }, { number: 6, result: 'SUCCESS', building: false }] });
  }
  if (u.pathname.endsWith('/6/api/json')) return json({ number: 6, building: false, result: 'FAILURE', culprits: [] });
  if (u.pathname.endsWith('/6/wfapi/describe')) return json({ stages: [{ name: 'Build', status: 'SUCCESS' }, { name: 'Test', status: 'FAILED' }] });
  if (u.pathname.endsWith('/lastBuild/api/json')) {
    return phase === 'building'
      ? json({ number: 7, building: true, result: null, estimatedDuration: 100000, culprits: [] })
      : json({ number: 7, building: false, result: 'FAILURE', timestamp: 1_700_000_000_000, duration: 83000, culprits: [{ fullName: '\u0406\u0432\u0430\u043d \u041f.' }] });
  }
  if (u.pathname.endsWith('/lastBuild/wfapi/describe')) {
    return phase === 'building'
      ? json({ durationMillis: 40000, stages: [{ name: 'Build', status: 'SUCCESS' }, { name: 'Test', status: 'IN_PROGRESS' }] })
      : json({ stages: [{ name: 'Build', status: 'SUCCESS' }, { name: 'Test', status: 'FAILED' }] });
  }
  if (u.pathname.endsWith('/lastCompletedBuild/wfapi/describe')) return json({ stages: [{ name: 'Build' }, { name: 'Test' }, { name: 'Deploy' }] });
  return json({}, 404);
};
const client = createJenkinsClient({ url: 'http://ci.local:8080/', job: 'team/app x', user: 'bob', token: 't0ken' });
phase = 'building';
let s = await client.fetchSnapshot();
assert.equal(s.health, 18);
assert.equal(s.activeName, 'Test');
assert.deepEqual(s.stages.map((x) => x.state), ['done', 'active', 'pending']); // padded from last good run
assert.equal(s.build.percent, 40);
assert.equal(s.build.etaMs, 60000);
assert.deepEqual(s.history.map((h) => h.number), [6, 7]); // oldest first
assert.equal(s.history[1].building, true);
assert.equal(calls[0].auth, 'Basic ' + Buffer.from('bob:t0ken').toString('base64'));
phase = 'failed';
s = await client.fetchSnapshot();
assert.equal(s.failedStage, 'Test');
assert.equal(s.build.durationMs, 83000);
assert.equal(s.build.finishedAt, 1_700_000_083_000);
assert.equal(s.build.culprit, '\u0406\u0432\u0430\u043d \u041f.');
assert.deepEqual(s.stages.map((x) => x.state), ['done', 'failed']); // last build's bar for the deploy view
const before = calls.length;
await client.fetchSnapshot(); // finished-build stages are cached per build number
assert.equal(calls.length - before, 2);
const det = await client.fetchDetail(6);
assert.equal(det.number, 6);
assert.equal(det.failedStage, 'Test');
const n0 = calls.length;
await client.fetchDetail(6); // cached
assert.equal(calls.length, n0);
n += 5;

// malformed address / runtime "Invalid URL" -> BAD URL instead of a misleading NO NET
await assert.rejects(createJenkinsClient({ url: 'jenkins.lan', job: 'x', user: '', token: '' }).fetchSnapshot(), (e) => e.kind === 'badurl');
globalThis.fetch = async () => { throw new Error('Invalid URL'); };
await assert.rejects(createJenkinsClient({ url: 'http://ci', job: 'x', user: '', token: '' }).fetchSnapshot(), (e) => e.kind === 'badurl');
n += 2;

for (const [status, kind] of [[401, 'auth'], [404, 'notfound'], [502, 'http']]) {
  globalThis.fetch = async () => ({ ok: false, status, json: async () => ({}) });
  await assert.rejects(client.fetchSnapshot(), (e) => e.kind === kind);
  n++;
}
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => { throw new Error('x'); } });
await assert.rejects(client.fetchSnapshot(), (e) => e.kind === 'parse');

// ---- GitHub Actions client against a fake API ----
const iso = (ago) => new Date(Date.now() - ago).toISOString();
const run = (n, status, conclusion, durMs = 60000) => ({
  id: 1000 + n, run_number: n, head_branch: 'main', status, conclusion, actor: { login: 'dev' + n }, triggering_actor: { login: 'trigger' + n },
  run_started_at: iso(status === 'completed' ? 3600000 + durMs : 30000), updated_at: iso(status === 'completed' ? 3600000 : 0), created_at: iso(40000),
});
let ghRuns = [run(9, 'in_progress', null), run(8, 'completed', 'success'), run(7, 'completed', 'failure'), run(6, 'completed', 'success'), run(5, 'completed', 'cancelled')];
let ghHeaders = { 'x-ratelimit-remaining': '55', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3300) };
let ghAuth;
const ghJobs = {
  1009: [{ name: 'build', status: 'completed', conclusion: 'success' }, { name: 'test', status: 'in_progress', conclusion: null }, { name: 'deploy', status: 'queued', conclusion: null }],
  1007: [{ name: 'build', status: 'completed', conclusion: 'success' }, { name: 'test', status: 'completed', conclusion: 'failure' }, { name: 'deploy', status: 'completed', conclusion: 'skipped' }],
};
const ghCalls = [];
globalThis.fetch = async (url, opts) => {
  ghCalls.push(url);
  ghAuth = opts.headers.Authorization;
  const u = new URL(url);
  const res = (body, status = 200) => ({ ok: status < 400, status, headers: { get: (k) => ghHeaders[k] ?? null }, json: async () => body });
  if (u.pathname === '/repos/o/r/actions/workflows/ci.yml/runs') return res({ workflow_runs: ghRuns });
  const m = u.pathname.match(/\/runs\/(\d+)\/jobs$/);
  if (m) return res({ jobs: ghJobs[m[1]] ?? [] });
  return res({}, 404);
};
const ghc = gh.createGithubClient({ repo: 'o/r', workflow: 'ci.yml', branch: 'main', token: 'ghp_x' });
let g = await ghc.fetchSnapshot();
assert.equal(ghAuth, 'Bearer ghp_x');
assert.ok(ghCalls[0].includes('branch=main'));
assert.ok(ghCalls[0].includes('per_page=5') && ghCalls[0].includes('exclude_pull_requests=true')); // small body: the JS heap is 256-384 KiB
assert.ok(ghCalls[1].includes('/jobs?per_page=20'));
assert.equal(g.job, 'r');
assert.equal(g.build.number, 9);
assert.equal(g.build.building, true);
assert.equal(g.activeName, 'test');
assert.deepEqual(g.stages.map((x) => x.state), ['done', 'active', 'pending']);
assert.equal(g.health, 67); // 2 of the 3 finished (non-cancelled) runs succeeded
assert.deepEqual(g.history.map((h) => h.number), [5, 6, 7, 8, 9]);
assert.equal(g.history[0].result, 'ABORTED');
assert.ok(g.build.elapsedMs > 20000 && g.build.elapsedMs < 60000);
assert.ok(g.build.etaMs !== null && g.build.percent !== null); // estimated from the successful runs
assert.equal(g.build.culprit, 'trigger9');
assert.equal(g.build.branch, 'main');
assert.equal(g.build.finishedAt, null); // still running
const d7 = await ghc.fetchDetail(7);
assert.equal(d7.failedStage, 'test');
assert.deepEqual(d7.stages.map((x) => x.state), ['done', 'failed', 'pending']); // skipped job = not executed
const calls0 = ghCalls.length;
await ghc.fetchDetail(7); // finished run: cached
assert.equal(ghCalls.length, calls0);
ghRuns = [run(10, 'completed', 'failure'), ...ghRuns.slice(1)];
ghJobs[1010] = ghJobs[1007];
g = await ghc.fetchSnapshot();
assert.equal(g.build.result, 'FAILURE');
assert.ok(Math.abs(g.build.durationMs - 60000) < 1500);
assert.ok(g.build.finishedAt > Date.now() - 3700000);
assert.equal(g.failedStage, 'test');
// rate limit: spread the remaining quota over the time until reset
assert.ok(ghc.minDelayMs() > 55000 && ghc.minDelayMs() < 80000, String(ghc.minDelayMs()));
ghHeaders = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 120) };
globalThis.fetch = async () => ({ ok: false, status: 403, headers: { get: (k) => ghHeaders[k] ?? null }, json: async () => ({}) });
await assert.rejects(ghc.fetchSnapshot(), (e) => e.kind === 'ratelimit');
assert.ok(ghc.minDelayMs() > 100000); // wait for the reset
globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: (k) => (k === 'content-length' ? '300000' : null) }, json: async () => { throw new Error('must not be parsed'); } });
await assert.rejects(ghc.fetchSnapshot(), (e) => e.kind === 'toobig'); // refuse instead of overflowing the heap
// a big repository: the 5-run list is refused by size, the client retries with fewer runs and keeps that size
{
  const sizes = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const n = u.searchParams.get('per_page');
    if (u.pathname.endsWith('/runs')) sizes.push(n);
    const big = n === '5';
    return { ok: true, status: 200, headers: { get: (k) => (k === 'content-length' && big ? '200000' : null) },
      json: async () => { if (big) throw new Error('must not be parsed'); return u.pathname.endsWith('/runs') ? { workflow_runs: ghRuns } : { jobs: [] }; } };
  };
  const bigc = gh.createGithubClient({ repo: 'o/r', workflow: 'ci.yml', branch: 'main', token: '' });
  const bs = await bigc.fetchSnapshot();
  assert.ok(bs.build);
  assert.deepEqual(sizes, ['5', '3']);
  await bigc.fetchSnapshot();
  assert.deepEqual(sizes, ['5', '3', '3']); // remembered
  n += 2;
}
globalThis.fetch = async () => ({ ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) });
await assert.rejects(ghc.fetchSnapshot(), (e) => e.kind === 'notfound');
globalThis.fetch = async () => ({ ok: false, status: 401, headers: { get: () => null }, json: async () => ({}) });
await assert.rejects(ghc.fetchSnapshot(), (e) => e.kind === 'auth');
globalThis.fetch = async () => { throw new Error('offline'); };
await assert.rejects(ghc.fetchSnapshot(), (e) => e.kind === 'network');
n += 6;

// ---- GitHub auto mode: no workflow, no branch -> default branch, push events, one pinned workflow ----
{
  const mk = (id, n, wf, wfName, concl = 'success') => ({
    id, run_number: n, workflow_id: wf, name: wfName, head_branch: 'dev', status: 'completed', conclusion: concl,
    actor: { login: 'dev' }, run_started_at: iso(7200000), updated_at: iso(7140000), created_at: iso(7200000),
  });
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    const u = new URL(url);
    const res = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
    if (u.pathname === '/repos/o/r') return res({ default_branch: 'dev' });
    if (u.pathname === '/repos/o/r/actions/runs') return res({ workflow_runs: [mk(5, 50, 7, 'Build'), mk(4, 12, 8, 'Lint'), mk(3, 49, 7, 'Build')] });
    if (u.pathname === '/repos/o/r/actions/workflows/7/runs') return res({ workflow_runs: [mk(5, 50, 7, 'Build'), mk(3, 49, 7, 'Build'), mk(1, 48, 7, 'Build', 'failure')] });
    if (u.pathname.endsWith('/jobs')) return res({ jobs: [{ name: 'test', status: 'completed', conclusion: 'success' }] });
    return res({}, 404);
  };
  const auto = gh.createGithubClient({ repo: 'o/r', workflow: '', branch: '', token: '' });
  const a1 = await auto.fetchSnapshot();
  assert.ok(urls[0].endsWith('/repos/o/r')); // default branch first
  assert.ok(urls[1].includes('branch=dev') && urls[1].includes('event=push'));
  assert.ok(urls[2].includes('/workflows/7/runs') && urls[2].includes('branch=dev')); // mixed series -> pinned to one workflow
  assert.deepEqual(a1.history.map((h) => h.number), [48, 49, 50]);
  assert.equal(a1.job, 'r Build');
  const before = urls.length;
  await auto.fetchSnapshot(); // steady state: pinned runs list + (cached) jobs, no repo / unfiltered request
  assert.ok(urls.slice(before).every((x) => !x.endsWith('/repos/o/r') && !x.endsWith('/actions/runs?per_page=5&exclude_pull_requests=true&branch=dev&event=push')));
  // a workflow that only runs on pull requests: the filters return nothing -> one relaxed retry
  const relaxedUrls = [];
  globalThis.fetch = async (url) => {
    relaxedUrls.push(url);
    const u = new URL(url);
    const res = (body) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body });
    if (u.pathname === '/repos/o/r') return res({ default_branch: 'dev' });
    if (u.pathname.endsWith('/jobs')) return res({ jobs: [] });
    return res({ workflow_runs: u.search.includes('branch=') ? [] : [mk(2, 7, 9, 'PR check')] });
  };
  const rel = await gh.createGithubClient({ repo: 'o/r', workflow: 'pr.yml', branch: '', token: '' }).fetchSnapshot();
  assert.equal(rel.history.length, 1);
  assert.ok(relaxedUrls.some((x) => !x.includes('branch=') && x.includes('/runs'))); // the second, unfiltered request happened
  n += 7;
}

// ---- GitHub quota: scrolling through old runs must not eat the polling budget ----
{
  const hdr = { 'x-ratelimit-remaining': '9', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 1800) };
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(url);
    const u = new URL(url);
    const res = (body) => ({ ok: true, status: 200, headers: { get: (k) => hdr[k] ?? null }, json: async () => body });
    return u.pathname.endsWith('/jobs')
      ? res({ jobs: [{ name: 'x', status: 'completed', conclusion: 'success' }] })
      : res({ workflow_runs: [run(3, 'completed', 'success'), run(2, 'completed', 'failure')] });
  };
  const q = gh.createGithubClient({ repo: 'o/r', workflow: 'ci.yml', branch: 'main', token: '' });
  await q.fetchSnapshot();
  const reqs = seen.length;
  const d = await q.fetchDetail(2); // old run, only 9 requests left
  assert.equal(d.partial, true);
  assert.deepEqual(d.stages, []);
  assert.equal(d.result, 'FAILURE');
  assert.equal(seen.length, reqs); // no request was spent
  n += 4;
}

// ---- renderer: parked elements ----
{
  const posts = [];
  globalThis.fetch = async (url, opts = {}) => {
    if ((opts.method ?? 'GET') === 'POST') posts.push(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const { createRenderer } = await load('renderer.ts');
  const r = createRenderer('app', false);
  const el = (id, extra = {}) => ({ id, type: 'rectangle', x: 0, y: 0, align: 'top_left', width: 1, height: 1, fill: 'solid', fill_colors: ['#22C55EFF'], border_width: 0, ...extra });
  const flush = () => new Promise((res) => setImmediate(res));
  r.submit({ scene: 'main', led: '#000000FF', elements: [el('w0'), el('w1'), el('kz', { display: 'back' })] });
  await flush(); await flush();
  r.submit({ scene: 'main', led: '#000000FF', elements: [el('w0')] }); // w1 and kz vanish
  await flush(); await flush();
  const parked = posts[posts.length - 1].elements;
  const w1 = parked.find((e) => e.id === 'w1');
  const kz = parked.find((e) => e.id === 'kz');
  assert.deepEqual([w1.x, w1.y, w1.border_width, w1.display], [72, 16, 0, undefined]); // off the 72x16 front display
  assert.deepEqual([kz.x, kz.y, kz.border_width, kz.display], [160, 80, 0, 'back']);  // off the 160x80 back display
  // a vanished text is parked as a text (never turned into a rectangle: the firmware answers 400)
  const tx = (id, extra = {}) => ({ id, type: 'text', display: 'back', x: 4, y: 4, align: 'top_left', text: 'HEALTH', font: 'small', color: '#8C8C8CFF', ...extra });
  r.submit({ scene: 'main', led: '#000000FF', elements: [tx('kt'), el('kr', { display: 'back' })] });
  await flush(); await flush();
  r.submit({ scene: 'main', led: '#000000FF', elements: [] });
  await flush(); await flush();
  const p2 = posts[posts.length - 1].elements;
  assert.equal(p2.find((e) => e.id === 'kt').type, 'text');
  assert.equal(p2.find((e) => e.id === 'kr').type, 'rectangle');
  assert.ok(p2.find((e) => e.id === 'kt').x >= 160 && p2.find((e) => e.id === 'kt').y >= 80);
  n += 3;
  r.dispose();
  n += 2;
}

// ---- NEW BUILD notice alternating with the dashboard never changes an element's type under one id ----
{
  const posts = [];
  globalThis.fetch = async (url, opts = {}) => {
    if ((opts.method ?? 'GET') === 'POST') posts.push(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const { createRenderer } = await load('renderer.ts');
  const r = createRenderer('app', false);
  const flush = () => new Promise((res) => setImmediate(res));
  const snap = at('FIXED', 3000);
  for (let tick = 0; tick < 80; tick += 4) {
    r.submit(scenes.composeFrame(model(snap, { unseen: 145, tick })));
    await flush(); await flush();
  }
  r.dispose();
  const types = {};
  let clashes = 0;
  for (const p of posts) for (const e of p.elements ?? []) {
    if (types[e.id] && types[e.id] !== e.type) clashes++;
    types[e.id] = e.type;
  }
  assert.equal(clashes, 0);
  assert.ok(posts.length > 4);
  n += 2;
}

// ---- demo scenarios can be skipped ----
{
  const dm = mock.createMock();
  const first = await dm.fetchSnapshot();
  assert.equal(first.build.number, 142);
  dm.jump(1);
  assert.equal((await dm.fetchSnapshot()).build.building, true); // BUILD
  dm.jump(-1); dm.jump(-1); // wraps to the last scenario
  await new Promise((r) => setTimeout(r, 650)); // its event starts after 0.5 s so it re-fires on every loop
  assert.equal((await dm.fetchSnapshot()).demoEvent, 'pass');
  // nothing advances on its own: the scenario just loops
  assert.equal((await dm.fetchSnapshot()).build.number, 146);
  n++;
}

console.log(`max rectangles per sprite frame: ${maxRects}`);
console.log(`selftest OK (${n + 1} checks)`);
