// "Save video" for a Watch line: films one pass with the Chase camera, frame by frame off the flight's own
// clock (a slow phone takes longer, the video is just as smooth), then hands over a file to share or keep.
// Loaded when the button is pressed. H.264 MP4 through WebCodecs where the device has it (mp4-muxer, MIT,
// loaded only then); otherwise MediaRecorder. The video holds the picture and the caption: no sound, no place
// but the spot's public name. saveVideo() films anything with the few methods it asks of `view`: also a flight
// in the simulator (sim/replayvideo.js).
import { el } from './util.js';
import { svgMarkup } from './icons.js';
import {
  FPS, SIZES, videoSupport, videoTiming, frameAt, speedNote, mainMove, captionLines, wrapLines, videoFileName, bitrateFor,
} from './videoplan.js';

export const CREDIT = 'Imagery \u00a9 Esri, Maxar, Earthstar Geographics';
const FRAME_MS = 1000 / FPS;
const FRAME_US = 1e6 / FPS;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SILENT_MS = 6000;      // an encoder that gives nothing back for this long never will
let mute = false;            // this browser's did that: not asked again

// ---------- writers: add(canvas, i) one frame, finish() -> Blob, close() always

async function mp4Writer(config, signal) {
  const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
  const { width, height } = config;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({ target, video: { codec: 'avc', width, height, frameRate: FPS }, fastStart: 'in-memory' });
  let failed = null, heard = 0;
  const enc = new VideoEncoder({
    output: (chunk, meta) => { heard = performance.now(); try { muxer.addVideoChunk(chunk, meta); } catch (e) { failed ||= e; } },
    error: (e) => { failed ||= e; },
  });
  enc.configure(config);
  const close = () => { if (enc.state !== 'closed') enc.close(); };
  signal.addEventListener('abort', close, { once: true });   // also ends a flush that's waiting
  // Some browsers say yes to everything and then never hand over a frame (seen in a WebKit test build): without a limit
  // that is a bar that stands still for ever. Time behind another app doesn't count.
  const until = async (ready) => {
    let last = heard = performance.now();
    while (!ready() && !failed && !signal.aborted) {
      await wait(4);
      const now = performance.now(), slept = now - last > 1000; last = now;          // the browser stops our clock too while you're elsewhere
      if (document.hidden || slept) heard = now;
      else if (now - heard > SILENT_MS) { mute = true; throw new Error('the encoder gives nothing back'); }
    }
  };
  return {
    async add(canvas, i) {
      if (failed) throw failed;
      const frame = new VideoFrame(canvas, { timestamp: Math.round(i * FRAME_US), duration: Math.round(FRAME_US), alpha: 'discard' });
      try {
        enc.encode(frame, { keyFrame: i % (FPS * 2) === 0 });
      } finally {
        frame.close();
      }
      // a few frames ahead at most: each one waiting is 8 MB
      await until(() => enc.encodeQueueSize <= 3);
    },
    async finish() {
      let flushed = false;
      enc.flush().then(() => { flushed = true; }, (e) => { failed ||= e; });
      await until(() => flushed);
      if (failed) throw failed;
      muxer.finalize();
      return new Blob([target.buffer], { type: 'video/mp4' });
    },
    close,
  };
}

// MediaRecorder stamps frames by the wall clock, so it only runs for 1/30 s per frame and is paused while the
// next one is drawn. `on` keeps the sum right: a wait that ran long is taken off the next one. Reading one
// pixel back makes the graphics chip finish, so its work is done in the pause and the frame is there in time.
// Behind another app the timers stop or slow to one a second: the recorder is paused at once then, or that
// frame would last as long as the page was away.
const settle = (ctx) => ctx.getImageData(0, 0, 1, 1);

