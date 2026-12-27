// Planned camera path for the Watch line (Chase and Side).
//
// The whole flight is known before it plays, so the camera doesn't chase the quad frame by frame:
// its path is worked out once, over time, with filters that look ahead as well as back (no lag, no
// kicks when a trick starts), lifted and shifted round trees, and then only looked up during playback.
// The same t always gives the same view, at any frame rate, speed or scrub direction.
import { placeChaseCamera } from './linemotion.js';

const STEP_S = 1 / 20;
const SHIFT_EVERY = 6;

// Zero-phase gaussian over an array sampled every `dt`. Past the ends it carries on at the same slope (so a
// moving camera doesn't brake there), or with `hold` keeps the end value.
export function gaussSmooth(src, sigmaS, dt, hold = false) {
  const n = src.length;
  const sig = sigmaS / dt;
  const r = Math.ceil(sig * 3);
  if (r < 1 || n < 2) return Float64Array.from(src);
  const w = new Float64Array(r + 1);
  let sum = 0;
  for (let k = 0; k <= r; k++) {
    w[k] = Math.exp(-0.5 * (k / sig) ** 2);
    sum += k ? 2 * w[k] : w[k];
  }
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let v = w[0] * src[i];
    for (let k = 1; k <= r; k++) {
      const a = i - k, b = i + k - (n - 1);
      const lo = a >= 0 ? src[a] : hold ? src[0] : 2 * src[0] - src[Math.min(n - 1, -a)];
      const hi = b <= 0 ? src[i + k] : hold ? src[n - 1] : 2 * src[n - 1] - src[Math.max(0, n - 1 - b)];
      v += w[k] * (lo + hi);
    }
    out[i] = v / sum;
  }
  return out;
}

// Largest value within +-windowS, so that smoothing it afterwards never drops below the need it covers.
export function holdMax(src, windowS, dt) {
  const n = src.length, r = Math.round(windowS / dt);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let m = -Infinity;
    for (let k = Math.max(0, i - r); k <= Math.min(n - 1, i + r); k++) if (src[k] > m) m = src[k];
    out[i] = m;
  }
  return out;
}

// Uniform cubic B-spline lookup: C2, so even the camera's acceleration has no steps.
function spline(a, f) {
  const n = a.length, i = Math.min(n - 1, Math.max(0, Math.floor(f))), u = Math.min(1, Math.max(0, f - i));
  const at = (k) => (k < 0 ? 2 * a[0] - a[Math.min(n - 1, -k)] : k < n ? a[k] : 2 * a[n - 1] - a[Math.max(0, 2 * (n - 1) - k)]);
  const p0 = at(i - 1), p1 = a[i], p2 = at(i + 1), p3 = at(i + 2);
  const v = 1 - u;
  return (v * v * v * p0 + (3 * u * u * u - 6 * u * u + 4) * p1
    + (-3 * u * u * u + 3 * u * u + 3 * u + 1) * p2 + u * u * u * p3) / 6;
}

const VIEW = {
  chase: { back: 9.5, side: 0, up: 3.2, lead: 6, leadMix: 0.45, yawS: 0.55 },
  side: { back: 3, side: 14, up: 4.5, lead: 6, leadMix: 0.3, yawS: 1.15 },
};

