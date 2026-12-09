// Pure flight path smoother, curvature/speed-profile solver, and time-parameterised sampler
// for Watch line (zero THREE imports, plain {x,y,z} vectors).

import { quadAttitude } from './linemotion.js';
import { clampLinePoints } from './lineclamp.js';
import {
  FLIGHT_PROFILES,
  getProfile,
  clamp,
  vecNorm,
  vecDot,
  vecCross,
  orthoAttitude,
  attToQuat,
  slerpAtt,
  gapSpinAttitude,
} from './tricks.js';

export { FLIGHT_PROFILES, getProfile };

const dist3 = (a, b) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);

function lerp3(a, b, f) {
  return {
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    z: a.z + (b.z - a.z) * f,
  };
}

function dedupPoints(rawPts) {
  const out = [];
  const idxMap = new Int32Array(rawPts.length);
  for (let i = 0; i < rawPts.length; i++) {
    const p = rawPts[i];
    if (out.length === 0) {
      idxMap[i] = 0;
      out.push({ ...p, srcIdx: 0 });
      continue;
    }
    const prev = out[out.length - 1];
    if (dist3(prev, p) < 0.05) {
      // Preserve locked/gate/trick properties if merging coincident waypoints
      if ((p.locked || p.gate || p.att) && !prev.locked && !prev.gate) {
        out[out.length - 1] = { ...p, srcIdx: out.length - 1 };
      }
      idxMap[i] = out.length - 1;
      continue;
    }
    idxMap[i] = out.length;
    out.push({ ...p, srcIdx: out.length });
  }
  return { points: out, idxMap };
}

// For isolated locked pass-through points (e.g. v1 single-point gaps/arches that lack a straight
// corridor) where the polyline bends sharply, insert short tangent approach/exit handles so
// filletPolyline rounds the turn smoothly while still passing exactly through the anchor.
function expandIsolatedLockedCorners(pts) {
  const n = pts.length;
  if (n < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < n - 1; i++) {
    const p = pts[i];
    const prev = pts[i - 1];
    const next = pts[i + 1];
    const isIsolated =
      (p.locked || p.gate) &&
      p.gapGroup == null &&
      !p.att &&
      !p.smoothCurve &&
      !prev.att &&
      !next.att;
    if (!isIsolated) {
      out.push(p);
      continue;
    }
    const lIn = dist3(prev, p);
    const lOut = dist3(p, next);
    if (lIn < 3 || lOut < 3) {
      out.push(p);
      continue;
    }
    const uIn = { x: (p.x - prev.x) / lIn, y: (p.y - prev.y) / lIn, z: (p.z - prev.z) / lIn };
    const uOut = { x: (next.x - p.x) / lOut, y: (next.y - p.y) / lOut, z: (next.z - p.z) / lOut };
    const theta = Math.acos(clamp(vecDot(uIn, uOut), -1, 1));
    if (theta < 0.12) {
      out.push(p);
      continue;
    }
    const T = vecNorm({ x: uIn.x + uOut.x, y: uIn.y + uOut.y, z: uIn.z + uOut.z });
    if (!T) {
      out.push(p);
      continue;
    }
    const d = Math.min(4.0, lIn * 0.35, lOut * 0.35);
    const sBase = p.srcIdx ?? i;
    out.push({
      x: p.x - T.x * d,
      y: p.y - T.y * d,
      z: p.z - T.z * d,
      tag: p.tag,
      moveIdx: p.moveIdx,
      trick: p.trick,
      srcIdx: sBase - 0.15,
    });
    out.push({ ...p, srcIdx: sBase });
    out.push({
      x: p.x + T.x * d,
      y: p.y + T.y * d,
      z: p.z + T.z * d,
      tag: p.tag,
      moveIdx: p.moveIdx,
      trick: p.trick,
      srcIdx: sBase + 0.15,
    });
  }
  out.push(pts[n - 1]);
  return out;
}

// When a sharp unlocked corner meets a short chord of a gentle unlocked curve (e.g. v1 radial
// orbit entry/exit onto a 12-gon), intersecting the incoming ray with the next curve chord lets
// the fillet fit r_min cleanly without cutting inside the convex curve.
function mergeShortCurveCorners(ptsIn, rTarget) {
  let pts = ptsIn;
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    const out = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const freeP =
        i > 0 &&
        i < n - 1 &&
        !p.locked &&
        !p.gate &&
        !p.smoothCurve &&
        !p.att &&
        !p.corridorEnd;
      if (!freeP) {
        out.push(p);
        continue;
      }
      const prev = out[out.length - 1];
      const next = pts[i + 1];
      const lIn = dist3(prev, p);
      const lOut = dist3(p, next);
      if (lIn < 0.3 || lOut < 0.3) {
        out.push(p);
        continue;
      }
      const uIn = { x: (p.x - prev.x) / lIn, y: (p.y - prev.y) / lIn, z: (p.z - prev.z) / lIn };
      const uOut = { x: (next.x - p.x) / lOut, y: (next.y - p.y) / lOut, z: (next.z - p.z) / lOut };
      const theta = Math.acos(clamp(vecDot(uIn, uOut), -1, 1));
      if (theta <= 0.45 || theta >= Math.PI - 0.35) {
        out.push(p);
        continue;
      }
      const tWant = rTarget * Math.tan(theta * 0.5);

      // Case 1: short outgoing segment into a gentle unlocked curve vertex next = pts[i + 1]
      if (
        tWant > lOut * 0.72 &&
        i + 2 < n &&
        !next.locked &&
        !next.gate &&
        !next.smoothCurve &&
        !next.att &&
        !next.corridorEnd &&
        Math.abs(p.y - next.y) < 0.5 &&
        Math.abs(pts[i + 2].y - next.y) < 0.5
      ) {
        const after = pts[i + 2];
        const lNext = dist3(next, after);
        if (lNext > 0.3) {
          const uNext = { x: (after.x - next.x) / lNext, y: (after.y - next.y) / lNext, z: (after.z - next.z) / lNext };
          const thetaNext = Math.acos(clamp(vecDot(uOut, uNext), -1, 1));
          if (thetaNext > 0.1 && thetaNext < 0.7) {
            const rx = next.x - p.x;
            const rz = next.z - p.z;
            const det = uIn.x * uNext.z - uIn.z * uNext.x;
            if (Math.abs(det) > 0.1) {
              const a = (rx * uNext.z - rz * uNext.x) / det;
              const b = (uIn.x * rz - uIn.z * rx) / det;
              const newLIn = lIn + a;
              const newLOut = lNext + b;
              const xX = p.x + a * uIn.x;
              const xZ = p.z + a * uIn.z;
              const jump = Math.hypot(xX - p.x, xZ - p.z);
              const newTheta = Math.acos(clamp(vecDot(uIn, uNext), -1, 1));
              const oldR = Math.min(lIn, lOut) / Math.tan(theta * 0.5);
              const newR = newTheta > 0.05 ? Math.min(newLIn, newLOut) / Math.tan(newTheta * 0.5) : Infinity;
              if (newLIn > 0.5 && newLOut > 0.5 && jump < rTarget * 2.5 && newR > oldR * 1.1) {
                out.push({ ...p, x: xX, y: next.y, z: xZ });
                i++; // absorb `next`
                changed = true;
                continue;
              }
            }
          }
        }
      }

      // Case 2: short incoming segment from a gentle unlocked curve vertex prev = out[out.length - 1]
      if (
        tWant > lIn * 0.72 &&
        out.length >= 2 &&
        !prev.locked &&
        !prev.gate &&
        !prev.smoothCurve &&
        !prev.att &&
        !prev.corridorEnd &&
        Math.abs(p.y - prev.y) < 0.5 &&
        Math.abs(out[out.length - 2].y - prev.y) < 0.5
      ) {
        const before = out[out.length - 2];
        const lPrev = dist3(before, prev);
        if (lPrev > 0.3) {
          const uPrev = { x: (prev.x - before.x) / lPrev, y: (prev.y - before.y) / lPrev, z: (prev.z - before.z) / lPrev };
          const thetaPrev = Math.acos(clamp(vecDot(uPrev, uIn), -1, 1));
          if (thetaPrev > 0.1 && thetaPrev < 0.7) {
            const rx = p.x - prev.x;
            const rz = p.z - prev.z;
            const det = uPrev.x * uOut.z - uPrev.z * uOut.x;
            if (Math.abs(det) > 0.1) {
              const a = (rx * uOut.z - rz * uOut.x) / det;
              const b = (uPrev.x * rz - uPrev.z * rx) / det;
              const newLIn = lPrev + a;
              const newLOut = lOut + b;
              const xX = prev.x + a * uPrev.x;
              const xZ = prev.z + a * uPrev.z;
              const jump = Math.hypot(xX - p.x, xZ - p.z);
              const newTheta = Math.acos(clamp(vecDot(uPrev, uOut), -1, 1));
              const oldR = Math.min(lIn, lOut) / Math.tan(theta * 0.5);
              const newR = newTheta > 0.05 ? Math.min(newLIn, newLOut) / Math.tan(newTheta * 0.5) : Infinity;
              if (newLIn > 0.5 && newLOut > 0.5 && jump < rTarget * 2.5 && newR > oldR * 1.1) {
                out[out.length - 1] = { ...p, x: xX, y: prev.y, z: xZ };
                changed = true;
                continue;
              }
            }
          }
        }
      }

      out.push(p);
    }
    pts = out;
    if (!changed) break;
  }
  return pts;
}

