// A first flight, for somebody who has never flown: five small things, one after the other, with what to press. Pure.
const TURN = Math.PI * 0.95, wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
export const STEPS = ['climb', 'hover', 'turn', 'go', 'land'];
export const THERE = 7, HOME = 12;          // metres from the light that count as there

export class Lesson {
  at = 0; got = 0; yaw = null; gone = 0; going = false; done = false;
  /** From the ground again, still at the same step (a landing starts with the flight out) */
  again() { this.got = 0; this.gone = 0; this.yaw = null; this.going = false; if (this.done) { this.done = false; this.at = 0; } if (STEPS[this.at] === 'land') this.at--; }
  get step() { return STEPS[this.at]; }

  /** s: { h: metres above the ground, speed, yaw, off: metres to the light or home, down: standing on the ground }. 'next', 'done' or null */
  tick(s, dt) {
    if (this.done) return null;
    if (!s.down) this.going = true;
    const held = (ok, wait) => { this.got = ok ? Math.min(1, this.got + dt / wait) : Math.max(0, this.got - dt * 2 / wait); return this.got >= 1; };
    let ok = false;
    if (this.step === 'climb') { this.got = Math.max(0, Math.min(1, s.h / 3)); ok = s.h >= 3; }
    else if (this.step === 'hover') ok = held(!s.down && s.h > 1 && s.speed < 1.5, 2);
    else if (this.step === 'turn') {
      if (this.yaw !== null && !s.down) this.gone += wrap(s.yaw - this.yaw);
      this.yaw = s.yaw; this.got = Math.min(1, Math.abs(this.gone) / TURN); ok = this.got >= 1;
    } else if (this.step === 'go') { this.from = Math.max(this.from || 0, s.off); this.got = Math.max(0, 1 - Math.max(0, s.off - THERE) / Math.max(1, this.from - THERE)); ok = s.off < THERE; }
    else ok = held(s.down && s.off < HOME, 0.5);
    if (!ok) return null;
    this.got = 0;
    if (++this.at < STEPS.length) return 'next';
    this.at = STEPS.length - 1; this.done = true;
    return 'done';
  }
}

/** What to do and how. stick(name): 'left' or 'right' for throttle, yaw, pitch; null on the keyboard. far: metres to the light; turn: which
 *  way it lies, radians, right of the nose is more than 0 */
export function lessonText(step, stick, far, turn = 0) {
  const s = stick && ((k) => `${stick(k)} stick`), m = `${Math.max(1, Math.round(far))} m`;
  const right = turn > 0, look = `It\u2019s ${Math.abs(turn) > 2.3 ? 'behind you' : `on your ${right ? 'right' : 'left'}`}: ${s ? `${s('yaw')} to the ${right ? 'right' : 'left'}` : `hold ${right ? 'D' : 'A'}`}`, aside = Math.abs(turn) > 0.45;
  const on = s ? `Straight ahead: ${s('pitch')} forward a little` : 'Straight ahead: hold \u2191';
  return {
    climb: ['Climb to 3 metres', s ? `Ease the ${s('throttle')} up` : 'Hold W'],
    hover: ['Hold still', s ? `Keep the height with small moves of the ${s('throttle')}, and leave the other one alone` : 'Let go of every key: it levels and stays where it is'],
    turn: ['Turn half way round', s ? `Push the ${s('yaw')} to one side and keep it there` : 'Hold A or D'],
    go: [`Fly to the light, ${m}`, aside ? look : on],
    land: [far > HOME ? `Back to the light at take-off, ${m}` : 'Now land', far > HOME ? (aside ? look : on) : s ? `Ease the ${s('throttle')} down` : 'Hold S until it stands'],
  }[step];
}

/** Somewhere open to fly to: clear(x, z) -> is the way there free? heading in degrees, 0 = north; [x, z] or null */
export function openWay(home, heading, clear, far = 42) {
  for (const d of [far, 30]) for (const turn of [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180]) {
    const a = ((heading + turn) * Math.PI) / 180, dx = Math.sin(a), dz = -Math.cos(a);
    let free = true;
    for (let s = 4; s <= d + 4 && free; s += 2) free = clear(home[0] + dx * s, home[1] + dz * s);
    if (free) return [home[0] + dx * d, home[1] + dz * d];
  }
  return null;
}
