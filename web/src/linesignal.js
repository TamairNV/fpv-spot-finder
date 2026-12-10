// Video link margin along a Watch line: the pilot stands at take-off (eye height 1.7 m) and the quad
// flies the flight path. One station every <= 2 m of path; each uses the same link model and the same
// terrain/obstacle/foliage sampling as the Signal planner (signal.js). Pure, no THREE, no DOM.
// The work can run in small slices (marginJob + runJob) so it never blocks a frame.
import { linkMargin, zoneOf, pathSamples } from './signal.js';

export const LINE_SIG_STEP = 2; // metres of path between stations
export const PILOT_EYE = 1.7;
export const SLICE_MS = 6;
export const MAX_PER_SLICE = 48;

const defaultNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// Arc-length stations along the flight path: s (metres) and 3D positions, evenly spaced, <= stepM apart.
export function stations(fp, stepM = LINE_SIG_STEP) {
  const L = fp?.totalLength || 0;
  if (!(L > 0) || typeof fp.sampleAtS !== 'function') return { s: new Float32Array(0), pts: [] };
  const count = Math.max(1, Math.ceil(L / Math.max(0.1, stepM)));
  const step = L / count;
  const s = new Float32Array(count + 1);
  const pts = new Array(count + 1);
  const out = { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } };
  for (let k = 0; k <= count; k++) {
    const sk = k === count ? L : k * step;
    fp.sampleAtS(sk, out);
    s[k] = sk;
    pts[k] = { x: out.position.x, y: out.position.y, z: out.position.z };
  }
  return { s, pts };
}

// Bearing (deg clockwise from north) from the pilot to the middle of the line: which way to face.
export function facingLine(pilot, pts) {
  if (!pts?.length) return 0;
  let cx = 0, cz = 0;
  for (const p of pts) { cx += p.x; cz += p.z; }
  cx = cx / pts.length - pilot.x;
  cz = cz / pts.length - pilot.z;
  if (Math.hypot(cx, cz) < 0.5) return 0;
  return ((Math.atan2(cx, -cz) * 180) / Math.PI + 360) % 360;
}

// pilot: { x, z, y?, heading? }; y defaults to ground + eye height, heading to facing the line.
function pilotPos(pilot, env, pts) {
  const y = Number.isFinite(pilot.y) ? pilot.y : (env?.groundAt?.(pilot.x, pilot.z) ?? 0) + PILOT_EYE;
  const heading = Number.isFinite(pilot.heading) ? pilot.heading : facingLine(pilot, pts);
  return { x: pilot.x, z: pilot.z, y, heading };
}

// A resumable job: step(budgetMs) computes at most `maxPerSlice` stations (and stops early once
// budgetMs has passed), so the caller can spread it over idle time. margins fill in station order.
export function marginJob(fp, pilot, settings, env, { stepM = LINE_SIG_STEP, maxPerSlice = MAX_PER_SLICE, now = defaultNow } = {}) {
  const { s, pts } = stations(fp, stepM);
  const count = pts.length;
  const margins = new Float32Array(count);
  const from = pilotPos(pilot, env, pts);
  let k = 0;
  return {
    s,
    margins,
    pilot: from,
    get count() { return count; },
    get done() { return k >= count; },
    get next() { return k; },
    step(budgetMs = SLICE_MS) {
      const t0 = now();
      let n = 0;
      while (k < count && n < maxPerSlice) {
        const p = pts[k];
        margins[k] = linkMargin(settings, from, p, pathSamples(env, from, p.x, p.z)).margin;
        k++;
        n++;
        if (now() - t0 >= budgetMs) break;
      }
      return n;
    },
  };
}

// Margin (dB) at every station along the path, computed in one go.
export function marginsAlong(fp, pilot, settings, env, opts = {}) {
  const job = marginJob(fp, pilot, settings, env, opts);
  while (!job.done) job.step(Infinity);
  return job.margins;
}

export function zonesOf(margins) {
  const z = new Uint8Array(margins.length);
  for (let i = 0; i < margins.length; i++) z[i] = zoneOf(margins[i]);
  return z;
}

// Merge runs of equal zones into [{ s0, s1, zone }]; boundaries sit half-way between stations so the
// runs tile s[0]..s[last] with no gaps.
export function zonesToRuns(zones, s) {
  const n = Math.min(zones?.length || 0, s?.length || 0);
  const runs = [];
  if (!n) return runs;
  let start = s[0];
  for (let i = 1; i <= n; i++) {
    if (i < n && zones[i] === zones[i - 1]) continue;
    const end = i < n ? (s[i - 1] + s[i]) / 2 : s[n - 1];
    runs.push({ s0: start, s1: end, zone: zones[i - 1] });
    start = end;
  }
  return runs;
}

// Worst zone (0 green, 1 amber, 2 red) the runs reach inside [s0, s1]; -1 when nothing overlaps.
export function worstZoneIn(runs, s0, s1) {
  let worst = -1;
  for (const r of runs || []) {
    if (r.s1 < s0 || r.s0 > s1) continue;
    if (r.zone > worst) worst = r.zone;
  }
  return worst;
}

// Drive a marginJob through idle slices of <= sliceMs. schedule(fn) defaults to requestIdleCallback
// (setTimeout fallback); fn may receive an IdleDeadline. Returns { promise, cancel }.
export function runJob(job, { sliceMs = SLICE_MS, schedule = defaultSchedule } = {}) {
  let cancelled = false;
  let resolveFn;
  const promise = new Promise((resolve) => { resolveFn = resolve; });
  const tick = (deadline) => {
    if (cancelled) return;
    if (job.done) { resolveFn(job); return; }
    let budget = sliceMs;
    if (deadline && typeof deadline.timeRemaining === 'function') {
      const left = deadline.timeRemaining();
      if (left <= 0 && !deadline.didTimeout) {
        schedule(tick);
        return;
      }
      budget = left > 0 ? Math.min(sliceMs, left) : Math.min(sliceMs, 1);
    }
    job.step(budget);
    if (job.done) resolveFn(job);
    else schedule(tick);
  };
  schedule(tick);
  return {
    promise,
    cancel() { cancelled = true; },
  };
}

function defaultSchedule(fn) {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(fn, { timeout: 250 });
  else setTimeout(fn, 0);
}
