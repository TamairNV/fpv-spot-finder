// What stands on a railway platform, and where trains stop. Pure. The platforms themselves are parts of the scene (`br`, kinds
// platform and edge); spotfinder/stations.py says where each thing goes: the map knows the platform and its name, the rest is typical.
export const SHELTER = 0, BOARD = 1, LAMP = 2, BENCH = 3, STOP = 4;
export const BIN = 5, POST = 6, PHONE = 7, PLANTER = 8, BUS = 9;          // in the street, never in the files (streetthings.js)
export const SIZE = { shelter: [4.2, 2.45, 1.4], lamp: 4.6, board: [2.5, 0.42, 1.75] };          // metres: wide, high, deep; the last: a board's lower edge
const CM = 0.01;

/** The square's `sta` -> [{ what, x, z, y, a: the way it faces, from x to z, name, long }], metres; whatever isn't right is left out */
export function stationThings(raw) {
  const out = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!Array.isArray(r) || r.length < 6 || !r.slice(0, 5).every(Number.isFinite) || r[0] < 0 || r[0] > STOP) continue;
    if (r[0] === STOP && !(r[5] > 0)) continue;
    out.push({ what: r[0], x: r[1] * CM, z: r[2] * CM, y: r[3] * CM, a: r[4] / 1000, name: r[0] === BOARD ? String(r[5]).slice(0, 40) : '', long: r[0] === STOP ? r[5] : 0 });
  }
  return out;
}

/** What you can fly into, as upright boxes [x0, y0, z0, x1, y1, z1, ...]; those that stand askew in slices */
export function stationBoxes(things) {
  const out = [], box = (x, z, r, y0, y1) => out.push(x - r, y0, z - r, x + r, y1, z + r);
  for (const t of things) {
    const f = [Math.cos(t.a), Math.sin(t.a)], s = [-f[1], f[0]];                  // towards the track; along the platform
    const row = (wide, back, r, y0, y1) => { const n = Math.max(1, Math.ceil(wide / (r * 1.8))); for (let k = 0; k <= n; k++) { const u = (k / n - 0.5) * (wide - 2 * r); box(t.x + s[0] * u + f[0] * back, t.z + s[1] * u + f[1] * back, r, y0, y1); } };
    if (t.what === SHELTER) {
      const [w, h, d] = SIZE.shelter;
      row(w, -d / 2 + 0.08, 0.12, t.y, t.y + h);                                   // the back wall; open to the track
      for (const e of [-1, 1]) for (let k = 0; k < 4; k++) { const q = -d / 2 + 0.1 + k * 0.24; box(t.x + s[0] * e * (w / 2 - 0.08) + f[0] * q, t.z + s[1] * e * (w / 2 - 0.08) + f[1] * q, 0.13, t.y, t.y + h); }
      for (const back of [-0.45, 0, 0.45]) row(w + 0.3, back, 0.28, t.y + h - 0.12, t.y + h + 0.03);
      row(w - 0.7, -d / 2 + 0.36, 0.18, t.y, t.y + 0.5);                            // its seat
    } else if (t.what === LAMP) {
      const h = t.y + SIZE.lamp; box(t.x, t.z, 0.09, t.y, h);
      for (const q of [0.35, 0.72, 0.98]) box(t.x + f[0] * q, t.z + f[1] * q, 0.12, h - 0.13, h);
    } else if (t.what === BOARD) {
      const [w, h, y] = SIZE.board; row(w, 0, 0.08, t.y + y, t.y + y + h);
      for (const e of [-1, 1]) box(t.x + s[0] * e * (w / 2 - 0.2), t.z + s[1] * e * (w / 2 - 0.2), 0.06, t.y, t.y + y);
    } else if (t.what === BIN) box(t.x, t.z, 0.26, t.y, t.y + 1.05);
    else if (t.what === POST) box(t.x, t.z, 0.24, t.y, t.y + 1.6);
    else if (t.what === PHONE) box(t.x, t.z, 0.45, t.y, t.y + 2.45);
    else if (t.what === PLANTER) { row(1.5, 0, 0.34, t.y, t.y + 0.55); row(1.3, 0, 0.25, t.y + 0.55, t.y + 0.95); }
    else if (t.what === BUS) { box(t.x, t.z, 0.06, t.y, t.y + 2.75); box(t.x + f[0] * 0.22, t.z + f[1] * 0.22, 0.2, t.y + 2.2, t.y + 2.75); row(0.32, 0.06, 0.015, t.y + 1.2, t.y + 1.7); }
    else if (t.what === BENCH) { row(1.6, 0, 0.24, t.y, t.y + 0.48); row(1.6, -0.25, 0.05, t.y + 0.48, t.y + 0.9); }
  }
  return out;
}