// Remove strictly collinear intermediate unlocked points within the same move/speedCap so
// straight subdivisions (e.g. skim_in -> from -> skim_mid) don't artificially cap corner fillet trim.
function stripCollinearUnlocked(pts) {
  const n = pts.length;
  if (n <= 2) return pts;
  const out = [pts[0]];
  for (let i = 1; i < n - 1; i++) {
    const p = pts[i];
    const prev = out[out.length - 1];
    const next = pts[i + 1];
    const removable =
      !p.locked &&
      !p.gate &&
      !p.smoothCurve &&
      !p.att &&
      !p.corridorEnd &&
      p.moveIdx === prev.moveIdx &&
      p.moveIdx === next.moveIdx &&
      (p.speedCap || 0) === (prev.speedCap || 0) &&
      (p.speedCap || 0) === (next.speedCap || 0);
    if (removable) {
      const l1 = dist3(prev, p);
      const l2 = dist3(p, next);
      if (l1 > 1e-4 && l2 > 1e-4) {
        const dot =
          ((p.x - prev.x) * (next.x - p.x) +
            (p.y - prev.y) * (next.y - p.y) +
            (p.z - prev.z) * (next.z - p.z)) /
          (l1 * l2);
        if (dot > 0.99985) continue; // < ~1 deg bend -> collinear
      }
    }
    out.push(p);
  }
  out.push(pts[n - 1]);
  return out;
}

