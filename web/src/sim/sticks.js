// Where the sticks were, moment by moment. The browser hands over the radio's position when asked; asking only once a
// frame gives the quad a staircase to follow, and one tuned this tight would twitch at every step. So it's asked every
// few milliseconds, and the physics reads back the exact moment it's working out. Pure.
const KEEP = 64;

export class StickTrace {
  constructor() { this.clear(); }

  clear() { this.s = []; this.gap = 4; this.moved = 0; }

  push(t, sticks) {
    const l = this.s[this.s.length - 1];
    if (l && t <= l.t) return;
    if (l && (l.roll !== sticks.roll || l.pitch !== sticks.pitch || l.yaw !== sticks.yaw || l.throttle !== sticks.throttle)) {
      // how often news really arrives, while the sticks are moving
      if (this.moved && t - this.moved < 60) this.gap += (t - this.moved - this.gap) * 0.1;
      this.moved = t;
    } else if (l && this.s.length > 1 && this.s[this.s.length - 2].same) {
      l.t = t;                        // still nothing new: stretch the last one
      return;
    }
    const same = Boolean(l) && this.moved !== t;
    if (same) l.same = true;
    this.s.push({ t, roll: sticks.roll, pitch: sticks.pitch, yaw: sticks.yaw, throttle: sticks.throttle, same: false });
    if (this.s.length > KEEP) this.s.shift();
  }

  // Smoothing the quad should use: hardly any for a quick link, about half the gap for a slow one
  get smooth() { return Math.min(0.012, Math.max(0.003, this.gap * 0.0006)); }

  at(t, out) {
    const { s } = this;
    if (!s.length) return false;
    let i = s.length - 1;
    while (i > 0 && s[i - 1].t >= t) i--;
    const b = s[i], a = s[i - 1];
    const f = a && b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 1;
    for (const k of ['roll', 'pitch', 'yaw', 'throttle']) out[k] = a ? a[k] + (b[k] - a[k]) * f : b[k];
    return true;
  }
}