async function recorderWriter(mime, width, height, signal) {
  const shown = el('canvas', { width, height });
  const ctx = shown.getContext('2d', { alpha: false });
  const stream = shown.captureStream();
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrateFor(width, height) });
  const parts = [];
  let failed = null, on = 0, since = 0;      // ms recorded so far; when it last started running
  const stopped = new Promise((r) => { rec.onstop = r; });
  rec.ondataavailable = (e) => { if (e.data?.size) parts.push(e.data); };
  rec.onerror = (e) => { failed ||= e.error || new Error('recorder error'); };
  const run = () => {
    since = performance.now();
    if (rec.state === 'inactive') rec.start();
    else rec.resume();
  };
  const halt = () => {
    if (rec.state !== 'recording') return;
    rec.pause();
    on += performance.now() - since;
  };
  const onHide = () => { if (document.hidden) halt(); };
  document.addEventListener('visibilitychange', onHide);
  return {
    async add(canvas, i) {
      if (failed) throw failed;
      settle(canvas.getContext('2d'));
      ctx.drawImage(canvas, 0, 0);
      settle(ctx);
      const due = (i + 1) * FRAME_MS;
      run();
      for (;;) {
        await wait(Math.max(4, due - on - (performance.now() - since)));
        if (failed || rec.state === 'inactive') throw failed || new Error('recorder stopped');
        if (rec.state === 'recording') break;
        await onScreen();      // paused because the page went away: the rest of this frame once it's back
        signal.throwIfAborted();
        if (on >= due) break;
        ctx.drawImage(canvas, 0, 0);      // drawn again, or the stream may not send this frame after the pause
        settle(ctx);
        run();
      }
      halt();
    },
    async finish() {
      rec.stop();
      await Promise.race([stopped, wait(10000)]);
      if (failed || signal.aborted || !parts.length) throw failed || new Error('empty recording');
      return new Blob(parts, { type: mime.split(';')[0] });
    },
    close() {
      document.removeEventListener('visibilitychange', onHide);
      if (rec.state !== 'inactive') rec.stop();
      stream.getTracks().forEach((t) => t.stop());
      shown.width = shown.height = 0;
    },
  };
}

// ---------- the text, drawn once on its own layer

async function captionLayer(text, W, H) {
  const family = '"Bricolage Grotesque", ui-rounded, system-ui, sans-serif';
  const tall = H > W, k = (Math.min(W, H) / 1080) * (tall ? 1 : 0.72), deep = Math.round((tall ? 560 : 380) * k);
  try { await document.fonts?.load(`800 60px ${family}`); } catch { /* system font then */ }
  const c = el('canvas', { width: W, height: H });
  const ctx = c.getContext('2d');
  const font = (weight, px) => { ctx.font = `${weight} ${Math.round(px * k * (text.strip ? 0.62 : 1))}px ${family}`; };
  const shade = ctx.createLinearGradient(0, 0, 0, deep);
  shade.addColorStop(0, 'rgba(20, 17, 15, .62)');
  shade.addColorStop(1, 'rgba(20, 17, 15, 0)');
  ctx.fillStyle = shade;
  if (!text.strip) ctx.fillRect(0, 0, W, deep);
  // below the strip where Instagram and TikTok put their own buttons
  const strip = text.strip ? text.strip * W : 0;          // black beside the picture: the words go there, small
  const x = strip ? 20 * k : 64 * k, room = (strip || W) - 2 * x, size = strip ? 0.62 : 1;
  let y = (tall ? 190 : 112) * k;
  ctx.textBaseline = 'alphabetic';
  const line = (str, colour, step) => { ctx.fillStyle = colour; ctx.fillText(str, x, y); y += step * k * size; };
  font(800, 60);
  for (const l of wrapLines(text.title, room, (s) => ctx.measureText(s).width, strip ? 5 : 2)) line(l, '#fbf3e4', 66);
  y -= 8 * k;
  font(700, 38);
  for (const l of wrapLines(text.sub, room, (s) => ctx.measureText(s).width, strip ? 4 : 1)) line(l, '#c6f432', 50);
  font(600, strip ? 26 : 32);
  line(text.site, 'rgba(251, 243, 228, .86)', 0);
  if (text.credit) {          // whoever took the satellite picture has to be named
    font(500, 21);
    ctx.textAlign = 'right';
    ctx.shadowColor = 'rgba(0, 0, 0, .8)'; ctx.shadowBlur = 4 * k;
    ctx.fillStyle = 'rgba(251, 243, 228, .8)';
    ctx.fillText(text.credit, W - 24 * k, H - 24 * k);
  }
  return c;
}

// ---------- filming

const onScreen = () => (document.hidden
  ? new Promise((r) => { document.addEventListener('visibilitychange', r, { once: true }); })
  : null);