// Round polyline corners with circular fillet arcs of radius >= rMin (target rMin * 1.12 so
// discrete sampling stays >= rMin), keeping locked gates, trick curves, and gap straight runs intact.
// ~180 deg reversals get a G1 3-arc U-turn teardrop of radius rTarget; short-segment corners that
// cannot fit rMin record cornerRadius so the speed solver caps speed to sqrt(a_lat * rActual).
// Vertical downward crests use a wider target radius (scaled by crestScale = a_lat / a_crest) so
// hills and dive crests maintain brisk speed while respecting a_crest <= 0.7 g.
export function filletPolyline(rawPtsIn, rMin = 4.0, crestScale = 1.0) {
  const rTarget = Math.max(0.5, rMin * 1.12);
  const rawPts = mergeShortCurveCorners(
    stripCollinearUnlocked(expandIsolatedLockedCorners(rawPtsIn)),
    rTarget,
  );
  const n = rawPts.length;
  if (n <= 2) return rawPts.map((p, i) => ({ ...p, srcIdx: p.srcIdx ?? i }));

  const segLen = new Float64Array(n - 1);
  const segDir = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dx = rawPts[i + 1].x - rawPts[i].x;
    const dy = rawPts[i + 1].y - rawPts[i].y;
    const dz = rawPts[i + 1].z - rawPts[i].z;
    const l = Math.hypot(dx, dy, dz);
    segLen[i] = l;
    segDir[i] = l > 1e-9 ? { x: dx / l, y: dy / l, z: dz / l } : { x: 0, y: 0, z: 1 };
  }

  const trim = new Float64Array(n);
  const maxInArr = new Float64Array(n);
  const maxOutArr = new Float64Array(n);
  const thetas = new Float64Array(n);
  const isUTurn = new Uint8Array(n);

  for (let i = 1; i < n - 1; i++) {
    const p = rawPts[i];
    if (p.locked || p.gate || p.smoothCurve || p.att) continue;
    const lIn = segLen[i - 1];
    const lOut = segLen[i];
    if (lIn < 0.2 || lOut < 0.2) continue;

    const uIn = segDir[i - 1];
    const uOut = segDir[i];
    const cosT = clamp(vecDot(uIn, uOut), -1, 1);
    const theta = Math.acos(cosT);
    if (theta < 0.04) continue;

    thetas[i] = theta;

    // Allow full segment (overlap pass below splits shared segments fairly); preserve >= 4 m gate corridors
    let maxIn = lIn * 0.96;
    let maxOut = lOut * 0.96;
    if (p.corridorEnd === 'in') {
      maxOut = Math.max(0, lOut - 4.0);
    } else if (p.corridorEnd === 'out') {
      maxIn = Math.max(0, lIn - 4.0);
    }
    if (rawPts[i - 1].locked || rawPts[i - 1].gate) {
      maxIn = Math.min(maxIn, Math.max(0, lIn - 0.25));
    }
    if (rawPts[i + 1].locked || rawPts[i + 1].gate) {
      maxOut = Math.min(maxOut, Math.max(0, lOut - 0.25));
    }
    maxInArr[i] = maxIn;
    maxOutArr[i] = maxOut;

    const maxTrim = Math.min(maxIn, maxOut);
    const isNearReversal =
      theta > Math.PI - 0.04 ||
      (theta >= Math.PI - 0.35 && rTarget * Math.tan(theta * 0.5) > maxTrim);

    if (isNearReversal) {
      isUTurn[i] = 1;
      const halfOpen = Math.max(0, 0.5 * (Math.PI - theta));
      const sinB = Math.sin(halfOpen);
      let d = Math.min(maxTrim, rTarget * 1.5);
      if (sinB > 1e-4) d = Math.min(d, (0.5 * rTarget) / sinB);
      trim[i] = Math.max(0, d);
      continue;
    }

    const tanHalf = Math.tan(theta * 0.5);
    const t = Math.min(rTarget * tanHalf, maxIn, maxOut);
    if (t > 0.02) trim[i] = t;
  }

  // Prevent adjacent fillets from overlapping on a shared segment
  for (let i = 0; i < n - 1; i++) {
    const sum = trim[i] + trim[i + 1];
    const limit = segLen[i] * 0.96;
    if (sum > limit && sum > 1e-6) {
      const sc = limit / sum;
      trim[i] *= sc;
      trim[i + 1] *= sc;
    }
  }

  // Opportunistically widen downward vertical crest fillets into unused slack so hills and
  // dive crests keep brisk speed under a_crest = 0.7 g without stealing trim from neighbors.
  if (crestScale > 1.05) {
    for (let i = 1; i < n - 1; i++) {
      if (isUTurn[i] || trim[i] <= 0.02) continue;
      const uIn = segDir[i - 1];
      const uOut = segDir[i];
      const bis = vecNorm({ x: uOut.x - uIn.x, y: uOut.y - uIn.y, z: uOut.z - uIn.z });
      if (!bis || bis.y >= -0.15) continue;
      const rCrest = rTarget * (1 + Math.min(2.5, (-bis.y) * (crestScale - 1)));
      const tWant = rCrest * Math.tan(thetas[i] * 0.5);
      const slackIn = Math.min(maxInArr[i], segLen[i - 1] * 0.96 - trim[i - 1]);
      const slackOut = Math.min(maxOutArr[i], segLen[i] * 0.96 - trim[i + 1]);
      const tExpanded = Math.min(tWant, slackIn, slackOut);
      if (tExpanded > trim[i]) trim[i] = tExpanded;
    }
  }

  const out = [];
  for (let i = 0; i < n; i++) {
    const p = rawPts[i];
    const srcHere = p.srcIdx ?? i;

    if (isUTurn[i]) {
      const uIn = segDir[i - 1];
      const uOut = segDir[i];
      // Build the U-turn teardrop in the horizontal XZ plane so slight elevation differences
      // between uIn and uOut never tilt the loop vertically into the sky or ground.
      const uInH = vecNorm({ x: uIn.x, y: 0, z: uIn.z }) || { x: 0, y: 0, z: 1 };
      const uOutH = vecNorm({ x: uOut.x, y: 0, z: uOut.z }) || { x: -uInH.x, y: 0, z: -uInH.z };
      const fwd = vecNorm({ x: uInH.x - uOutH.x, y: 0, z: uInH.z - uOutH.z }) || uInH;
      const sRaw = { x: uInH.x + uOutH.x, y: 0, z: uInH.z + uOutH.z };
      const side = Math.hypot(sRaw.x, sRaw.z) > 1e-4
        ? vecNorm(sRaw)
        : (vecNorm({ x: -fwd.z, y: 0, z: fwd.x }) || { x: 1, y: 0, z: 0 });

      const cosB = clamp(vecDot(uInH, fwd), 0, 1);
      const sinB = clamp(vecDot(uInH, side), 0, 1);
      const b = Math.atan2(sinB, cosB);
      const R = rTarget;
      let d = trim[i];
      if (sinB > 1e-4) d = Math.min(d, (0.5 * R) / sinB);

      const yStart = p.y - uIn.y * d;
      const yEnd = p.y + uOut.y * d;

      const x1 = -d * cosB + R * sinB;
      const y1 = d * sinB + R * cosB;
      const ratio = clamp(y1 / (2 * R), 0, 0.95);
      const phi = Math.asin(ratio);
      const x2 = x1 + Math.sqrt(Math.max(0, 4 * R * R - y1 * y1));

      const arcs = [
        { cx: x1, cy: -y1, a0: Math.PI * 0.5 + b, a1: phi },
        { cx: x2, cy: 0, a0: -Math.PI + phi, a1: Math.PI - phi },
        { cx: x1, cy: y1, a0: -phi, a1: -Math.PI * 0.5 - b },
      ];
      const uTurnPts = [];
      for (let ai = 0; ai < arcs.length; ai++) {
        const arc = arcs[ai];
        const sweep = arc.a1 - arc.a0;
        const steps = Math.max(6, Math.ceil((Math.abs(sweep) * R) / 0.3));
        const kStart = ai === 0 ? 0 : 1;
        for (let k = kStart; k <= steps; k++) {
          const ang = arc.a0 + (k / steps) * sweep;
          const lx = arc.cx + Math.cos(ang) * R;
          const ly = arc.cy + Math.sin(ang) * R;
          uTurnPts.push({
            x: p.x + fwd.x * lx + side.x * ly,
            z: p.z + fwd.z * lx + side.z * ly,
          });
        }
      }
      const totalU = Math.max(1, uTurnPts.length - 1);
      for (let k = 0; k < uTurnPts.length; k++) {
        const pos = uTurnPts[k];
        const frac = k / totalU;
        const onCorridorEdge =
          (p.corridorEnd === 'in' && k === totalU) ||
          (p.corridorEnd === 'out' && k === 0);
        out.push({
          x: pos.x,
          y: yStart + (yEnd - yStart) * frac,
          z: pos.z,
          tag: p.tag,
          moveIdx: p.moveIdx,
          trick: p.trick,
          speedCap: p.speedCap,
          gapGroup: onCorridorEdge ? p.gapGroup : undefined,
          locked: onCorridorEdge ? true : false,
          srcIdx: srcHere + (frac - 0.5) * 0.2,
        });
      }
      continue;
    }

    const t = trim[i];
    if (t <= 0.02) {
      out.push({ ...p, srcIdx: srcHere });
      continue;
    }

    const theta = thetas[i];
    const r = t / Math.tan(theta * 0.5);
    const cornerRadius = r < rMin ? r : 0;
    const uIn = segDir[i - 1];
    const uOut = segDir[i];

    const A = {
      x: p.x - uIn.x * t,
      y: p.y - uIn.y * t,
      z: p.z - uIn.z * t,
    };
    const bis = vecNorm({
      x: uOut.x - uIn.x,
      y: uOut.y - uIn.y,
      z: uOut.z - uIn.z,
    });
    if (!bis) {
      out.push({ ...p, srcIdx: srcHere });
      continue;
    }
    const distCenter = r / Math.cos(theta * 0.5);
    const O = {
      x: p.x + bis.x * distCenter,
      y: p.y + bis.y * distCenter,
      z: p.z + bis.z * distCenter,
    };
    const e1 = vecNorm({ x: A.x - O.x, y: A.y - O.y, z: A.z - O.z });
    const d12 = e1 ? vecDot(uIn, e1) : 0;
    const e2 = e1 ? vecNorm({ x: uIn.x - e1.x * d12, y: uIn.y - e1.y * d12, z: uIn.z - e1.z * d12 }) : null;
    if (!e1 || !e2) {
      out.push({ ...p, srcIdx: srcHere });
      continue;
    }

    const arcLen = r * theta;
    const steps = Math.max(6, Math.ceil(arcLen / 0.3));
    for (let k = 0; k <= steps; k++) {
      const frac = k / steps;
      const phi = frac * theta;
      const c = Math.cos(phi);
      const s = Math.sin(phi);
      const pos = {
        x: O.x + (e1.x * c + e2.x * s) * r,
        y: O.y + (e1.y * c + e2.y * s) * r,
        z: O.z + (e1.z * c + e2.z * s) * r,
      };
      // Inherit gapGroup only at the corridor-side endpoint so the straight run stays pinned
      const onCorridorEdge =
        (p.corridorEnd === 'in' && k === steps) ||
        (p.corridorEnd === 'out' && k === 0);
      out.push({
        x: pos.x,
        y: pos.y,
        z: pos.z,
        tag: p.tag,
        moveIdx: p.moveIdx,
        trick: p.trick,
        speedCap: p.speedCap,
        cornerRadius,
        gapGroup: onCorridorEdge ? p.gapGroup : undefined,
        locked: onCorridorEdge ? true : false,
        srcIdx: srcHere + (frac - 0.5) * 0.2,
      });
    }
  }
  return out;
}

