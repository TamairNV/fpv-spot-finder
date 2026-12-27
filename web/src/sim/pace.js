// Keeping up on a slow machine: gives up the thing that costs most for the part that's slow, one step at a time, and takes
// it back once there's room again. Pure: flysim.js does what `level` says.

export const LATE = 0.024;             // a frame longer than this is a late one (under ~42 a second)
const FINE = 0.0185;                   // on a 60 Hz screen: nothing missed
const GIVE_UP = 0.6;                   // this share of late frames, over about a second, and something has to go
const DULL = 1.25;                     // never really late but always behind: frames this much longer than the screen's own, over some 4 seconds
const REST = 20;                       // seconds without a hitch before trying one step back up
// The processor is the slow part: fewer things to draw. The graphics card is: fewer pixels first. How far the country goes on
// hardly shows; lighter trees do, close to.
const ORDER = { cpu: ['near', 'grass', 'trees', 'pixels', 'pixels', 'pixels'], gpu: ['pixels', 'near', 'pixels', 'grass', 'trees', 'pixels'] };
const ALL = { trees: true, near: true, grass: true, pixels: true };

export class Pace {
  level = { trees: 0, near: 0, grass: 0, pixels: 0 };
  taken = [];                          // steps given up, last one last
  shut = new Set();                    // steps that failed to come back: not tried again at this place
  late = 0; busy = 0; seen = 0; good = 0; trial = null;
  cap = 0; tried = null;               // gauge(): the slowest the screen itself goes; what was tried
  tick = 1 / 60; mean = 0; known = 0;  // the screen's own frame, as near as it shows; the average one here

  /** Another place: what didn't fit there may fit here */
  moved() { this.shut.clear(); this.trial = null; this.late = this.busy = this.seen = this.good = this.mean = this.known = this.cap = 0; this.tried = null; }

  /** dt: since the last picture, s; work: what our own code took of it, s; can: the steps that make a difference right now.
   *  True when level changed */
  frame(dt, work, can = ALL) {
    if (!(dt > 0) || dt > 1) return false;      // a hidden page: says nothing about the machine
    const over = Math.max(LATE, this.cap * 1.25);
    this.late = this.late * 0.98 + (dt > over ? 0.02 : 0);
    this.busy = this.busy * 0.98 + Math.min(1, work / dt) * 0.02;
    this.seen = this.seen * 0.98 + 0.02;           // how much of an average that is yet
    this.good = dt > over ? Math.max(0, this.good - 1) : dt <= Math.max(FINE, this.cap * 1.1) ? this.good + dt : this.good + dt / 2;
    if (this.trial && can[this.trial.step] && (this.trial.left -= dt) <= 0) this.trial = null;
    this.tick = Math.max(1 / 61, Math.min(dt, this.tick + 0.0001));
    const slow = Math.min(dt, 0.05);               // one hiccup isn't a slow machine
    this.mean = this.mean * 0.995 + slow * 0.005; this.known = this.known * 0.995 + 0.005;
    if (this.late >= GIVE_UP || (this.known > 0.65 && this.mean > DULL * this.tick * this.known)) return this.down(can);
    if (this.good >= REST && !this.trial) return this.up(can);
    return false;
  }

  /** Behind the loading screen: a few frames of the real picture, [[dt, work], ...] in s. True when something had to go: measure again */
  gauge(frames, can = ALL) {
    const mid = (k) => frames.map((f) => f[k]).sort((a, b) => a - b)[frames.length >> 1], dt = mid(0);
    if (!(dt > Math.max(FINE, this.cap) * 1.15) || dt > 1) return false;
    this.seen = 1; this.busy = Math.min(1, mid(1) / dt);
    const t = (this.tried ||= { dt, n: 0 });
    if (this.down(can)) { t.n++; return true; }
    if (!t.n || dt < 0.95 * t.dt || Math.abs(dt - 1 / 30) > 0.0015 || this.busy > 0.8) return false;
    // everything given up and not a hair faster, at 30 a second sharp: the screen itself is held to that, to save power
    for (; t.n > 0; t.n--) this.level[this.taken.pop()]--;
    this.cap = dt;
    return true;
  }

  down(can) {
    this.late = this.good = this.mean = this.known = 0;
    const t = this.trial;
    if (t && can[t.step]) { this.trial = null; this.shut.add(t.key); return this.take(t.step); }
    const n = {}, step = ORDER[this.busy > 0.6 * this.seen ? 'cpu' : 'gpu'].find((s) => { n[s] = (n[s] || 0) + 1; return can[s] && this.level[s] < n[s]; });
    return step ? this.take(step) : false;
  }

  take(step) { this.level[step]++; this.taken.push(step); return true; }

  up(can) {
    this.good = 0;
    const key = (s) => `${s}${this.level[s]}`, i = this.taken.findLastIndex((s) => can[s] && !this.shut.has(key(s)));
    if (i < 0) return false;
    const [step] = this.taken.splice(i, 1);
    this.trial = { step, key: key(step), left: REST };
    this.level[step]--;
    return true;
  }

  /** The pilot asked for it by hand */
  giveBack(step) { this.level[step] = 0; this.taken = this.taken.filter((s) => s !== step); if (this.trial?.step === step) this.trial = null; }
}
