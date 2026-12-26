// The quad: a rigid body with four motors, flown by a rate controller and an airmode mixer the way Betaflight
// flies a well-tuned one. 1 kHz. Pure: no THREE, no DOM.
// World: x east, y up, z south. Body: +x right, +y up, -z forward. Stick signs: roll right, nose down and
// yaw right are positive, so body rates are w = (-pitch, -yaw, -roll).
import { stickRate, throttleCurve, throttleLimit } from './rates.js';

export const STEP = 0.001;
const G = 9.81, RHO = 1.22, RAD = Math.PI / 180;
const ANGLE_LIMIT = 55 * RAD, ANGLE_GAIN = 7;
// Tuned by feeding recorded sticks of a real 5" into it and matching the gyro (docs/sim-vs-real-flights.md):
// sp: stick smoothing s; ff: how much of the turn is asked for outright; lead: how far ahead the motors are driven, s;
// k: how hard a rate error is corrected, against each quad's own `k`
export const CTRL = { sp: 0.003, ff: 1, lead: 0.012, k: 1.6 };
export const THROTTLE_POW = 1.45;        // stick -> thrust, measured in flight
const IDLE = 0.055;                      // motor idle, as a share of full rpm
const FULL_V = 4.2;                      // volts per cell at which `thrust` is quoted
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Resting voltage of a LiPo cell at a state of charge 0..1
export function cellVolts(soc) {
  const s = clamp(soc, 0, 1);
  return s > 0.12 ? 3.62 + 0.58 * ((s - 0.12) / 0.88) ** 1.25 : 3.0 + 0.62 * (s / 0.12) ** 0.6;
}

export class Quad {
  constructor(spec, { rates = spec.rates, seed = 1, infiniteBattery = false } = {}) {
    this.spec = spec;
    this.rates = rates;
    this.infiniteBattery = infiniteBattery;
    this.seed = seed >>> 0 || 1;
    // motors: front-left, front-right, back-left, back-right; diagonal pairs spin the same way
    const [lx, lz] = spec.arm;
    this.motors = [[-lx, -lz, 1], [lx, -lz, -1], [-lx, lz, -1], [lx, lz, 1]];
    this.discA = 4 * Math.PI * spec.propR ** 2;
    this.vHover = Math.sqrt((spec.mass * G) / (2 * RHO * this.discA));
    const pr = spec.duct || spec.propR;
    this.spheres = [[0, spec.body.y, 0, spec.body.r], ...this.motors.map(([x, z]) => [x, spec.duct ? 0 : spec.motorY * 0.7, z, spec.duct ? pr * 0.8 : pr * 0.92])];
    this.minR = Math.min(...this.spheres.map((b) => b[3]));
    this.cmd = { roll: 0, pitch: 0, yaw: 0, throttle: 0, climb: null };
    this.mode = 'acro';
    this.wind = [0, 0, 0];
    this.smooth = CTRL.sp;       // longer when the radio is only heard from now and then (flysim.js)
    this.reset(0, 0, 0, 0);
  }

  // heading: degrees clockwise from north
  reset(x, y, z, heading = 0) {
    this.turnAt = null;
    const a = -heading * RAD / 2;
    this.p = [x, y, z];
    this.v = [0, 0, 0];
    this.q = [0, Math.sin(a), 0, Math.cos(a)];   // x, y, z, w
    this.w = [0, 0, 0];
    this.n = [0, 0, 0, 0];
    this.sp = [0, 0, 0];
    this.acc = [0, 0, 0];
    this.dacc = [0, 0, 0];
    this.wash = [0, 0, 0];
    this.armed = false;
    this.crashed = null;
    this.turtle = false;
    this.used = 0;              // mAh
    this.amps = 0;
    this.cell = cellVolts(1);
    this.leaves = 0;
    this.tangled = 0;
    this.air = 0;               // seconds since it last touched anything
    this.flightT = 0;
    this.hit = null;            // the hardest knock since it was last read: { kind, speed }
    this.updateBasis();
  }

