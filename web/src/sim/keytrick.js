// A flip or a roll for somebody on the keyboard, where the quad levels itself: a hop, once round, level again. Pure.
export const ROOM_M = 3.5;          // metres above the ground it needs

export class KeyTrick {
  /** axis: 'roll' | 'pitch'; dir: 1 or -1, as the stick */
  constructor(axis, dir) { this.axis = axis; this.dir = dir; this.k = axis === 'roll' ? 2 : 0; this.t = 0; this.turned = 0; this.round = false; }

  /** Puts its own sticks in cmd, once a frame. True when it's over. q: a Quad */
  step(q, cmd, dt) {
    this.t += dt;
    if (q.crashed || !q.armed || this.t > 2.4) { q.mode = 'angle'; return true; }
    if (!this.round) {                         // up first, or it ends lower than it started
      Object.assign(cmd, { roll: 0, pitch: 0, yaw: 0, throttle: 0, climb: 7 });
      q.mode = 'angle';
      this.round = this.t > 0.7 || (q.v[1] > 4.5 && q.up[1] > 0.96);
      return false;
    }
    const rate = Math.abs(q.w[this.k]);
    this.turned += rate * dt;
    if (this.turned > 2 * Math.PI - 0.12 - rate * 0.035) { q.mode = 'angle'; return true; }
    Object.assign(cmd, { roll: 0, pitch: 0, yaw: 0, throttle: 0.12, climb: null });
    cmd[this.axis] = this.dir * 0.9;
    q.mode = 'acro';
    return false;
  }
}