// Resample polyline at uniform arc-length spacing `stepM`, preserving pinned points and
// interpolating trick attitudes (via quaternion slerp) and move/trick metadata.
function resampleUniform(pts, stepM = 0.5) {
  const n = pts.length;
  if (n <= 1) return pts.slice();

  const cum = new Float64Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + dist3(pts[i - 1], pts[i]);
  const total = cum[n - 1];
  if (total < 1e-4) return pts.slice();

  const count = Math.max(2, Math.round(total / Math.max(0.1, stepM)));
  const out = new Array(count + 1);
  let seg = 0;

  for (let k = 0; k <= count; k++) {
    const targetS = (k / count) * total;
    while (seg < n - 2 && cum[seg + 1] < targetS) seg++;
    const a = pts[seg];
    const b = pts[seg + 1];
    const segL = cum[seg + 1] - cum[seg];
    const f = segL > 1e-9 ? clamp((targetS - cum[seg]) / segL, 0, 1) : 0;
    const pos = lerp3(a, b, f);

    const sameGapCorridor = a.gapGroup != null && a.gapGroup === b.gapGroup;
    const pinned =
      k === 0 ||
      k === count ||
      sameGapCorridor ||
      (a.locked && b.locked) ||
      (a.smoothCurve && b.smoothCurve) ||
      Boolean(a.att && b.att);

    let att = null;
    let attBlend = 0;
    if (a.att && b.att) {
      att = slerpAtt(a.att, b.att, f);
      attBlend = (a.attBlend ?? 1) * (1 - f) + (b.attBlend ?? 1) * f;
    } else if (a.att && f < 0.5) {
      att = a.att;
      attBlend = (a.attBlend ?? 1) * (1 - f * 2);
    } else if (b.att && f >= 0.5) {
      att = b.att;
      attBlend = (b.attBlend ?? 1) * ((f - 0.5) * 2);
    }

    // Apply speedCap and cornerRadius ONLY across segments inside a trick/fillet (both endpoints
    // tagged), never leaking onto adjacent straight transition segments.
    let speedCap = 0;
    if (a.speedCap > 0 && b.speedCap > 0) speedCap = a.speedCap * (1 - f) + b.speedCap * f;

    let cornerRadius = 0;
    if (a.cornerRadius > 0 && b.cornerRadius > 0) cornerRadius = Math.min(a.cornerRadius, b.cornerRadius);

    const srcA = a.srcIdx ?? seg;
    const srcB = b.srcIdx ?? (seg + 1);
    const ref = f < 0.5 ? a : b;

    out[k] = {
      x: pos.x,
      y: pos.y,
      z: pos.z,
      tag: ref.tag,
      moveIdx: ref.moveIdx ?? -1,
      trick: ref.trick ?? null,
      pinned,
      gapGroup: sameGapCorridor ? a.gapGroup : undefined,
      speedCap,
      cornerRadius,
      att,
      attBlend,
      srcIdx: srcA + (srcB - srcA) * f,
    };
  }

  // Snap closest sample onto any exact gate centre so gate error stays <= 0.05 m (well within +-0.3 m)
  for (let i = 0; i < n; i++) {
    if (!pts[i].gate) continue;
    const gs = cum[i];
    const k = clamp(Math.round((gs / total) * count), 0, count);
    out[k].x = pts[i].x;
    out[k].y = pts[i].y;
    out[k].z = pts[i].z;
    out[k].pinned = true;
    out[k].gate = true;
  }

  return out;
}

// Light binomial / Chaikin-equivalent relaxation on uniformly sampled non-pinned points.
// Softens straight-to-arc G1 joins into smooth curvature ramps without shrinking corners or moving gates.
function smoothSamples(samples, passes = 2) {
  const n = samples.length;
  if (n < 3 || passes <= 0) return samples;

  let cur = samples.map((p) => ({ x: p.x, y: p.y, z: p.z }));
  let next = new Array(n);
  for (let pass = 0; pass < passes; pass++) {
    next[0] = cur[0];
    next[n - 1] = cur[n - 1];
    for (let i = 1; i < n - 1; i++) {
      // Also pin immediate neighbors of gap corridors so the straight line stays collinear
      const nearPinned = samples[i].pinned || (samples[i].gapGroup != null);
      if (nearPinned) {
        next[i] = cur[i];
        continue;
      }
      const a = cur[i - 1], b = cur[i], c = cur[i + 1];
      next[i] = {
        x: 0.25 * a.x + 0.5 * b.x + 0.25 * c.x,
        y: 0.25 * a.y + 0.5 * b.y + 0.25 * c.y,
        z: 0.25 * a.z + 0.5 * b.z + 0.25 * c.z,
      };
    }
    const tmp = cur;
    cur = next;
    next = tmp;
  }

  return samples.map((s, i) => ({ ...s, x: cur[i].x, y: cur[i].y, z: cur[i].z }));
}

// 3-point circumcircle curvature, unit tangent, and inward principal normal at every sample.
export function computeCurvature(positions) {
  const n = positions.length;
  const kappa = new Float64Array(n);
  const tangent = new Array(n);
  const normal = new Array(n);
  if (n === 0) return { kappa, tangent, normal };
  if (n === 1) {
    tangent[0] = { x: 0, y: 0, z: 1 };
    normal[0] = { x: 0, y: 0, z: 0 };
    return { kappa, tangent, normal };
  }

  const zero = { x: 0, y: 0, z: 0 };
  tangent[0] = vecNorm({
    x: positions[1].x - positions[0].x,
    y: positions[1].y - positions[0].y,
    z: positions[1].z - positions[0].z,
  }) || { x: 0, y: 0, z: 1 };
  normal[0] = zero;

  for (let i = 1; i < n - 1; i++) {
    const A = positions[i - 1];
    const B = positions[i];
    const C = positions[i + 1];
    const ux = B.x - A.x, uy = B.y - A.y, uz = B.z - A.z;
    const vx = C.x - B.x, vy = C.y - B.y, vz = C.z - B.z;
    const wx = C.x - A.x, wy = C.y - A.y, wz = C.z - A.z;
    const a = Math.hypot(ux, uy, uz);
    const b = Math.hypot(vx, vy, vz);
    const c = Math.hypot(wx, wy, wz);

    if (a < 1e-7 || b < 1e-7 || c < 1e-7) {
      tangent[i] = tangent[i - 1];
      normal[i] = zero;
      kappa[i] = 0;
      continue;
    }

    const uHat = { x: ux / a, y: uy / a, z: uz / a };
    const vHat = { x: vx / b, y: vy / b, z: vz / b };
    // Weighted chord tangent (exact for non-uniform spacing on a circle/parabola)
    const tRaw = {
      x: uHat.x * b + vHat.x * a,
      y: uHat.y * b + vHat.y * a,
      z: uHat.z * b + vHat.z * a,
    };
    const T = vecNorm(tRaw) || uHat;
    tangent[i] = T;

    // 3-point circumcircle curvature: kappa = 2 * |u x v| / (a * b * c)
    const cr = vecCross({ x: ux, y: uy, z: uz }, { x: vx, y: vy, z: vz });
    const crLen = Math.hypot(cr.x, cr.y, cr.z);
    const k = (2 * crLen) / (a * b * c);
    kappa[i] = Number.isFinite(k) ? k : 0;

    // Inward principal normal (orthogonalised against T)
    const dT = { x: vHat.x - uHat.x, y: vHat.y - uHat.y, z: vHat.z - uHat.z };
    const dotDT = vecDot(dT, T);
    const nRaw = { x: dT.x - T.x * dotDT, y: dT.y - T.y * dotDT, z: dT.z - T.z * dotDT };
    normal[i] = vecNorm(nRaw) || zero;
  }

  tangent[n - 1] = vecNorm({
    x: positions[n - 1].x - positions[n - 2].x,
    y: positions[n - 1].y - positions[n - 2].y,
    z: positions[n - 1].z - positions[n - 2].z,
  }) || tangent[n - 2];
  normal[n - 1] = zero;

  return { kappa, tangent, normal };
}