export function buildCameraPath(fp, { mode = 'chase', groundAt, topAt, clearM = 2.5, sideRadius = 3.5 } = {}) {
  const o = VIEW[mode] || VIEW.chase;
  const total = fp.totalTime || 0;
  const n = Math.max(2, Math.ceil(total / STEP_S) + 1);
  const dt = total > 0 ? total / (n - 1) : STEP_S;
  const arr = () => new Float64Array(n);
  const px = arr(), py = arr(), pz = arr(), vx = arr(), vz = arr(), lx = arr(), ly = arr(), lz = arr();
  const flip = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const s = fp.sampleAt(i * dt);
    px[i] = s.position.x; py[i] = s.position.y; pz[i] = s.position.z;
    vx[i] = s.velocity.x; vz[i] = s.velocity.z;
    flip[i] = s.trick === 'power_loop' || s.trick === 'split_s' ? 1 : 0;
    const a = fp.sampleAtS(s.s + o.lead).position;
    // In a loop or split-S the point ahead swings overhead; watch the quad itself there.
    const mix = flip[i] ? 0 : o.leadMix;
    lx[i] = (a.x - px[i]) * mix; ly[i] = (a.y - py[i]) * mix; lz[i] = (a.z - pz[i]) * mix;
  }

  // Heading of travel. A loop flies backwards over the top, which must not swing the camera round to the
  // front: through a loop or split-S the heading goes straight from the way in to the way out.
  for (let i = 0; i < n; i++) {
    if (!flip[i]) continue;
    let j = i;
    while (j + 1 < n && flip[j + 1]) j++;
    const a = i > 0 ? i - 1 : j + 1 < n ? j + 1 : i, b = j + 1 < n ? j + 1 : a;
    const ax = vx[a], az = vz[a], bx = vx[b], bz = vz[b];
    for (let k = i; k <= j; k++) {
      const u = (k - i + 1) / (j - i + 2);
      vx[k] = ax + (bx - ax) * u; vz[k] = az + (bz - az) * u;
    }
    i = j;
  }
  // Then smooth the vector, and the unwrapped angle, so a real U-turn is one steady swing.
  const hx = gaussSmooth(vx, 0.6, dt, true), hz = gaussSmooth(vz, 0.6, dt, true);
  let yaw = arr();
  let prev = null;
  for (let i = 0; i < n; i++) {
    if (Math.hypot(hx[i], hz[i]) < 0.6) { yaw[i] = prev ?? NaN; continue; }
    let y = Math.atan2(hx[i], hz[i]);
    if (prev != null) y = prev + Math.atan2(Math.sin(y - prev), Math.cos(y - prev));
    if (prev == null) for (let k = 0; k < i; k++) yaw[k] = y;
    yaw[i] = prev = y;
  }
  if (prev == null) yaw.fill(0);
  yaw = gaussSmooth(yaw, o.yawS, dt, true);

  // Follow a slightly calmed quad: it moves a little in the frame, the camera stays steady.
  const cx = gaussSmooth(px, 0.25, dt), cz = gaussSmooth(pz, 0.25, dt), cy = gaussSmooth(py, 0.5, dt);
  let x = arr(), y = arr(), z = arr();
  for (let i = 0; i < n; i++) {
    const s = Math.sin(yaw[i]), c = Math.cos(yaw[i]);
    x[i] = cx[i] - s * o.back - c * o.side;
    z[i] = cz[i] - c * o.back + s * o.side;
    y[i] = cy[i] + o.up;
  }

  if (groundAt || topAt) {
    const args = { groundAt, topAt, clearM, sideRadius, out: { x: 0, y: 0, z: 0 } };
    const at = (i) => placeChaseCamera({
      ...args, pos: { x: x[i], y: y[i], z: z[i] }, quad: { x: px[i], y: py[i], z: pz[i] },
      vel: { x: Math.sin(yaw[i]) * 5, y: 0, z: Math.cos(yaw[i]) * 5 },
    });
    // 1. step aside where there's an open side (the costly part, so only every SHIFT_EVERY samples:
    //    the shift is smoothed over half a second anyway)
    if (mode === 'chase') {
      const sx = arr(), sz = arr();
      for (let i = 0, j = 0; ; i = j) {
        const r = at(i);
        sx[i] = r.x - x[i]; sz[i] = r.z - z[i];
        const from = Math.max(0, i - SHIFT_EVERY);
        const a = i % SHIFT_EVERY ? i - (i % SHIFT_EVERY) : from;
        for (let k = a + 1; k < i; k++) {
          const u = (k - a) / (i - a);
          sx[k] = sx[a] + (sx[i] - sx[a]) * u; sz[k] = sz[a] + (sz[i] - sz[a]) * u;
        }
        if (i === n - 1) break;
        j = Math.min(n - 1, i + SHIFT_EVERY);
      }
      const gx = gaussSmooth(sx, 0.5, dt, true), gz = gaussSmooth(sz, 0.5, dt, true);
      for (let i = 0; i < n; i++) { x[i] += gx[i]; z[i] += gz[i]; }
    }
    // 2. climb over whatever is still in the way, starting before it and settling after it
    const need = arr();
    for (let i = 0; i < n; i++) {
      let floor = groundAt ? groundAt(x[i], z[i]) + 1.8 : -Infinity;
      if (topAt) {
        for (let a = 0; a < 9; a++) {
          const rr = a ? 1.6 : 0, an = a * Math.PI / 4;
          const X = x[i] + rr * Math.cos(an), Z = z[i] + rr * Math.sin(an);
          const t = topAt(X, Z, y[i]);
          if (Number.isFinite(t) && t - (groundAt ? groundAt(X, Z) : 0) > 0.5) floor = Math.max(floor, t + 1.2);
        }
      }
      need[i] = Math.max(0, floor - y[i]);
    }
    const lift = gaussSmooth(holdMax(need, 0.8, dt), 0.4, dt, true);
    for (let i = 0; i < n; i++) y[i] += lift[i];
  }
  x = gaussSmooth(x, 0.12, dt); y = gaussSmooth(y, 0.12, dt); z = gaussSmooth(z, 0.12, dt);

  // Where it looks: the quad plus a bit of what's coming
  const ax = gaussSmooth(px, 0.15, dt), ay = gaussSmooth(py, 0.15, dt), az = gaussSmooth(pz, 0.15, dt);
  const ox = gaussSmooth(lx, 0.35, dt), oy = gaussSmooth(ly, 0.35, dt), oz = gaussSmooth(lz, 0.35, dt);
  for (let i = 0; i < n; i++) { ax[i] += ox[i]; ay[i] += oy[i]; az[i] += oz[i]; }

  return {
    mode,
    sampleAt(t, pos, look) {
      const f = Math.min(total, Math.max(0, t)) / dt;
      pos.x = spline(x, f); pos.y = spline(y, f); pos.z = spline(z, f);
      look.x = spline(ax, f); look.y = spline(ay, f); look.z = spline(az, f);
    },
  };
}
