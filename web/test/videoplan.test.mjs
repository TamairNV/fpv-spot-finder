import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FPS, MAX_S, MAX_RATE, SITE, videoTiming, frameAt, mainMove, captionLines, wrapLines, videoFileName, bitrateFor,
  h264Config, recorderMime, speedNote,
} from '../src/videoplan.js';

const card = (name, trick, diff, startT = 0, endT = startT) => ({ name, trick, diff, startT, endT });

test('timing: a short line plays at real speed, every frame 1/30 s on', () => {
  const p = videoTiming(12.8);
  assert.equal(p.rate, 1);
  assert.equal(p.frames, 384);
  assert.equal(p.from, 0);
  assert.equal(p.cut, false);
  assert.equal(frameAt(p, 0), 0);
  for (let i = 1; i < p.frames; i++) assert.ok(Math.abs(frameAt(p, i) - frameAt(p, i - 1) - 1 / FPS) < 1e-9);
  assert.ok(frameAt(p, p.frames - 1) <= 12.8);
});

test('timing: a longer line is sped up evenly to fit, whole', () => {
  const p = videoTiming(26);
  assert.ok(Math.abs(p.rate - 1.3) < 1e-9);
  assert.equal(p.frames, MAX_S * FPS);
  assert.equal(p.cut, false);
  const last = frameAt(p, p.frames - 1);
  assert.ok(last <= 26 && last > 26 - 2 * p.rate / FPS, `ends at ${last}`);
});

test('timing: a very long line keeps the part round its main move, never outside the flight', () => {
  for (const [focus, from] of [[0, 0], [70, null], [138, 138 - MAX_S * MAX_RATE]]) {
    const p = videoTiming(138, focus);
    assert.equal(p.rate, MAX_RATE);
    assert.equal(p.frames, MAX_S * FPS);
    assert.equal(p.cut, true);
    if (from != null) assert.ok(Math.abs(p.from - from) < 1e-9, `${p.from}`);
    assert.ok(p.from >= 0 && frameAt(p, p.frames - 1) <= 138);
    assert.ok(frameAt(p, 0) <= focus && focus <= frameAt(p, p.frames - 1) + 0.1, `focus ${focus} from ${p.from}`);
  }
});

test('timing: nothing to fly, or a broken time, still gives one frame', () => {
  for (const t of [0, NaN, undefined, -3]) {
    const p = videoTiming(t);
    assert.equal(p.frames, 1);
    assert.equal(frameAt(p, 0), 0);
  }
});

test('speed note: says what was done to the line, or nothing', () => {
  assert.equal(speedNote(videoTiming(12)), '');
  assert.equal(speedNote(videoTiming(26)), 'Sped up 1.3× to fit 20 s.');
  assert.equal(speedNote(videoTiming(100, 50)), 'This line takes 100 s: this is the part round the main move, sped up 1.5×.');
});

test('main move: the hardest, then the showiest; waypoints never', () => {
  const cards = [card('Gap', 'gap', 1), card('Orbit', 'orbit', 2), card('Power loop', 'power_loop', 2), card('Waypoint', 'point', null)];
  assert.equal(mainMove(cards).name, 'Power loop');
  assert.equal(mainMove([card('Proximity skim', 'skim', null), card('Gap', 'gap', null)]).name, 'Gap');
  assert.equal(mainMove([card('Waypoint', 'point', null)]), null);
  assert.equal(mainMove([]), null);
  assert.equal(mainMove(undefined), null);
});

test('caption: spot, style and trick, address', () => {
  assert.deepEqual(captionLines({ title: 'Jesmond Dene', style: 'technical', move: card('Split-S', 'split_s', 3) }),
    { title: 'Jesmond Dene', sub: 'Technical · Split-S', site: SITE });
  assert.equal(captionLines({ title: 'X', style: 'custom', move: null }).sub, 'Custom line');
  assert.equal(captionLines({ title: 'X', move: card('Gap', 'gap', 1) }).sub, 'Gap');
  assert.deepEqual(captionLines({ title: '  ' }), { title: 'FPV spot', sub: 'FPV line', site: SITE });
  assert.equal(SITE, 'spotter.tamairnv.co.uk');
});

test('caption wrap: whole words, two lines at most, then an ellipsis', () => {
  const measure = (s) => s.length * 10;
  assert.deepEqual(wrapLines('Jesmond Dene', 200, measure), ['Jesmond Dene']);
  assert.deepEqual(wrapLines('Woodland edge near Throckley', 150, measure), ['Woodland edge', 'near Throckley']);
  const long = wrapLines('Woodland edge near Throckley and the old waggonway', 150, measure);
  assert.equal(long.length, 2);
  assert.match(long[1], /…$/);
  for (const l of [...long, ...wrapLines('Llanfairpwllgwyngyllgogerychwyrndrobwll', 150, measure)]) assert.ok(measure(l) <= 150, l);
  assert.deepEqual(wrapLines('', 150, measure), ['']);
});

test('file name: safe, short, says which line', () => {
  assert.equal(videoFileName('Jesmond Dene', 'technical', 'video/mp4'), 'jesmond-dene-technical.mp4');
  assert.equal(videoFileName('Café & “Old” Mill / Ouseburn', 'flowy', 'video/webm;codecs=vp9'), 'cafe-old-mill-ouseburn-flowy.webm');
  assert.equal(videoFileName('', undefined, 'video/mp4;codecs=avc1'), 'fpv-spot-line.mp4');
  assert.ok(videoFileName('x y '.repeat(60), 'custom', 'video/mp4').length <= 64);
  assert.doesNotMatch(videoFileName('a'.repeat(39) + ' b', 'flowy', 'video/mp4'), /--/);
});

test('bitrate: enough for foliage, small enough to send, scales with size', () => {
  const full = bitrateFor(1080, 1920);
  assert.ok(full >= 8e6 && full <= 12e6, `${full}`);
  assert.ok(full * MAX_S / 8 < 30e6);
  assert.ok(bitrateFor(720, 1280) < full);
});

test('H.264: the first size and profile the device takes, full size before small', async () => {
  const asked = [];
  const enc = (ok) => ({ isConfigSupported: async (c) => { asked.push(`${c.codec} ${c.width}`); return { supported: ok(c) }; } });
  const a = await h264Config(enc(() => true));
  assert.deepEqual([a.width, a.height, a.framerate, a.avc.format], [1080, 1920, 30, 'avc']);
  assert.match(a.codec, /^avc1\.64/);
  assert.equal((await h264Config(enc((c) => /^avc1\.42/.test(c.codec)))).width, 1080);
  asked.length = 0;
  assert.equal((await h264Config(enc((c) => c.width === 720))).height, 1280);
  assert.equal(asked.findIndex((s) => / 720$/.test(s)), asked.filter((s) => / 1080$/.test(s)).length);
  assert.equal(await h264Config(enc(() => false)), null);
  assert.equal(await h264Config({ isConfigSupported: async () => { throw new TypeError('no'); } }), null);
  assert.equal(await h264Config(undefined), null);
});

test('recorder: H.264 MP4 if it can, then WebM, then whatever MP4 it has; none -> null', () => {
  const rec = (re) => ({ isTypeSupported: (m) => re.test(m) });
  assert.match(recorderMime(rec(/./)), /^video\/mp4;codecs=avc1/);
  assert.match(recorderMime(rec(/webm|^video\/mp4$/)), /^video\/webm;codecs=vp9/);
  assert.equal(recorderMime(rec(/^video\/mp4$/)), 'video/mp4');
  assert.equal(recorderMime(rec(/nothing/)), null);
  assert.equal(recorderMime(undefined), null);
});