// Forward-acceleration / backward-braking speed profile respecting:
// - lateral-G limit v(s) <= sqrt(a_lat / kappa)
// - downward crest limit v(s) <= sqrt(a_crest / (kappa * -N.y)) with a_crest = 0.7 * g outside tricks
// - short-segment corner radius cap v(s) <= sqrt(a_lat * r_actual)
// - upward thrust feasibility on climbs/dives outside tricks (so thrust never points down)
export function solveSpeedProfile(s, kappa, profile, speedCaps = null, startSpeed = null, opts = {}) {
  const n = s.length;
  const v = new Float64Array(n);
  if (n === 0) return v;

  const { cruise, a_lat, a_accel, a_brake, drag = 0 } = profile;
  const g = opts.g ?? 9.81;
  const aCrest = opts.aCrest ?? (0.7 * g);
  const minThrustY = opts.minThrustY ?? (0.15 * g);
  const normal = opts.normal || null;
  const tangent = opts.tangent || null;
  const allowCrest = opts.allowCrest || null;
  const cornerRadii = opts.cornerRadii || null;

  for (let i = 0; i < n; i++) {
    let lim = cruise;
    const k = kappa[i];
    if (k > 1e-6) {
      const vc = Math.sqrt(a_lat / k);
      if (vc < lim) lim = vc;
      if (!allowCrest?.[i] && normal && normal[i].y < -1e-6) {
        const kDown = k * (-normal[i].y);
        const vCrest = Math.sqrt(aCrest / kDown);
        if (vCrest < lim) lim = vCrest;
      }
    }
    if (!allowCrest?.[i] && tangent && tangent[i].y < -1e-6) {
      const kDown = (k > 1e-6 && normal && normal[i].y < 0) ? k * (-normal[i].y) : 0;
      const dDown = drag * (-tangent[i].y);
      const denom = kDown + dDown;
      if (denom > 1e-6) {
        const vMaxDown = Math.sqrt(Math.max(0.5, g - minThrustY) / denom);
        if (vMaxDown < lim) lim = vMaxDown;
      }
    }
    if (cornerRadii && cornerRadii[i] > 1e-4) {
      const vCorner = Math.sqrt(a_lat * cornerRadii[i]);
      if (vCorner < lim) lim = vCorner;
    }
    if (speedCaps && speedCaps[i] > 0 && speedCaps[i] < lim) {
      lim = speedCaps[i];
    }
    v[i] = Math.max(0.5, lim);
  }

  if (startSpeed != null && startSpeed > 0) {
    v[0] = Math.min(v[0], Math.max(0.5, startSpeed));
  }

  // Forward pass: acceleration limited by a_accel and gravity/drag feasibility on dives outside tricks
  for (let i = 1; i < n; i++) {
    const ds = Math.max(0, s[i] - s[i - 1]);
    let aEff = a_accel;
    if (tangent && !allowCrest?.[i] && !allowCrest?.[i - 1]) {
      const ty = Math.min(tangent[i - 1].y, tangent[i].y);
      if (ty < -1e-4) {
        const vPrev = v[i - 1];
        const nyPrev = normal ? Math.min(0, normal[i - 1].y) : 0;
        const nyCur = normal ? Math.min(0, normal[i].y) : 0;
        const aCentDown = Math.max(
          vPrev * vPrev * kappa[i - 1] * (-nyPrev),
          vPrev * vPrev * kappa[i] * (-nyCur),
        );
        const dragDown = drag * vPrev * vPrev * (-ty);
        const availDown = Math.max(0, (g - minThrustY) - aCentDown - dragDown);
        const aDownMax = availDown / (-ty);
        if (aDownMax < aEff) aEff = aDownMax;
      }
    }
    const vReach = Math.sqrt(v[i - 1] * v[i - 1] + 2 * aEff * ds);
    if (vReach < v[i]) v[i] = vReach;
  }

  // Backward pass: braking limited by a_brake and upward-thrust feasibility on climbs into crests
  for (let i = n - 2; i >= 0; i--) {
    const ds = Math.max(0, s[i + 1] - s[i]);
    let bEff = a_brake;
    if (tangent && !allowCrest?.[i] && !allowCrest?.[i + 1]) {
      const ty = Math.max(tangent[i].y, tangent[i + 1].y);
      if (ty > 1e-4) {
        const vNext = v[i + 1];
        const nyCur = normal ? Math.min(0, normal[i].y) : 0;
        const nyNext = normal ? Math.min(0, normal[i + 1].y) : 0;
        const aCentDown = Math.max(
          Math.min(aCrest, v[i] * v[i] * kappa[i] * (-nyCur)),
          vNext * vNext * kappa[i + 1] * (-nyNext),
        );
        const dragHelp = drag * vNext * vNext * ty;
        const availDown = Math.max(0.25, (g - minThrustY) - aCentDown + dragHelp);
        const bMax = availDown / ty;
        if (bMax < bEff) bEff = bMax;
      }
    }
    const vReach = Math.sqrt(v[i + 1] * v[i + 1] + 2 * bEff * ds);
    if (vReach < v[i]) v[i] = vReach;
  }

  return v;
}

function smoothVecArray(arr, passes = 2) {
  const n = arr.length;
  if (n < 3 || passes <= 0) return arr;
  let cur = arr;
  let next = new Array(n);
  for (let p = 0; p < passes; p++) {
    next[0] = cur[0];
    next[n - 1] = cur[n - 1];
    for (let i = 1; i < n - 1; i++) {
      const a = cur[i - 1], b = cur[i], c = cur[i + 1];
      next[i] = {
        x: 0.25 * a.x + 0.5 * b.x + 0.25 * c.x,
        y: 0.25 * a.y + 0.5 * b.y + 0.25 * c.y,
        z: 0.25 * a.z + 0.5 * b.z + 0.25 * c.z,
      };
    }
    const tmp = cur;
    cur = next;
    next = tmp;
  }
  return cur;
}

function binarySearch(arr, target) {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= target) lo = mid;
    else hi = mid;
  }
  return lo;
}