async function film(view, { plan, text, canvas, open, width, height, signal, onFrame }) {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.imageSmoothingQuality = 'high';
  const layer = await captionLayer(text, width, height);
  let writer = null, end = null;
  try {
    writer = await open();
    signal.throwIfAborted();
    end = view.beginVideo(width, height);
    signal.addEventListener('abort', end, { once: true });      // Cancel gives the view back at once
    for (let i = 0; i < plan.frames; i++) {
      await onScreen();   // phones stop drawing, and some drop the encoder, behind another app
      signal.throwIfAborted();
      const pic = view.videoFrame(frameAt(plan, i), plan.rate / FPS, i === 0);
      ctx.drawImage(pic.then ? await pic : pic, 0, 0, width, height);          // nothing may come between: the picture is gone once the page is painted
      signal.throwIfAborted();
      ctx.drawImage(layer, 0, 0);
      await writer.add(canvas, i);
      onFrame(i + 1);
      await wait(0);      // let the page paint the progress and take the tap on Cancel
    }
    end();                // the 3D view is free again while the file is finished
    const blob = await writer.finish();
    signal.throwIfAborted();
    return blob;
  } finally {
    end?.();
    writer?.close();
    layer.width = layer.height = 0;
  }
}

// ---------- the panel

// view: the Preview3D whose line to film. Returns { close } at once; close() also cancels.
export function saveLineVideo(view, { onClose }) {
  const move = mainMove(view.lineCards);
  const style = view.availableLines?.[view.activeLineIdx]?.style;
  const plan = videoTiming(view.flightPath.totalTime, move ? ((move.startT ?? 0) + (move.endT ?? 0)) / 2 : 0);
  const text = { ...captionLines({ title: view.spot.title, style, move }), credit: view.satMode ? CREDIT : '' };
  return saveVideo(view, { plan, text, file: (mime) => videoFileName(text.title, style, mime), note: speedNote(plan), onClose });
}

/**
 * plan: from videoTiming(), or the same shape. text: title, sub, site, credit. file(mime): what to call it. wide: 16:9.
 * view: wrap, disposed, satReady(ms), beginVideo(w, h) -> the function that ends it, videoFrame(t, dt, first) -> canvas,
 * or a promise of one.
 */
