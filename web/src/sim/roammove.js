// Looking around without a quad: where the eye is and how it moves. Pure; roam.js has the hands and the picture.
// Metres, x east, y up, z south; yaw 0 looks north and grows to the left, as in three.js.

const SOFT = new Set(['tree', 'bush', 'wire', 'ground', 'car', 'train', 'barrier']);          // no reason to stop for somebody who isn't there
const SIZE = 0.7, FEET = 1.6, CEILING = 450, STEP = 0.7, SEE = 1500, SOLID = 320;
const LOW = -1.5, HIGH = 1.25;
export const FAR = 220;          // what scrolling goes by when there's only sky

export class RoamMove {
  constructor([x, y, z], yaw = 0, pitch = -0.4) {
    this.p = [x, y, z]; this.yaw = yaw; this.pitch = pitch; this.v = [0, 0, 0];
    this.to = null;          // where a double click or the wheel is taking you
    this.held = null;          // 'coming': the map there isn't here yet; 'none': it ends
  }

  turn(yaw, pitch) { this.yaw += yaw; this.pitch = Math.min(HIGH, Math.max(LOW, this.pitch + pitch)); }

  /** The direction through a point of the picture: across and down from the middle, as tangents */
  dir(across = 0, down = 0) {
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch), cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), f = [-sy * cp, sp, -cy * cp], r = [cy, 0, -sy], u = [sy * sp, cp, cy * sp];
    const d = f.map((v, i) => v + r[i] * across - u[i] * down), l = Math.hypot(...d);
    return d.map((v) => v / l);
  }

  above(world, [x, y, z] = this.p) { return y - floor(world, x, z); }

  /** What you look at in direction d: { p, m, solid } or null for sky and whatever is too far */
  aim(world, d, most = SEE) {
    let was = 0;
    for (let m = 0.5; m < most;) {
      const x = this.p[0] + d[0] * m, y = this.p[1] + d[1] * m, z = this.p[2] + d[2] * m, up = y - floor(world, x, z);
      if (up <= 0) {          // back and forth to the surface
        let a = was, b = m;
        for (let k = 0; k < 12; k++) { const c = (a + b) / 2; if (this.p[1] + d[1] * c > floor(world, this.p[0] + d[0] * c, this.p[2] + d[2] * c)) a = c; else b = c; }
        return { p: this.p.map((v, i) => v + d[i] * b), m: b, solid: false };
      }
      if (m < SOLID && up < 130 && solid(world, x, y, z, 0.6)) return { p: [x, y, z], m, solid: true };
      if (d[1] >= 0 && up > 140) return null;
      was = m;
      m += m < SOLID && up < 131 ? 1 : Math.min(25, Math.max(1.5, up * 0.4));
    }
    return null;
  }

  /** m metres along d, added to where you're already going */
  along(d, m) { this.to = (this.to || this.p).map((v, i) => v + d[i] * m); }

  /** To what's in direction d, ending a little before and above it */
  goTo(world, d) {
    const hit = this.aim(world, d);
    if (!hit) return false;
    const back = Math.min(hit.m * 0.5, Math.max(9, hit.m * 0.12));
    this.to = [hit.p[0] - d[0] * back, Math.max(hit.p[1] - d[1] * back, hit.p[1] + (hit.solid ? 0 : 5)), hit.p[2] - d[2] * back];
    return true;
  }

  /** want: { ahead, right, up } -1..1, fast. where(x, z): 'here', 'coming' or 'none' (Country.footing) */
  step(dt, want, world, where = () => 'here') {
    const { p, v } = this, asked = want.ahead || want.right || want.up, k = 1 - Math.exp(-dt * 6);
    if (asked) this.to = null;
    const top = Math.min(130, 5 + Math.max(0, this.above(world)) * 0.8) * (want.fast ? 3 : 1), c = Math.cos(this.yaw), s = Math.sin(this.yaw), l = Math.max(1, Math.hypot(want.ahead, want.right));
    const aim = [((-s * want.ahead + c * want.right) / l) * top, want.up * top * 0.6, ((-c * want.ahead - s * want.right) / l) * top];
    let move;
    if (this.to) {
      const q = 1 - Math.exp(-dt * 3.4); v.fill(0);
      move = this.to.map((t, i) => (t - p[i]) * q);
      const far = Math.hypot(...move), most = 420 * dt; if (far > most) move = move.map((m) => (m * most) / far);
    } else { for (let i = 0; i < 3; i++) { v[i] += (aim[i] - v[i]) * k; if (!asked && Math.abs(v[i]) < 0.02) v[i] = 0; } move = v.map((q) => q * dt); }
    this.held = null;
    const start = [...p], n = Math.max(1, Math.ceil(Math.hypot(...move) / STEP));
    for (let q = 0; q < n; q++) {
      const x = p[0] + move[0] / n, z = p[2] + move[2] / n, there = where(x, z);
      if (there !== 'here') { this.held = there; v.fill(0); if (there === 'none') this.to = null; break; }
      p[0] = x; p[1] += move[1] / n; p[2] = z;
      this.clear(world);
    }
    if (this.to && !this.held) {
      const got = Math.hypot(p[0] - start[0], p[1] - start[1], p[2] - start[2]);
      if (Math.hypot(...this.to.map((t, i) => t - p[i])) < 0.3 || got < Math.hypot(...move) * 0.15) this.to = null;          // there, or something is in the way
    }
    return this.held;
  }

  // Out of walls, over the ground, under the ceiling
  clear(world) {
    const { p } = this, g = floor(world, p[0], p[2]);
    if (p[1] < g + 130) for (let k = 0; k < 2; k++) {
      let deep = null;
      for (let q = 0, n = world.touch(p[0], p[1], p[2], SIZE); q < n; q++) { const c = world.pool[q]; if (!SOFT.has(c.kind) && !(deep?.depth >= c.depth)) deep = { ...c }; }
      if (!deep) break;
      p[0] += deep.nx * deep.depth; p[1] += deep.ny * deep.depth; p[2] += deep.nz * deep.depth;
    }
    p[1] = Math.min(g + CEILING, Math.max(floor(world, p[0], p[2]) + FEET, p[1]));
  }
}

/** An ordinary gamepad, as games have it: left stick moves, right stick looks, triggers go up and down, a stick pressed in is fast.
    -> { ahead, right, up, fast, turn, tilt } (turn and tilt in radians per second) or null: untouched, or not that kind (a radio's throttle rests at the bottom) */
export function padWant(pad) {
  if (!pad || pad.mapping !== 'standard' || pad.axes.length < 4) return null;
  const dead = (v) => (Math.abs(v) < 0.12 ? 0 : (v - Math.sign(v) * 0.12) / 0.88), b = (k) => pad.buttons[k]?.value || 0, [x, y, rx, ry] = pad.axes.map(dead), up = dead(b(7)) - dead(b(6));
  if (!x && !y && !rx && !ry && !up) return null;
  return { ahead: -y, right: x, up, fast: b(10) > 0.5 || b(11) > 0.5, turn: -rx * Math.abs(rx) * 2.2, tilt: -ry * Math.abs(ry) * 1.6 };
}

function floor(world, x, z) { const w = world.waterAt?.(x, z); return Number.isFinite(w) ? Math.max(w, world.groundAt(x, z)) : world.groundAt(x, z); }
function solid(world, x, y, z, r) { for (let q = 0, n = world.touch(x, y, z, r); q < n; q++) if (!SOFT.has(world.pool[q].kind)) return true; return false; }