function computeKinematics(positions, profile, speedCaps, startSpeed, opts = {}) {
  const n = positions.length;
  const s = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    s[i] = s[i - 1] + dist3(positions[i - 1], positions[i]);
  }

  const { kappa, tangent, normal } = opts.curv || computeCurvature(positions);
  const speed = solveSpeedProfile(s, kappa, profile, speedCaps, startSpeed, {
    normal,
    tangent,
    allowCrest: opts.allowCrest,
    cornerRadii: opts.cornerRadii,
    g: opts.g ?? 9.81,
  });

  const t = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const ds = s[i] - s[i - 1];
    const vAvg = Math.max(0.25, 0.5 * (speed[i - 1] + speed[i]));
    t[i] = t[i - 1] + ds / vAvg;
  }

  const velocity = new Array(n);
  const accRaw = new Array(n);
  for (let i = 0; i < n; i++) {
    const T = tangent[i];
    const N = normal[i];
    const v = speed[i];
    velocity[i] = { x: T.x * v, y: T.y * v, z: T.z * v };

    let aPrev = 0;
    let aNext = 0;
    let hasPrev = false;
    let hasNext = false;
    if (i > 0 && s[i] - s[i - 1] > 1e-7) {
      aPrev = (v * v - speed[i - 1] * speed[i - 1]) / (2 * (s[i] - s[i - 1]));
      hasPrev = true;
    }
    if (i < n - 1 && s[i + 1] - s[i] > 1e-7) {
      aNext = (speed[i + 1] * speed[i + 1] - v * v) / (2 * (s[i + 1] - s[i]));
      hasNext = true;
    }
    const aTan = hasPrev && hasNext ? 0.5 * (aPrev + aNext) : (hasNext ? aNext : aPrev);
    const aCent = v * v * kappa[i];

    accRaw[i] = {
      x: N.x * aCent + T.x * aTan,
      y: N.y * aCent + T.y * aTan,
      z: N.z * aCent + T.z * aTan,
    };
  }

  // Light convex smoothing softens corner entry/exit and S-curve inflections without hard-clip spikes
  const acceleration = smoothVecArray(accRaw, 6);

  return { s, t, kappa, tangent, normal, speed, velocity, acceleration };
}

function makeEmptySample() {
  return {
    t: 0,
    s: 0,
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    acceleration: { x: 0, y: 0, z: 0 },
    speed: 0,
    att: { up: { x: 0, y: 1, z: 0 }, fwd: { x: 0, y: 0, z: 1 } },
    attOverride: null,
    moveIdx: -1,
    trick: null,
  };
}

function makeEmptySampleS() {
  return {
    s: 0,
    t: 0,
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    speed: 0,
  };
}

