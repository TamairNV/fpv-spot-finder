// A photo of the simulator's outside view: drawn once at a size of its own, credited, and handed over as a JPEG.
import { el } from '../util.js';
import { CREDIT } from '../linevideo.js';
import { SITE, slug, photoSize } from '../videoplan.js';

const LONG = { screen: 2560, touch: 1920 };

/** draw(): puts the picture on the page's canvas, whatever its size. Everything up to the copy happens in one go, so nothing else draws in between. */
export async function takePhoto(sim, draw, name = '') {
  const { p } = sim, r = p.renderer;
  if (p.vid || sim.filming || !sim.on) throw new Error('the 3D view is busy');
  const touch = matchMedia('(pointer: coarse)').matches, most = Math.min(r.capabilities.maxTextureSize, touch ? LONG.touch : LONG.screen);
  const [w, h] = photoSize(p.canvas.clientWidth, p.canvas.clientHeight, most), ratio = r.getPixelRatio(), out = el('canvas', { width: w, height: h }), c = out.getContext('2d');
  p.vid = { photo: true }; sim.filming = true;          // the page and the simulator leave the canvas alone
  try {
    r.setPixelRatio(1); r.setSize(w, h, false);
    draw();
    c.drawImage(p.canvas, 0, 0, w, h);
  } finally { p.vid = null; sim.filming = false; r.setPixelRatio(ratio); p.resize(); }
  const k = Math.min(w, h) / 1080, x = 26 * k, y = h - 26 * k;
  c.shadowColor = 'rgba(0, 0, 0, .75)'; c.shadowBlur = 5 * k; c.textBaseline = 'alphabetic';
  c.fillStyle = 'rgba(251, 243, 228, .92)'; c.font = `700 ${Math.round(26 * k)}px "Bricolage Grotesque", ui-rounded, system-ui, sans-serif`;
  c.fillText(SITE, x, y);
  const left = c.measureText(SITE).width;
  c.textAlign = 'right'; c.fillStyle = 'rgba(251, 243, 228, .82)'; c.font = `500 ${Math.round(20 * k)}px "Bricolage Grotesque", ui-rounded, system-ui, sans-serif`;
  const tight = c.measureText(CREDIT).width + left + 3 * x > w;          // an upright phone: one above the other
  c.fillText(CREDIT, w - x, tight ? y - 34 * k : y);
  const blob = await new Promise((ok) => out.toBlob(ok, 'image/jpeg', 0.93));
  out.width = out.height = 0;
  if (!blob) throw new Error('no picture');
  return hand(new File([blob], `${slug(name, 40) || 'fpv-spotter'}.jpg`, { type: 'image/jpeg' }), touch);
}

// To the share sheet on a phone (that's how it gets into the photo library), else a download. -> what became of it
async function hand(file, touch) {
  if (touch && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return 'shared'; } catch (e) { if (e.name === 'AbortError') return ''; }
  }
  const url = URL.createObjectURL(file);
  el('a', { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return 'saved';
}
