// Ground and obstacle clamping for Watch line paths.
// Samples a path at ~1 m intervals and lifts any point that dips too close to terrain
// or obstacles (keeping flown-through gates as hard anchors and never pushing under-arch
// samples into a DECK slab), smoothing the lift as an upper envelope without steps.

export function sampleCurveAtStep(getPointAt, length, stepM = 1) {
  const count = Math.max(2, Math.ceil(Math.max(0, length) / Math.max(0.1, stepM)));
  const out = new Array(count + 1);
  for (let i = 0; i <= count; i++) {
    const p = getPointAt(i / count);
    out[i] = { x: p.x, y: p.y, z: p.z };
  }
  return out;
}

export function findDeckBottom(topAt, x, z, yLow, yHigh, gEps) {
  let lo = yLow;
  let hi = yHigh;
  for (let k = 0; k < 14; k++) {
    const mid = (lo + hi) * 0.5;
    const t = topAt(x, z, mid);
    if (!Number.isFinite(t) || t <= gEps) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function clampLinePoints(samples, {
  groundAt,
  topAt,
  gates = [],
  groundClear = 1.5,
  obstacleClear = 2.0,
  deckClear = 1.5,
  gateRadius = 3.0,
  maxSlope = 0.7,
  stepM = 1.0,
  smoothPasses,
} = {}) {
  const passes = smoothPasses ?? Math.max(1, Math.round(12 / Math.max(0.05, stepM * stepM)));
  const n = samples?.length || 0;
  if (!n) return [];

  const gateList = gates.map((g) => g.centre || g);
  const gateR2 = gateRadius * gateRadius;
  const nearGate = new Uint8Array(n);
  const req = new Float64Array(n);
  const maxLift = new Float64Array(n);
  maxLift.fill(Infinity);
  let anyLift = false;

  for (let i = 0; i < n; i++) {
    const p = samples[i];
    const g = groundAt ? groundAt(p.x, p.z) : -Infinity;
    const gEps = Number.isFinite(g) ? g + 0.01 : -Infinity;
    let minY = Number.isFinite(g) ? g + groundClear : -Infinity;

    for (let j = 0; j < gateList.length; j++) {
      const gt = gateList[j];
      const dx = p.x - gt.x;
      const dz = p.z - gt.z;
      const dy = gt.y != null ? p.y - gt.y : 0;
      if (dx * dx + dy * dy + dz * dz <= gateR2) {
        nearGate[i] = 1;
        break;
      }
    }

    if (nearGate[i]) {
      // Gates are hard anchors: only enforce ground clearance, never carry obstacle lift into the hoop
      const need = minY > p.y ? minY - p.y : 0;
      req[i] = need;
      maxLift[i] = need;
      if (need > 0) anyLift = true;
      continue;
    }

    if (topAt) {
      const topHere = topAt(p.x, p.z, p.y);
      const topFull = topAt(p.x, p.z, Infinity);
      const hasFullObs = Number.isFinite(topFull) && topFull > gEps;
      const underDeck = hasFullObs && (!Number.isFinite(topHere) || topHere <= gEps);

      if (underDeck) {
        const deckBot = findDeckBottom(topAt, p.x, p.z, p.y, topFull, gEps);
        const ceiling = deckBot - deckClear;
        if (minY <= ceiling) {
          // Safe room under the deck: keep any lift capped below the deck underside
          const need = minY > p.y ? minY - p.y : 0;
          req[i] = need;
          maxLift[i] = Math.max(need, ceiling - p.y);
          if (need > 0) anyLift = true;
          continue;
        }
        // Not enough room to clear both ground and deck underside: climb over deck top + obstacleClear
        const overDeck = topFull + obstacleClear;
        if (overDeck > minY) minY = overDeck;
      } else if (Number.isFinite(topHere) && topHere > gEps) {
        // topAt returns ground when there is no obstacle; only apply obstacle clearance above ground
        const obsMin = topHere + obstacleClear;
        if (obsMin > minY) minY = obsMin;
      }
    }

    if (minY > p.y) {
      req[i] = minY - p.y;
      anyLift = true;
    }
  }

  if (!anyLift) {
    return samples.map((p) => ({ x: p.x, y: p.y, z: p.z }));
  }

  const solveLift = () => {
    // 1) Forward + backward slope-limited upper envelope, clamped by hard anchors / under-deck ceilings
    let lift = Float64Array.from(req);
    if (maxSlope > 0) {
      for (let i = 1; i < n; i++) {
        const a = samples[i - 1], b = samples[i];
        const ds = Math.hypot(b.x - a.x, b.z - a.z) || Math.abs(b.y - a.y) || 1;
        const carry = lift[i - 1] - maxSlope * ds;
        if (carry > lift[i]) lift[i] = carry < maxLift[i] ? carry : maxLift[i];
      }
      for (let i = n - 2; i >= 0; i--) {
        const a = samples[i], b = samples[i + 1];
        const ds = Math.hypot(b.x - a.x, b.z - a.z) || Math.abs(b.y - a.y) || 1;
        const carry = lift[i + 1] - maxSlope * ds;
        if (carry > lift[i]) lift[i] = carry < maxLift[i] ? carry : maxLift[i];
      }
    }

    // 2) Iterative upper-envelope smoothing to round corners without violating [req[i], maxLift[i]]
    let next = new Float64Array(n);
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < n; i++) {
        const prev = lift[i > 0 ? i - 1 : 0];
        const curr = lift[i];
        const succ = lift[i + 1 < n ? i + 1 : n - 1];
        const avg = 0.25 * prev + 0.5 * curr + 0.25 * succ;
        let v = avg > req[i] ? avg : req[i];
        if (v > maxLift[i]) v = maxLift[i];
        next[i] = v;
      }
      const tmp = lift;
      lift = next;
      next = tmp;
    }
    return lift;
  };

  let lift = solveLift();

  // 3) Post-lift re-check at the lifted height so no sample ever lands inside a DECK slab
  if (topAt) {
    for (let iter = 0; iter < 2; iter++) {
      let changed = false;
      for (let i = 0; i < n; i++) {
        if (nearGate[i]) continue;
        const p = samples[i];
        const yNew = p.y + lift[i];
        const g = groundAt ? groundAt(p.x, p.z) : -Infinity;
        const gEps = Number.isFinite(g) ? g + 0.01 : -Infinity;
        const topNew = topAt(p.x, p.z, yNew);
        if (Number.isFinite(topNew) && topNew > gEps && yNew < topNew + obstacleClear - 1e-6) {
          const need = topNew + obstacleClear - p.y;
          if (need > req[i]) {
            req[i] = need;
            maxLift[i] = Infinity;
            changed = true;
          }
        }
      }
      if (!changed) break;
      lift = solveLift();
    }
  }

  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = samples[i];
    out[i] = { x: p.x, y: p.y + lift[i], z: p.z };
  }
  return out;
}
