// The shapes of a square with less weight: a direction needs a byte or two a part and a colour two, not four. Places stay as they were. Pure.

/** Three numbers a corner, padded to four: the graphics card wants every corner to start on a multiple of four bytes */
function padded(from, Kind, by) {
  const n = from.length / 3, to = new Kind(n * 4);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) to[i * 4 + k] = Math.round(from[i * 3 + k] * by);
  return to;
}
const fits = (a, lo) => { for (let i = 0; i < a.length; i++) if (!(a[i] >= lo && a[i] <= 1)) return false; return true; };

/** One mesh's arrays, changed in place. smooth: ground, where the light changes slowly and coarse steps would show as bands */
export function slim(m, smooth = false) {
  if (!m) return m;
  if (m.normal instanceof Float32Array && fits(m.normal, -1.0001)) m.normal = smooth ? padded(m.normal, Int16Array, 32767) : padded(m.normal, Int8Array, 127);
  if (m.color instanceof Float32Array && fits(m.color, 0)) m.color = padded(m.color, Uint16Array, 65535);
  return m;
}

export function slimTile(t) {
  slim(t.ground, true); slim(t.roofs); slim(t.walls); slim(t.water, true);
  for (const k of ['stone', 'fence', 'hedge', 'panel']) slim(t.bars?.[k]);
  for (const m of Object.values(t.bridges || {})) slim(m);
  return t;
}
