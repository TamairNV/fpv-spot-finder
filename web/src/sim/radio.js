// Radios and gamepads as sticks. EdgeTX/OpenTX radios (Jumper Bumblebee and friends) show up as a USB joystick
// with CH1-8 on axes 0-7 and CH9-32 as buttons, so most of the time one look at the resting sticks is enough to
// guess the layout; otherwise four stick moves teach it. Pure: works on { id, axes, buttons, mapping } snapshots.

export const STICKS = ['throttle', 'yaw', 'pitch', 'roll'];
export const SWITCHES = ['arm', 'mode', 'reset'];
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const RADIO_ID = /1209.{0,12}4f54|edgetx|opentx|jumper|bumbleb|radiomaster|taranis|frsky|betafpv|tbs|tango|t-?lite|joystick/i;
export const isRadio = (id) => RADIO_ID.test(id || '');

// "Jumper Bumblebe Joystick (STMicroelectronics ... Vendor: 1209 Product: 4f54)" -> "Jumper Bumblebee"
export function radioName(id = '') {
  if (/bumbleb/i.test(id)) return 'Jumper Bumblebee';
  const s = id.replace(/\(.*$/, '').replace(/^[0-9a-f]{4}-[0-9a-f]{4}-/i, '').replace(/\b(joystick|gamepad|usb|hid)\b/gi, '').replace(/\s+/g, ' ').trim();
  if (s) return s;
  return /1209.{0,12}4f54/i.test(id) ? 'EdgeTX radio' : 'Controller';
}

// One entry per kind of device: browsers word the id differently, the USB numbers stay the same
export function radioKey(id = '') {
  const m = /(?:vendor:?\s*)?([0-9a-f]{4})\D{1,12}?(?:product:?\s*)?([0-9a-f]{4})/i.exec(id.replace(/^.*?(?=vendor|\b[0-9a-f]{4}-[0-9a-f]{4})/i, ''));
  return `${m ? `${m[1]}:${m[2]}`.toLowerCase() : 'x'}|${radioName(id).toLowerCase()}`;
}

export function pickPad(pads) {
  const live = [...(pads || [])].filter((p) => p && p.connected !== false && p.axes?.length >= 4);
  return live.find((p) => isRadio(p.id) && p.mapping !== 'standard') || live.find((p) => p.mapping !== 'standard') || live[0] || null;
}

const centred = (a, sign = 1) => ({ a, lo: -sign, mid: 0, hi: sign });
const fromLow = (a, sign = 1) => ({ a, lo: -sign, hi: sign });

/**
 * The likely layout from the resting sticks (throttle down, the rest centred), or null.
 * EdgeTX's channel order is a setting: AETR and TAER are what people fly. Always shown for a yes/no.
 */
export function guessMap(pad) {
  if (!pad || pad.axes.length < 4 || pad.mapping === 'standard') return null;
  const rest = [0, 1, 2, 3].map((i) => pad.axes[i]);
  const low = rest.map((v, i) => [v, i]).filter(([v]) => v < -0.85).map(([, i]) => i);
  if (low.length !== 1 || rest.some((v, i) => i !== low[0] && Math.abs(v) > 0.2)) return null;
  const order = { 2: ['roll', 'pitch', 'throttle', 'yaw'], 0: ['throttle', 'roll', 'pitch', 'yaw'] }[low[0]];
  if (!order) return null;
  const map = { sticks: {}, switches: {} };
  order.forEach((s, i) => { map.sticks[s] = s === 'throttle' ? fromLow(i) : centred(i); });
  return map;
}

// Xbox / PlayStation pads: sprung sticks, so the left one asks for climb and the quad holds its height
export const PAD_MAP = {
  sprung: true,
  sticks: { throttle: centred(1, -1), yaw: centred(0), pitch: centred(3, -1), roll: centred(2) },
  switches: { reset: { b: 3, on: 1 } },
};

const span = (v, from, to) => (Math.abs(to - from) < 0.05 ? 0 : (v - from) / (to - from));

// -> { throttle 0..1 (or -1..1 when sprung), yaw, pitch, roll -1..1 }
export function readSticks(map, pad, dead = 0.008) {
  const out = { throttle: 0, yaw: 0, pitch: 0, roll: 0 };
  for (const s of STICKS) {
    const m = map.sticks[s];
    if (!m) continue;
    const v = pad.axes[m.a] ?? 0;
    if (m.mid == null) { out[s] = clamp(span(v, m.lo, m.hi), 0, 1); continue; }
    const up = (v - m.mid) * (m.hi - m.mid) >= 0;
    const x = up ? span(v, m.mid, m.hi) : -span(v, m.mid, m.lo);
    const d = map.sprung ? 0.08 : dead;
    out[s] = Math.abs(x) < d ? 0 : clamp((x - Math.sign(x) * d) / (1 - d), -1, 1);
  }
  if (map.swap) [out.yaw, out.roll] = [out.roll, out.yaw];      // yaw and roll on each other's stick
  return out;
}

// Sticks that travel further than set-up saw widen the range, so nobody has to "wiggle to the corners".
// Returns true when something changed (save it).
export function widen(map, pad) {
  let changed = false;
  for (const s of STICKS) {
    const m = map.sticks[s], v = pad.axes[m?.a];
    if (!m || !Number.isFinite(v) || Math.abs(v) > 1.05) continue;
    const dir = Math.sign(m.hi - m.lo) || 1;
    if ((v - m.hi) * dir > 0.01) { m.hi = v; changed = true; }
    if ((v - m.lo) * dir < -0.01) { m.lo = v; changed = true; }
  }
  return changed;
}

export const switchOn = (sw, pad) => {
  if (!sw || !pad) return false;
  if (sw.b != null) return Boolean(pad.buttons[sw.b]?.pressed ?? pad.buttons[sw.b]) === Boolean(sw.on);
  const v = pad.axes[sw.a] ?? 0;
  return sw.on > 0 ? v > sw.at : v < sw.at;
};

// Waits for one switch or button to move, away from the stick axes. feed() -> the switch, once it moved.
export class SwitchFinder {
  constructor(map, pad) {
    this.taken = new Set(STICKS.map((s) => map.sticks[s]?.a));
    this.axes = [...pad.axes];
    this.now = [...pad.axes];
    this.still = 0;
    this.buttons = pad.buttons.map((b) => Boolean(b?.pressed ?? b));
  }

  // dt: the switch has to stay put a moment, or a three-way one would be caught passing its middle
  feed(pad, dt = 1 / 60) {
    const moving = pad.axes.some((v, i) => Math.abs(v - (this.now[i] ?? 0)) > 0.02);
    this.now = [...pad.axes];
    this.still = moving ? 0 : this.still + dt;
    for (let i = 0; i < pad.buttons.length; i++) {
      const on = Boolean(pad.buttons[i]?.pressed ?? pad.buttons[i]);
      if (on !== Boolean(this.buttons[i])) return { b: i, on: on ? 1 : 0 };
    }
    for (let i = 0; i < pad.axes.length; i++) {
      if (this.taken.has(i)) continue;
      const d = pad.axes[i] - (this.axes[i] ?? 0);
      if (Math.abs(d) > 0.6 && this.still > 0.15) return { a: i, on: Math.sign(d), at: this.axes[i] + d * 0.6 };
    }
    return null;
  }
}

/**
 * Guided set-up: rest, then throttle up, yaw right, nose down, roll right. Each step moves on by itself.
 * feed(pad, dt) -> the step now showing; `done` with `map` at the end.
 */
export class Teacher {
  constructor() {
    this.steps = ['rest', ...STICKS];
    this.i = 0;
    this.map = { sticks: {}, switches: {} };
    this.hold = 0;
    this.last = null;
    this.rest = null;
    this.peak = null;
    this.wait = false;      // the move was seen; the stick has to come back before the next one
    this.done = false;
  }

  get step() { return this.steps[this.i]; }

  feed(pad, dt) {
    if (this.done) return null;
    const ax = [...pad.axes];
    if (!this.last || this.last.length !== ax.length) this.last = ax;
    const moving = ax.some((v, i) => Math.abs(v - this.last[i]) > 0.02);
    if (moving) this.last = ax;                       // only on real movement: a slow drift still adds up to one
    this.hold = moving ? 0 : this.hold + dt;
    if (this.step === 'rest') {
      if (this.hold > 0.6) { this.rest = ax; this.next(); }
      return this.step;
    }
    const used = new Set(Object.values(this.map.sticks).map((m) => m.a));
    if (this.wait?.down) {                             // throttle: the bottom is learned too, it wasn't always down to start
      const { a, hi } = this.wait;
      if (Math.abs(ax[a] - hi) > 1.2 && this.hold > 0.18) {
        this.map.sticks.throttle = { a, lo: ax[a], hi };
        this.wait = false;
        this.next();
      }
      return this.step;
    }
    if (this.wait) {
      if (Math.abs(ax[this.wait.a] - this.rest[this.wait.a]) < 0.25) { this.wait = false; this.next(); }
      return this.step;
    }
    let best = -1, far = 0.45;
    ax.forEach((v, i) => {
      if (used.has(i) || i >= 8) return;
      const d = Math.abs(v - this.rest[i]);
      if (d > far) { far = d; best = i; }
    });
    if (best < 0) { this.peak = null; return this.step; }
    if (!this.peak || this.peak.a !== best) this.peak = { a: best, v: ax[best] };
    if (Math.abs(ax[best] - this.rest[best]) > Math.abs(this.peak.v - this.rest[best])) this.peak.v = ax[best];
    if (this.hold < 0.18) return this.step;           // held at the end for a moment
    const { a, v } = this.peak, r = this.rest[a];
    if (this.step === 'throttle') {
      this.map.sticks.throttle = { a, lo: r, hi: v };
      this.wait = { a, hi: v, down: true };
    } else {
      this.map.sticks[this.step] = { a, lo: 2 * r - v, mid: r, hi: v };
      this.wait = { a };
    }
    return this.step;
  }

  next() {
    this.i++;
    this.hold = 0;
    this.peak = null;
    if (this.i >= this.steps.length) this.done = true;
  }
}

export function validMap(m) {
  if (!m || typeof m !== 'object' || !m.sticks) return false;
  const used = new Set();
  for (const s of STICKS) {
    const k = m.sticks[s];
    if (!k || !Number.isInteger(k.a) || k.a < 0 || used.has(k.a) || !Number.isFinite(k.lo) || !Number.isFinite(k.hi)) return false;
    if (s !== 'throttle' && !Number.isFinite(k.mid)) return false;
    used.add(k.a);
  }
  return true;
}
