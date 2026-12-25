// "Save video" for a Watch line, the pure part: which moments of the flight become frames, the text burned
// in, the file name, and which codec the device gets. No THREE, no DOM. linevideo.js does the filming.
import { STYLE_LABEL } from './lineplan.js';

export const FPS = 30;
export const MAX_S = 20;        // longest video
export const MAX_RATE = 1.5;    // longer lines are sped up this much at most; past that only a part fits
export const SITE = 'spotter.tamairnv.co.uk';
export const SIZES = [[1080, 1920], [720, 1280]];   // 9:16, best first; the small one only if the encoder refuses the other

// ---------- time

// total: seconds the line takes to fly. focus: when its main move happens, kept in shot if only a part fits.
export function videoTiming(total, focus = 0) {
  const t = Number.isFinite(total) && total > 0 ? total : 0;
  const rate = Math.min(MAX_RATE, Math.max(1, t / MAX_S));
  const span = Math.min(t, MAX_S * rate);
  const cut = t - span > 1e-6;
  const from = cut ? Math.min(t - span, Math.max(0, focus - span * 0.45)) : 0;
  return { total: t, rate, cut, from, frames: Math.max(1, Math.round((span / rate) * FPS)) };
}

// Flight time shown in frame i. Counted from the start each time, so nothing adds up over 600 frames.
export function frameAt(plan, i) {
  return Math.min(plan.total, plan.from + (i * plan.rate) / FPS);
}

export function speedNote({ total, rate, cut }) {
  if (rate <= 1.005) return '';
  if (cut) return `This line takes ${Math.round(total)} s: this is the part round the main move, sped up ${MAX_RATE}×.`;
  return `Sped up ${rate.toFixed(1)}× to fit ${MAX_S} s.`;
}

// ---------- text

// Showiest first, to pick between moves that are equally hard (v1 lines don't say how hard theirs are)
const SHOWY = ['power_loop', 'split_s', 'gap_spin', 'dive', 'over_top', 'drop_turn', 'weave', 'gap', 'arch', 'orbit', 'skim', 'edge', 'wall'];
const showy = (c) => { const i = SHOWY.indexOf(c.trick); return i < 0 ? SHOWY.length : i; };

// cards: from moveCards()
export function mainMove(cards) {
  const real = (cards || []).filter((c) => c.trick !== 'point');
  real.sort((a, b) => (b.diff || 0) - (a.diff || 0) || showy(a) - showy(b));
  return real[0] || null;
}

export function captionLines({ title, style, move }) {
  const kind = style === 'custom' ? 'Custom line' : STYLE_LABEL[style];
  return {
    title: String(title ?? '').trim() || 'FPV spot',
    sub: [kind, move?.name].filter(Boolean).join(' · ') || 'FPV line',
    site: SITE,
  };
}

// measure(text) -> width. Breaks between words; what doesn't fit in maxLines ends in an ellipsis.
export function wrapLines(text, maxW, measure, maxLines = 2) {
  const lines = [''];
  for (const word of text.split(/\s+/)) {
    const cur = lines[lines.length - 1];
    const next = cur ? `${cur} ${word}` : word;
    if (!cur || measure(next) <= maxW || lines.length === maxLines) lines[lines.length - 1] = next;
    else lines.push(word);
  }
  return lines.map((l) => {
    if (measure(l) <= maxW) return l;
    let s = l;
    while (s && measure(`${s}…`) > maxW) s = s.slice(0, -1).trimEnd();
    return `${s}…`;
  });
}

export const slug = (s, max) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').slice(0, max).replace(/^-|-$/g, '');

export function videoFileName(title, style, mime) {
  return `${slug(title, 40) || 'fpv-spot'}-${slug(style, 16) || 'line'}.${/^video\/mp4/.test(mime) ? 'mp4' : 'webm'}`;
}

/** Width and height of a photo with the shape of the view: long edge as asked, even numbers, never a sliver */
export function photoSize(w, h, long) {
  const a = Math.min(2.4, Math.max(1 / 2.4, (w || 16) / (h || 9))), even = (v) => Math.round(v / 2) * 2;
  return a >= 1 ? [even(long), even(long / a)] : [even(long * a), even(long)];
}

// ---------- codec

// About 10 Mbit/s at 1080x1920: leaves and grass need it, and 20 s is still only ~25 MB.
export function bitrateFor(w, h) {
  return Math.round((w * h * FPS * 0.16) / 1e5) * 1e5;
}

// High, main, baseline; level 4.0 is the lowest that takes 1080x1920 at 30 fps, some encoders want 4.2 named.
const H264 = ['avc1.640028', 'avc1.64002a', 'avc1.4d0028', 'avc1.42e028', 'avc1.42002a'];

// Settings for a WebCodecs H.264 encoder this device has, or null.
export async function h264Config(Encoder = globalThis.VideoEncoder) {
  if (!Encoder?.isConfigSupported) return null;
  for (const [width, height] of SIZES) {
    for (const codec of H264) {
      const config = { codec, width, height, framerate: FPS, bitrate: bitrateFor(width, height), avc: { format: 'avc' } };
      try {
        if ((await Encoder.isConfigSupported(config)).supported) return config;
      } catch { /* doesn't know this one */ }
    }
  }
  return null;
}

// Plain 'video/mp4' last: Chromium without H.264 says yes to it and writes VP9, which MP4 players may refuse.
const RECORDER = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];

export function recorderMime(Recorder = globalThis.MediaRecorder) {
  return (Recorder?.isTypeSupported && RECORDER.find((m) => Recorder.isTypeSupported(m))) || null;
}

let support;
// What this browser can film with: { h264, mime }, or null for neither. Asked once.
export function videoSupport() {
  support ||= h264Config(globalThis.VideoFrame && globalThis.VideoEncoder).then((h264) => {
    const mime = globalThis.HTMLCanvasElement?.prototype.captureStream ? recorderMime() : null;
    return h264 || mime ? { h264, mime } : null;
  });
  return support;
}