export function saveVideo(view, { plan, text, file: nameFor, note = '', wide = false, onClose }) {
  const abort = new AbortController();
  const { signal } = abort;

  const pic = `p3d-vid-pic${wide ? ' wide' : ''}`, turn = ([a, b]) => (wide ? [b, a] : [a, b]);
  const canvas = el('canvas', { class: pic, width: turn(SIZES[0])[0], height: turn(SIZES[0])[1], 'aria-hidden': 'true' });
  const head = el('b', { id: 'p3d-vid-head' }, 'Making your video');
  const bar = el('progress', { max: 1, value: 0, 'aria-label': 'Progress' });
  const say = el('p', { role: 'status' }, 'Getting ready…');
  const left = el('span', { class: 'p3d-vid-left' });
  const foot = el('div', { class: 'p3d-vid-foot' });
  const btn = (label, onclick, cls = '') => el('button', { type: 'button', class: `p3d-ed-btn ${cls}`, onclick }, label);
  const card = el('div', { class: 'p3d-vid-card' }, canvas, el('div', { class: 'p3d-vid-body' }, head, bar, left, say, foot));
  const panel = el('div', { class: 'p3d-vid', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'p3d-vid-head' }, card);
  const cancel = btn('Cancel', () => close());
  foot.append(cancel);

  // everything under the panel is out of reach, for the keyboard too
  const under = [...view.wrap.children].filter((n) => !n.inert);
  const back = document.activeElement;
  for (const n of under) n.inert = true;
  view.wrap.append(panel);
  cancel.focus({ preventScroll: true });

  let url = null, lock = null, closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    abort.abort();
    lock?.release().catch(() => {});
    if (url) URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
    panel.remove();
    for (const n of under) n.inert = false;
    if (back?.isConnected) back.focus({ preventScroll: true });
    onClose();
  };

  const ready = (blob) => {
    const name = nameFor(blob.type);
    const file = new File([blob], name, { type: blob.type });
    const mp4 = blob.type === 'video/mp4';
    url = URL.createObjectURL(blob);
    const video = el('video', { class: pic, src: url, loop: true, controls: true, playsinline: true });
    video.muted = true;
    video.play().catch(() => {});
    canvas.replaceWith(video);
    canvas.width = canvas.height = 0;
    head.textContent = 'Your video is ready';
    bar.remove();
    left.textContent = `${Math.max(1, Math.round(plan.frames / FPS))} s · ${(blob.size / 1e6).toFixed(1)} MB · ${mp4 ? 'MP4' : 'WebM'}`;
    say.textContent = [note, mp4 ? '' : 'This browser can only make WebM. Instagram and TikTok may not take it.'].filter(Boolean).join(' ');
    const keep = btn('Download', () => el('a', { href: url, download: name }).click());
    let first = keep;
    // The share sheet only opens straight from a tap, so it needs its own button here
    if (navigator.canShare?.({ files: [file] })) {
      first = btn('Share', async () => {
        try {
          await navigator.share({ files: [file] });
        } catch (e) {
          if (e?.name !== 'AbortError') say.textContent = 'Sharing didn’t work here. Download it instead.';
        }
      });
    }
    first.classList.add('primary');
    foot.replaceChildren(...new Set([first, keep]), btn('Close', close));
    first.focus({ preventScroll: true });
  };

  const run = async () => {
    const can = await videoSupport();
    const ways = [];
    if (can?.h264 && !mute) {
      const [width, height] = turn([can.h264.width, can.h264.height]), config = { ...can.h264, width, height };
      ways.push({ width, height, open: () => mp4Writer(config, signal) });
    }
    if (can?.mime) {
      const [width, height] = turn(SIZES[0]);
      ways.push({ width, height, open: () => recorderWriter(can.mime, width, height, signal) });
    }
    // The screen stays on while filming. The browser lets go of that when the page is hidden: asked again on return.
    let filming = true;
    const keepAwake = () => navigator.wakeLock?.request('screen').then((l) => {
      if (closed || !filming) return l.release();
      lock?.release().catch(() => {});
      lock = l;
    }).catch(() => {});
    keepAwake();
    await view.satReady(8000);
    let blob = null, problem = new Error('no way to record here'), away = false;
    // Phones take the encoder (or the graphics) back from a page that's behind another app: that's a reason
    // to start that way again once, not to drop to the slower recorder
    const onAway = () => { if (document.hidden) away = true; else keepAwake(); };
    document.addEventListener('visibilitychange', onAway);
    try {
      for (let k = 0; k < ways.length; k++) {
        const way = ways[k];
        let t0 = 0;
        away = false;
        try {
          blob = await film(view, {
            ...way, plan, text, canvas, signal,
            onFrame: (n) => {
              bar.value = n / plan.frames;
              if (n === 1) {
                t0 = performance.now();
                say.textContent = 'Keep this page open until it’s done.';
              }
              const pct = `${Math.floor((100 * n) / plan.frames)}%`;
              const s = ((performance.now() - t0) / 1000 / Math.max(1, n - 1)) * (plan.frames - n);
              left.textContent = n > 15 && s >= 1 ? `${pct} · about ${s >= 90 ? `${Math.round(s / 60)} min` : `${Math.ceil(s)} s`} left` : pct;
            },
          });
          break;
        } catch (e) {
          if (signal.aborted || view.disposed) return;
          problem = e;      // an encoder can say yes and then fail: try the other way
          if (away && !way.again) {
            way.again = true;
            k--;
          }
        }
      }
    } finally {
      filming = false;
      document.removeEventListener('visibilitychange', onAway);
    }
    lock?.release().catch(() => {});
    lock = null;
    if (signal.aborted) return;
    if (blob) return ready(blob);
    throw problem;
  };
  run().catch((e) => {
    if (closed) return;
    console.warn('Save video failed', e);
    head.textContent = 'That didn’t work';
    bar.remove();
    left.textContent = '';
    say.textContent = `This device couldn’t make the video (${e?.message || e}).`;
    foot.replaceChildren(btn('Close', close, 'primary'));
    foot.firstChild.focus({ preventScroll: true });
  });
  return { close };
}