export function buildFlightPath(planOrPoints, opts = {}) {
  const isPlan = !Array.isArray(planOrPoints) && planOrPoints && Array.isArray(planOrPoints.points);
  const rawPts = isPlan ? planOrPoints.points : (Array.isArray(planOrPoints) ? planOrPoints : []);
  const planMoves = isPlan ? (planOrPoints.moves || []) : [];
  const planGates = isPlan ? (planOrPoints.gates || []) : [];
  const planTricks = isPlan ? (planOrPoints.tricks || []) : [];

  const profile = getProfile(opts.profile);
  const stepM = opts.stepM ?? 0.5;
  const g = opts.g ?? 9.81;

  if (rawPts.length < 2) {
    const p0 = rawPts[0] ? { x: rawPts[0].x, y: rawPts[0].y, z: rawPts[0].z } : { x: 0, y: 0, z: 0 };
    const zero = { x: 0, y: 0, z: 0 };
    return {
      profile,
      rMin: profile.r_min,
      s: new Float64Array([0]),
      t: new Float64Array([0]),
      kappa: new Float64Array([0]),
      speed: new Float64Array([0]),
      positions: [p0],
      velocity: [zero],
      acceleration: [zero],
      att: [null],
      moves: [],
      totalLength: 0,
      totalTime: 0,
      sampleAt: (_timeSec, out = null) => {
        const res = out || makeEmptySample();
        if (!res.position) res.position = { x: 0, y: 0, z: 0 };
        if (!res.velocity) res.velocity = { x: 0, y: 0, z: 0 };
        if (!res.acceleration) res.acceleration = { x: 0, y: 0, z: 0 };
        if (!res.att) res.att = { up: { x: 0, y: 1, z: 0 }, fwd: { x: 0, y: 0, z: 1 } };
        if (!res.att.up) res.att.up = { x: 0, y: 1, z: 0 };
        if (!res.att.fwd) res.att.fwd = { x: 0, y: 0, z: 1 };
        res.t = 0; res.s = 0; res.speed = 0;
        res.position.x = p0.x; res.position.y = p0.y; res.position.z = p0.z;
        res.velocity.x = 0; res.velocity.y = 0; res.velocity.z = 0;
        res.acceleration.x = 0; res.acceleration.y = 0; res.acceleration.z = 0;
        res.att.up.x = 0; res.att.up.y = 1; res.att.up.z = 0;
        res.att.fwd.x = 0; res.att.fwd.y = 0; res.att.fwd.z = 1;
        res.attOverride = null; res.moveIdx = -1; res.trick = null;
        return res;
      },
      sampleAtS: (_distM, out = null) => {
        const res = out || makeEmptySampleS();
        if (!res.position) res.position = { x: 0, y: 0, z: 0 };
        if (!res.velocity) res.velocity = { x: 0, y: 0, z: 0 };
        res.t = 0; res.s = 0; res.speed = 0;
        res.position.x = p0.x; res.position.y = p0.y; res.position.z = p0.z;
        res.velocity.x = 0; res.velocity.y = 0; res.velocity.z = 0;
        return res;
      },
    };
  }

  const { points: deduped, idxMap } = dedupPoints(rawPts);
  const crestScale = Math.max(1, profile.a_lat / (0.7 * g));
  const filleted = filletPolyline(deduped, profile.r_min, crestScale);
  const resampled = resampleUniform(filleted, stepM);
  const smoothed = smoothSamples(resampled, opts.smoothPasses ?? 2);

  const n = smoothed.length;
  const prePositions = smoothed.map((p) => ({ x: p.x, y: p.y, z: p.z }));
  let positions = prePositions;
  const speedCaps = new Float64Array(n);
  const cornerRadii = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    speedCaps[i] = smoothed[i].speedCap || 0;
    cornerRadii[i] = smoothed[i].cornerRadius || 0;
  }

  // Launch softly off the takeoff pad if this is a planned line starting at 'start'
  const startSpeed = opts.startSpeed !== undefined
    ? opts.startSpeed
    : (deduped[0]?.tag === 'start' ? Math.max(3.0, profile.cruise * 0.4) : null);

  // Run ground/obstacle/deck clearance clamp with smoothing scaled to stepM (e.g. 48 passes at 0.5 m)
  let wasClamped = false;
  if (opts.clamp && (opts.clamp.groundAt || opts.clamp.topAt)) {
    const clampGates = opts.clamp.gates ?? planGates.map((gt) => gt.centre || gt);
    const clampSmoothPasses = opts.clamp.smoothPasses ?? Math.max(1, Math.round(12 / Math.max(0.05, stepM * stepM)));
    positions = clampLinePoints(prePositions, {
      ...opts.clamp,
      gates: clampGates,
      stepM,
      smoothPasses: clampSmoothPasses,
    });
    wasClamped = true;
  }

  const curv = computeCurvature(positions);
  const postTangent = curv.tangent;

  // Adjust trick attitude overrides if clamping lifted or squashed a vertical trick segment
  const effAtt = new Array(n);
  const effBlend = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    effAtt[i] = smoothed[i].att || null;
    effBlend[i] = effAtt[i] ? (smoothed[i].attBlend ?? 1) : 0;
  }

  if (wasClamped) {
    let i = 0;
    while (i < n) {
      if (!effAtt[i]) { i++; continue; }
      const segStart = i;
      while (i < n && effAtt[i]) i++;
      const segEnd = i - 1;

      let preMinY = Infinity, preMaxY = -Infinity;
      let postMinY = Infinity, postMaxY = -Infinity;
      let maxLift = 0;
      for (let k = segStart; k <= segEnd; k++) {
        const py = prePositions[k].y;
        const qy = positions[k].y;
        if (py < preMinY) preMinY = py;
        if (py > preMaxY) preMaxY = py;
        if (qy < postMinY) postMinY = qy;
        if (qy > postMaxY) postMaxY = qy;
        const lift = qy - py;
        if (lift > maxLift) maxLift = lift;
      }
      if (maxLift <= 0.25) continue;

      const preSpanY = Math.max(0, preMaxY - preMinY);
      const postSpanY = Math.max(0, postMaxY - postMinY);
      const spanRatio = preSpanY > 1 ? postSpanY / preSpanY : 1;
      const segFactor = preSpanY > 1
        ? (postSpanY < 6 ? 0 : clamp((spanRatio - 0.55) / 0.30, 0, 1))
        : 1;

      for (let k = segStart; k <= segEnd; k++) {
        if (segFactor <= 0.001) {
          effAtt[k] = null;
          effBlend[k] = 0;
          continue;
        }
        const liftHere = Math.max(0, positions[k].y - prePositions[k].y);
        const liftFactor = clamp(1 - liftHere / Math.max(2.5, preSpanY * 0.25), 0, 1);
        const alignDot = vecDot(effAtt[k].fwd, postTangent[k]);
        const alignFactor = clamp((alignDot - 0.45) / 0.4, 0, 1);
        const nextBlend = effBlend[k] * segFactor * liftFactor * alignFactor;
        if (nextBlend <= 0.001) {
          effAtt[k] = null;
          effBlend[k] = 0;
        } else {
          effAtt[k] = orthoAttitude(postTangent[k], effAtt[k].up);
          effBlend[k] = nextBlend;
        }
      }
    }
  }

  // Only samples with surviving trick attitude overrides may pull > 0.7 g downward over a crest
  const allowCrest = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (effAtt[i] && effBlend[i] >= 0.5) allowCrest[i] = 1;
  }

  const kin = computeKinematics(positions, profile, speedCaps, startSpeed, {
    allowCrest,
    cornerRadii,
    g,
    curv,
  });

  const { s, t, kappa, speed, velocity, acceleration } = kin;
  const totalLength = s[n - 1] || 0;
  const totalTime = t[n - 1] || 0;

  // Precompute continuous physics attitudes sequentially (using prevFwd fallback near vel || up)
  const physAtt = new Array(n);
  let prevFwd = null;
  for (let i = 0; i < n; i++) {
    physAtt[i] = quadAttitude(velocity[i], acceleration[i], g, profile.drag, prevFwd);
    prevFwd = physAtt[i].fwd;
  }

  // Per-sample attitude overrides for tricks (null = normal quadAttitude from velocity + acceleration)
  const att = new Array(n).fill(null);
  const sampleTrick = smoothed.map((p) => p.trick ?? null);
  const sampleMoveIdx = smoothed.map((p) => p.moveIdx ?? -1);

  for (let i = 0; i < n; i++) {
    const rawAtt = effAtt[i];
    if (!rawAtt) continue;
    const blend = effBlend[i];
    if (blend >= 0.999) {
      att[i] = rawAtt;
    } else if (blend > 0.001) {
      att[i] = slerpAtt(physAtt[i], rawAtt, blend);
    }
  }

  // Apply gap_spin 360 deg yaw overrides centred on each gap_spin centre
  for (const tr of planTricks) {
    if (tr.type !== 'gap_spin') continue;
    let bestIdx = -1;
    let bestD2 = Infinity;
    for (let i = 0; i < n; i++) {
      if (tr.moveIdx != null && sampleMoveIdx[i] !== tr.moveIdx) continue;
      const dx = positions[i].x - tr.centre.x;
      const dz = positions[i].z - tr.centre.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
    }
    if (bestIdx < 0) {
      for (let i = 0; i < n; i++) {
        const dx = positions[i].x - tr.centre.x;
        const dz = positions[i].z - tr.centre.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
      }
    }
    if (bestIdx < 0) continue;
    const sCentre = s[bestIdx];
    const halfSpan = Math.max(4, (tr.span || 12) * 0.5);
    const s0 = Math.max(0, sCentre - halfSpan);
    const s1 = Math.min(totalLength, sCentre + halfSpan);
    const span = Math.max(1e-3, s1 - s0);
    for (let i = 0; i < n; i++) {
      if (s[i] < s0 - 1e-6 || s[i] > s1 + 1e-6) continue;
      const frac = clamp((s[i] - s0) / span, 0, 1);
      att[i] = gapSpinAttitude(velocity[i], acceleration[i], frac, { g, drag: profile.drag });
      sampleTrick[i] = 'gap_spin';
    }
  }

  // Precompute hemisphere-aligned unit quaternions for zero-allocation slerp in sampleAt
  const attQuat = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) {
    const q = attToQuat(att[i] || physAtt[i]);
    if (i > 0) {
      const pi = (i - 1) * 4;
      const qDot = attQuat[pi] * q.x + attQuat[pi + 1] * q.y + attQuat[pi + 2] * q.z + attQuat[pi + 3] * q.w;
      if (qDot < 0) {
        q.x = -q.x; q.y = -q.y; q.z = -q.z; q.w = -q.w;
      }
    }
    const bi = i * 4;
    attQuat[bi] = q.x;
    attQuat[bi + 1] = q.y;
    attQuat[bi + 2] = q.z;
    attQuat[bi + 3] = q.w;
  }

  // Map planned moves onto monotonic start/anchor/end times along the final flight path
  let minIdx = 0;
  const moves = planMoves.map((m) => {
    const startSrc = idxMap[clamp(m.startPtIdx ?? 0, 0, idxMap.length - 1)];
    const anchorSrc = idxMap[clamp(m.anchorPtIdx ?? m.startPtIdx ?? 0, 0, idxMap.length - 1)];
    const endSrc = idxMap[clamp(m.endPtIdx ?? m.anchorPtIdx ?? m.startPtIdx ?? 0, 0, idxMap.length - 1)];

    let startIdx = minIdx;
    while (startIdx < n - 1 && smoothed[startIdx].srcIdx < startSrc - 1e-4) startIdx++;
    let anchorIdx = startIdx;
    while (anchorIdx < n - 1 && smoothed[anchorIdx].srcIdx < anchorSrc - 1e-4) anchorIdx++;
    let endIdx = anchorIdx;
    while (endIdx < n - 1 && smoothed[endIdx].srcIdx < endSrc - 1e-4) endIdx++;
    minIdx = startIdx;

    const startTime = t[startIdx];
    const anchorTime = t[anchorIdx];
    const endTime = t[endIdx];
    return {
      ...m,
      startIdx,
      anchorIdx,
      endIdx,
      startTime,
      anchorTime,
      endTime,
      startS: s[startIdx],
      anchorS: s[anchorIdx],
      endS: s[endIdx],
      u: totalTime > 0 ? startTime / totalTime : 0,
    };
  });

  function sampleAt(timeSec, out = null) {
    const tc = clamp(Number.isFinite(timeSec) ? timeSec : 0, 0, totalTime);
    const i = binarySearch(t, tc);
    const j = Math.min(n - 1, i + 1);
    const dt = t[j] - t[i];
    const f = dt > 1e-9 ? clamp((tc - t[i]) / dt, 0, 1) : 0;
    const omf = 1 - f;

    const res = out || makeEmptySample();
    if (!res.position) res.position = { x: 0, y: 0, z: 0 };
    if (!res.velocity) res.velocity = { x: 0, y: 0, z: 0 };
    if (!res.acceleration) res.acceleration = { x: 0, y: 0, z: 0 };
    if (!res.att) res.att = { up: { x: 0, y: 1, z: 0 }, fwd: { x: 0, y: 0, z: 1 } };
    if (!res.att.up) res.att.up = { x: 0, y: 1, z: 0 };
    if (!res.att.fwd) res.att.fwd = { x: 0, y: 0, z: 1 };

    const pi = positions[i], pj = positions[j];
    res.position.x = pi.x + (pj.x - pi.x) * f;
    res.position.y = pi.y + (pj.y - pi.y) * f;
    res.position.z = pi.z + (pj.z - pi.z) * f;

    const vi = velocity[i], vj = velocity[j];
    res.velocity.x = vi.x + (vj.x - vi.x) * f;
    res.velocity.y = vi.y + (vj.y - vi.y) * f;
    res.velocity.z = vi.z + (vj.z - vi.z) * f;

    const ai = acceleration[i], aj = acceleration[j];
    res.acceleration.x = ai.x + (aj.x - ai.x) * f;
    res.acceleration.y = ai.y + (aj.y - ai.y) * f;
    res.acceleration.z = ai.z + (aj.z - ai.z) * f;

    res.t = tc;
    res.s = s[i] + (s[j] - s[i]) * f;
    res.speed = speed[i] + (speed[j] - speed[i]) * f;

    const bi = i * 4, bj = j * 4;
    const ax = attQuat[bi], ay = attQuat[bi + 1], az = attQuat[bi + 2], aw = attQuat[bi + 3];
    let bx = attQuat[bj], by = attQuat[bj + 1], bz = attQuat[bj + 2], bw = attQuat[bj + 3];
    let qDot = ax * bx + ay * by + az * bz + aw * bw;
    if (qDot < 0) {
      qDot = -qDot;
      bx = -bx; by = -by; bz = -bz; bw = -bw;
    }
    let s0, s1;
    if (qDot > 0.9995) {
      s0 = omf;
      s1 = f;
    } else {
      const ang = Math.acos(clamp(qDot, -1, 1));
      const invSin = 1 / Math.sin(ang);
      s0 = Math.sin(omf * ang) * invSin;
      s1 = Math.sin(f * ang) * invSin;
    }
    let qx = ax * s0 + bx * s1;
    let qy = ay * s0 + by * s1;
    let qz = az * s0 + bz * s1;
    let qw = aw * s0 + bw * s1;
    const qInv = 1 / (Math.hypot(qx, qy, qz, qw) || 1);
    qx *= qInv; qy *= qInv; qz *= qInv; qw *= qInv;

    const xx = qx * qx, yy = qy * qy, zz = qz * qz;
    const xy = qx * qy, xz = qx * qz, yz = qy * qz;
    const wx = qw * qx, wy = qw * qy, wz = qw * qz;
    res.att.up.x = 2 * (xy - wz);
    res.att.up.y = 1 - 2 * (xx + zz);
    res.att.up.z = 2 * (yz + wx);
    res.att.fwd.x = 2 * (xz + wy);
    res.att.fwd.y = 2 * (yz - wx);
    res.att.fwd.z = 1 - 2 * (xx + yy);

    res.attOverride = (att[i] || att[j]) ? res.att : null;
    const refIdx = f < 0.5 ? i : j;
    res.moveIdx = sampleMoveIdx[refIdx];
    res.trick = sampleTrick[refIdx];
    return res;
  }

  function sampleAtS(distM, out = null) {
    const sc = clamp(Number.isFinite(distM) ? distM : 0, 0, totalLength);
    const i = binarySearch(s, sc);
    const j = Math.min(n - 1, i + 1);
    const ds = s[j] - s[i];
    const f = ds > 1e-9 ? clamp((sc - s[i]) / ds, 0, 1) : 0;

    const res = out || makeEmptySampleS();
    if (!res.position) res.position = { x: 0, y: 0, z: 0 };
    if (!res.velocity) res.velocity = { x: 0, y: 0, z: 0 };

    const pi = positions[i], pj = positions[j];
    res.position.x = pi.x + (pj.x - pi.x) * f;
    res.position.y = pi.y + (pj.y - pi.y) * f;
    res.position.z = pi.z + (pj.z - pi.z) * f;

    const vi = velocity[i], vj = velocity[j];
    res.velocity.x = vi.x + (vj.x - vi.x) * f;
    res.velocity.y = vi.y + (vj.y - vi.y) * f;
    res.velocity.z = vi.z + (vj.z - vi.z) * f;

    res.s = sc;
    res.t = t[i] + (t[j] - t[i]) * f;
    res.speed = speed[i] + (speed[j] - speed[i]) * f;
    return res;
  }

  return {
    profile,
    rMin: profile.r_min,
    s,
    t,
    kappa,
    speed,
    positions,
    velocity,
    acceleration,
    att,
    moves,
    totalLength,
    totalTime,
    sampleAt,
    sampleAtS,
  };
}