  gauss() {
    let s = 0;
    for (let i = 0; i < 3; i++) {
      this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
      s += this.seed / 4294967296;
    }
    return (s - 1.5) * 2;       // sd 1
  }

  updateBasis() {
    const [x, y, z, w] = this.q;
    this.right = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)];
    this.up = [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)];
    this.back = [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)];
  }

  toBody(a) {
    const { right: r, up: u, back: b } = this;
    return [a[0] * r[0] + a[1] * r[1] + a[2] * r[2], a[0] * u[0] + a[1] * u[1] + a[2] * u[2], a[0] * b[0] + a[1] * b[1] + a[2] * b[2]];
  }

  toWorld(a) {
    const { right: r, up: u, back: b } = this;
    return [r[0] * a[0] + u[0] * a[1] + b[0] * a[2], r[1] * a[0] + u[1] * a[1] + b[1] * a[2], r[2] * a[0] + u[2] * a[1] + b[2] * a[2]];
  }

  get speed() { return Math.hypot(...this.v); }
  get hoverStick() { return (this.spec.mass * G / this.spec.thrust) ** (1 / THROTTLE_POW); }

  // Lean angles from level, radians: [nose down, right]
  tilt() {
    const ux = this.right[1], uy = this.up[1], uz = this.back[1];   // world up, seen from the body
    return [Math.atan2(uz, Math.hypot(ux, uy)), Math.atan2(-ux, uy)];
  }

  setpoint() {
    const c = this.cmd, r = this.rates;
    if (this.turnAt) return this.turnAt;          // a flip for the keyboard (keytrick.js), the same at any rates
    let pitch, roll;
    if (this.mode === 'angle') {
      const [tp, tr] = this.tilt();
      pitch = clamp((c.pitch * ANGLE_LIMIT - tp) * ANGLE_GAIN, -9, 9);
      roll = clamp((c.roll * ANGLE_LIMIT - tr) * ANGLE_GAIN, -9, 9);
    } else {
      pitch = stickRate(r.type, r.pitch, c.pitch) * RAD;
      roll = stickRate(r.type, r.roll, c.roll) * RAD;
    }
    return [-pitch, -stickRate(r.type, r.yaw, c.yaw) * RAD, -roll];
  }

  // Total thrust asked for, as a share of the full-battery maximum
  collective() {
    const s = this.spec, c = this.cmd;
    if (c.climb != null) {                                    // keyboard / gamepad: hold height
      const want = clamp(G + (c.climb - this.v[1]) * 3.5, 0, 25);
      return clamp((s.mass * want) / Math.max(0.35, this.up[1]) / s.thrust, 0, 1);
    }
    return throttleLimit(throttleCurve(c.throttle, { mid: this.rates.thrMid, expo: this.rates.thrExpo }), this.rates) ** THROTTLE_POW;
  }

  step(world) {
    const dt = STEP, s = this.spec, { p, v, w, n } = this;
    const volts = this.cell / FULL_V;
    const fMax = (s.thrust / 4) * volts * volts;

    // --- controller: smoothed stick, then the torque that turns the rate error into the rate asked for
    const air = this.wind;
    const vb = this.toBody([v[0] - air[0], v[1] - air[1], v[2] - air[2]]);     // through the air, not over the ground
    const target = [0, 0, 0, 0];
    const sp = this.setpoint();
    if (this.armed) {
      const tq = [0, 0, 0];
      for (let a = 0; a < 3; a++) {
        const prev = this.sp[a];
        this.sp[a] += (sp[a] - this.sp[a]) * Math.min(1, dt / this.smooth);
        const ff = ((this.sp[a] - prev) / dt) * CTRL.ff;
        const acc = clamp((this.sp[a] - w[a]) * s.k[a] * CTRL.k + ff, -900, 900);
        // the motors take a moment: ask for where they should be a little from now
        this.dacc[a] += ((acc - this.acc[a]) / dt - this.dacc[a]) * Math.min(1, dt / 0.004);
        this.acc[a] = acc;
        tq[a] = s.inertia[a] * clamp(acc + this.dacc[a] * CTRL.lead, -1100, 1100);
      }
      const [lx, lz] = s.arm;
      // no sag compensation, like Betaflight's default: a tired battery needs more stick. Height hold does its own sums.
      const base = this.collective() * (this.cmd.climb != null ? s.thrust / 4 / fMax : 1);
      const d = this.motors.map(([mx, mz, dir]) => (-Math.sign(mz) * tq[0]) / (4 * lz) + (Math.sign(mx) * tq[2]) / (4 * lx));
      const yawD = this.motors.map(([, , dir]) => (dir * tq[1]) / (4 * s.cq));
      // yaw gives way first, then everything scales to fit; airmode then slides the lot into range
      const spanRP = (Math.max(...d) - Math.min(...d)) / fMax;
      const spanY = (Math.max(...yawD) - Math.min(...yawD)) / fMax;
      const yk = spanY > 0 ? clamp((1 - spanRP) / spanY, 0.25, 1) : 1;
      const mix = d.map((x, i) => (x + yawD[i] * yk) / fMax);
      const span = Math.max(...mix) - Math.min(...mix);
      const k = span > 1 ? 1 / span : 1;
      const lo = Math.min(...mix) * k, hi = Math.max(...mix) * k;
      const mid = clamp(base, IDLE * IDLE - lo, 1 - hi);
      for (let i = 0; i < 4; i++) target[i] = Math.sqrt(clamp(mid + mix[i] * k, IDLE * IDLE, 1));
    } else if (this.turtle) {
      // upside down on the ground: two props run backwards and lever it over, away from the stick
      const { roll, pitch } = this.cmd, big = Math.hypot(roll, pitch) > 0.35 && this.up[1] < 0.25;
      this.motors.forEach(([mx, mz], i) => { if (big && Math.sign(mx) * roll - Math.sign(mz) * pitch > 0.2) target[i] = 0.85; });
      if (this.up[1] > 0.6 && this.speed < 1.5) { this.turtle = false; this.crashed = null; }
    } else for (let a = 0; a < 3; a++) this.sp[a] = this.acc[a] = this.dacc[a] = 0;

    // --- motors and thrust
    let F = 0, tx = 0, ty = 0, tz = 0, power = 0;
    const rel = p[1] - world.groundAt(p[0], p[2]);
    const ge = rel > 0 && rel < s.propR * 8 ? Math.min(1.22, 1 / (1 - (s.propR / (4 * Math.max(rel, s.propR * 0.6))) ** 2)) : 1;
    // sinking through your own wash: the props bite churned air
    const sink = clamp((-vb[1] / this.vHover - 0.3) / 0.5, 0, 1) * clamp((3.2 + vb[1] / this.vHover) / 0.8, 0, 1)
      * clamp(1.5 - Math.hypot(vb[0], vb[2]) / (this.vHover * 1.6), 0, 1);
    for (let i = 0; i < 4; i++) {
      const [mx, mz, dir] = this.motors[i];
      const up = target[i] > n[i];
      const dn = ((target[i] - n[i]) * dt) / (up ? s.tauUp : s.tauDown);
      n[i] += dn;
      const vax = vb[1] + w[2] * mx - w[0] * mz;              // air through this prop
      const grip = clamp(1 - vax / (s.pitchV * Math.max(n[i], 0.12)), -0.25, 1.22);
      let f = this.turtle ? -0.55 * fMax * n[i] * n[i] : fMax * n[i] * n[i] * grip * ge * (1 - 0.16 * sink) * (1 - 0.35 * this.leaves);
      // air coming through faster than the blades screw into it: they brake, so a throttle cut on the way up bites
      const over = s.brake ? vax - s.pitchV * n[i] : 0;
      if (over > 0) f -= 0.5 * RHO * (this.discA / 4) * s.brake * over * over;
      F += f;
      tx += -mz * f;
      tz += mx * f;
      ty += (this.turtle ? -dir : dir) * (s.cq * fMax * n[i] * n[i] + (s.cq * fMax * 0.7 * dn) / dt * 0.02);
      power += Math.max(0, fMax * n[i] * n[i]) ** 1.5;
    }

    // --- battery
    if (this.armed || this.turtle || this.amps > 0) {
      const watts = power / Math.sqrt(2 * RHO * (this.discA / 4)) / s.eff;
      const pack = this.cell * s.cells;
      const amps = Math.min(watts / Math.max(6, pack), 180) + (this.armed ? 0.4 : 0);
      this.amps += (amps - this.amps) * 0.01;
      if (!this.infiniteBattery) this.used += (this.amps * dt) / 3.6;
      if (this.armed && !this.infiniteBattery && this.used > s.mah * 1.04) this.crash('battery', this.speed, 'empty');
      const open = cellVolts(1 - this.used / s.mah);
      this.cell += (Math.max(2.2, open - (this.amps * s.rInt) / s.cells) - this.cell) * 0.02;
    }

    // --- forces, body frame then world
    const sp3 = Math.hypot(...vb);
    const q = 0.5 * RHO * sp3;
    const rd = s.rotorDrag * Math.sqrt(Math.abs(F) / (s.mass * G));
    const leaf = this.leaves * 5.5 * s.mass;
    const fb = [
      -vb[0] * (q * s.cda[0] + rd + leaf),
      F - vb[1] * (q * s.cda[1] + leaf),
      -vb[2] * (q * s.cda[2] + rd + leaf),
    ];
    const fw = this.toWorld(fb);
    v[0] += (fw[0] / s.mass) * dt;
    v[1] += (fw[1] / s.mass - G) * dt;
    v[2] += (fw[2] / s.mass) * dt;

    // --- turning: motor torque, wash and twigs shaking it, a little air damping, gyroscopic coupling
    const shake = s.wash * sink * clamp(F / (s.mass * G), 0.2, 1.6) + this.leaves * Math.min(60, sp3 * 9);
    const I = s.inertia, tq = [tx, ty, tz];
    const gy = [w[1] * w[2] * (I[2] - I[1]), w[2] * w[0] * (I[0] - I[2]), w[0] * w[1] * (I[1] - I[0])];
    for (let a = 0; a < 3; a++) {
      this.wash[a] += -this.wash[a] * 55 * dt + this.gauss() * Math.sqrt(2 * 55 * dt);
      w[a] += ((tq[a] - gy[a]) / I[a] + this.wash[a] * shake * (a === 1 ? 0.35 : 1) - w[a] * 0.25) * dt;
      w[a] = clamp(w[a], -60, 60);
    }

    // --- move. In one step a fast whoop goes further than it's wide, so follow the middle of every ball across
    const fast = Math.hypot(v[0], v[1], v[2]) * dt > this.minR * 0.25;
    const was = this.spheres.map(([x, y, z], i) => (i && !fast ? null : this.toWorld([x, y, z])));
    const ox = p[0], oy = p[1], oz = p[2];
    p[0] += v[0] * dt; p[1] += v[1] * dt; p[2] += v[2] * dt;
    this.spin(dt);

    let wall = null, at = null;
    this.spheres.forEach(([x, y, z], i) => {
      const a = was[i];
      if (!a) return;
      const b = this.toWorld([x, y, z]);
      const h = world.sweep(ox + a[0], oy + a[1], oz + a[2], p[0] + b[0], p[1] + b[1], p[2] + b[2]);
      if (h && (!wall || h.t < wall.t)) { wall = h; at = b; }
    });
    if (wall) {
      p[0] = ox + wall.nx * 0.004; p[1] = oy + wall.ny * 0.004; p[2] = oz + wall.nz * 0.004;
      this.resolve([this.contact(at[0], at[1], at[2], wall.nx, wall.ny, wall.nz, 'building')]);
    }
    this.collide(world, dt);

    // --- leaves and water
    const target0 = world.foliage(p[0], p[1], p[2]);
    this.leaves += (target0 - this.leaves) * Math.min(1, dt / 0.02);
    this.tangled = this.leaves > 0.35 && this.speed < 2 ? this.tangled + dt : 0;
    if (this.armed && this.tangled > 0.9) this.crash('tree', this.speed, 'stuck');
    const wl = world.waterAt(p[0], p[2]);
    if (p[1] < wl) {
      for (let a = 0; a < 3; a++) { v[a] *= 1 - 6 * dt; w[a] *= 1 - 6 * dt; }
      v[1] += (wl - p[1] < 0.3 ? 4 : 9) * dt;
      if (this.armed) this.crash('water', this.speed);
      else if (this.crashed && this.crashed.kind !== 'water') { this.crashed.kind = 'water'; this.turtle = false; }       // rolled in after the knock
    }
    if (this.armed) this.flightT += dt;
  }

  spin(dt) {
    const { q, w } = this;
    const m = Math.hypot(...w), a = m * dt;
    if (a > 1e-9) {
      const k = Math.sin(a / 2) / m, dx = w[0] * k, dy = w[1] * k, dz = w[2] * k, dw = Math.cos(a / 2);
      const [x, y, z, ww] = q;
      q[0] = ww * dx + x * dw + y * dz - z * dy;
      q[1] = ww * dy - x * dz + y * dw + z * dx;
      q[2] = ww * dz + x * dy - y * dx + z * dw;
      q[3] = ww * dw - x * dx - y * dy - z * dz;
      const l = 1 / Math.hypot(...q);
      for (let i = 0; i < 4; i++) q[i] *= l;
    }
    this.updateBasis();
  }

  collide(world, dt) {
    const { p } = this, touching = [];
    let px = 0, py = 0, pz = 0;
    for (const [sx, sy, sz, r] of this.spheres) {
      const o = this.toWorld([sx, sy, sz]);
      const c = world.touch(p[0] + o[0], p[1] + o[1], p[2] + o[2], r);
      for (let i = 0; i < c; i++) {
        const t = world.pool[i];
        touching.push(this.contact(o[0] - t.nx * r, o[1] - t.ny * r, o[2] - t.nz * r, t.nx, t.ny, t.nz, t.kind));
        // out of whatever it's in, by the deepest contact on each axis (not the sum: two spheres share a floor)
        const m = t.depth * 0.5, cx = t.nx * m, cy = t.ny * m, cz = t.nz * m;
        if (Math.abs(cx) > Math.abs(px)) px = cx;
        if (Math.abs(cy) > Math.abs(py)) py = cy;
        if (Math.abs(cz) > Math.abs(pz)) pz = cz;
      }
    }
    if (!touching.length) { this.air += STEP; return; }
    this.air = 0;
    this.resolve(touching);
    p[0] += px; p[1] += py; p[2] += pz;
    const damp = 1 - 3 * dt;
    this.w[0] *= damp; this.w[1] *= damp; this.w[2] *= damp;
  }

  // Speed of the point at offset r (world axes, from the centre) of the turning quad
  pointSpeed(r) {
    const { v } = this, w = this.toWorld(this.w);
    return [v[0] + w[1] * r[2] - w[2] * r[1], v[1] + w[2] * r[0] - w[0] * r[2], v[2] + w[0] * r[1] - w[1] * r[0]];
  }

  contact(rx, ry, rz, nx, ny, nz, kind) {
    const r = [rx, ry, rz], u = this.pointSpeed(r), vn = u[0] * nx + u[1] * ny + u[2] * nz;
    const vt = Math.hypot(u[0] - vn * nx, u[1] - vn * ny, u[2] - vn * nz);
    return { r, n: [nx, ny, nz], kind, vn, vt, want: vn < -0.6 ? -vn * this.spec.restitution : 0, jn: 0 };
  }

  // 1 / effective mass along an axis at offset r
  invMass(r, a) {
    const I = this.spec.inertia;
    const c = this.toBody([r[1] * a[2] - r[2] * a[1], r[2] * a[0] - r[0] * a[2], r[0] * a[1] - r[1] * a[0]]);
    return 1 / this.spec.mass + c[0] * c[0] / I[0] + c[1] * c[1] / I[1] + c[2] * c[2] / I[2];
  }

  push(r, a, j) {
    const { v, w } = this, { mass, inertia: I } = this.spec;
    for (let i = 0; i < 3; i++) v[i] += (a[i] * j) / mass;
    const c = this.toBody([r[1] * a[2] - r[2] * a[1], r[2] * a[0] - r[0] * a[2], r[0] * a[1] - r[1] * a[0]]);
    for (let i = 0; i < 3; i++) w[i] = clamp(w[i] + (c[i] * j) / I[i], -60, 60);
  }

  // All contacts together (sequential impulses), so landing flat on four corners doesn't start a spin
  resolve(list) {
    for (let it = 0; it < (list.length > 1 ? 8 : 1); it++) {
      for (const c of list) {
        const { r, n } = c;
        const u = this.pointSpeed(r), vn = u[0] * n[0] + u[1] * n[1] + u[2] * n[2];
        const jn = Math.max(0, c.jn + (c.want - vn) / this.invMass(r, n));
        this.push(r, n, jn - c.jn);
        c.jn = jn;
      }
    }
    for (const c of list) {
      const { r, n } = c;
      if (!(c.jn > 0)) continue;
      const u = this.pointSpeed(r), vn = u[0] * n[0] + u[1] * n[1] + u[2] * n[2];
      const t = [u[0] - vn * n[0], u[1] - vn * n[1], u[2] - vn * n[2]], vt = Math.hypot(...t);
      if (vt < 1e-4) continue;
      const a = [-t[0] / vt, -t[1] / vt, -t[2] / vt];
      this.push(r, a, Math.min(0.45 * c.jn, vt / this.invMass(r, a)));
    }
    for (const { kind, vn, vt } of list) {
      if (-vn > 0.5 && (!this.hit || -vn > this.hit.speed)) this.hit = { kind, speed: -vn };
      // open props don't survive a wire; ducts shrug off a slow one
      if (this.armed && (-vn > this.spec.crash || (kind === 'wire' && (!this.spec.duct || -vn > 2)))) this.crash(kind, Math.max(-vn, vt));
    }
  }

  // After a knock it could fly on from: true once it lies still. Right way up it's ready at once; if not, turtle mode.
  get canGoOn() { const c = this.crashed; return !c || (c.how === 'hit' && c.kind !== 'water' && c.kind !== 'wire' && c.speed <= this.spec.crash * 2.6); }

  // Set on its feet where it lies, nose the same way
  standUp(world) {
    const { used, flightT, cell } = this;
    this.reset(this.p[0], this.p[1] + 0.12, this.p[2], (Math.atan2(-this.back[0], this.back[2]) * 180) / Math.PI);
    for (let i = 0; i < 700; i++) this.step(world);
    Object.assign(this, { used, flightT, cell, hit: null });
  }

  // Another quad's place: in the air it flies on as that one did, else it stands where that one lies. False: it can only be looked at there
  takeOver(old, world) {
    for (const k of ['p', 'q', 'v', 'w', 'n']) this[k] = [...old[k]];
    this.updateBasis();
    if (old.armed) { this.armed = true; return true; }
    if (old.canGoOn) { this.standUp(world); return true; }
    this.reset(old.p[0], old.p[1] + 0.12, old.p[2], (Math.atan2(-old.back[0], old.back[2]) * 180) / Math.PI);
    return false;
  }

  pickUp() {
    const c = this.crashed;
    if (!c || !this.canGoOn) return false;
    if (this.turtle) return true;
    if (this.speed > 0.4 || Math.hypot(...this.w) > 1.5) return true;
    if (this.up[1] > 0.6) this.crashed = null; else this.turtle = true;
    return true;
  }

  crash(kind, speed, how = 'hit') {
    this.crashed = { kind, speed, how };
    this.armed = false;
  }
}