// Sample positions at uniform arc-length intervals `stepM` (default 1 m) for arc-indexed profiles.
export function sampleArcPositions(fp, stepM = 1) {
  const totalLength = fp?.totalLength || 0;
  if (!fp || totalLength <= 0 || !fp.positions?.length) {
    return { positions: [], step: stepM, totalLength: 0 };
  }
  const count = Math.max(2, Math.ceil(totalLength / Math.max(0.1, stepM)));
  const step = totalLength / count;
  const positions = new Array(count + 1);
  const out = makeEmptySampleS();
  for (let k = 0; k <= count; k++) {
    fp.sampleAtS(k * step, out);
    positions[k] = { x: out.position.x, y: out.position.y, z: out.position.z };
  }
  return { positions, step, totalLength };
}

// Linearly interpolate a uniform-arc-length profile `{ values, step, totalLength }` at arc length `s`.
export function lookupArcProfile(profile, s) {
  const vals = profile?.values;
  if (!vals || vals.length < 2) return 1;
  const last = vals.length - 1;
  const step = profile.step > 0 ? profile.step : (profile.totalLength > 0 ? profile.totalLength / last : 1);
  const f = clamp((Number.isFinite(s) ? s : 0) / step, 0, last);
  const i = Math.min(last - 1, Math.floor(f));
  const frac = f - i;
  return vals[i] * (1 - frac) + vals[i + 1] * frac;
}
