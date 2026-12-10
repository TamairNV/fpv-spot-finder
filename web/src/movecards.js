// Move cards for a Watch line: one plain-English card per move (what it is, which way to fly, how much
// room there is), in metres and compass headings. Pure: no THREE, no DOM.
// Coordinates follow the rest of Watch line: x = east, z = -north (BNG dx, dy -> x = dx, z = -dy).
import { KIND_NAME, MOVE_COLOUR, STYLE_LABEL } from './lineplan.js';

const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const GTYPE = {
  hedge: 'hedge', tree_line: 'tree line', tree_pair: 'two trees', wall: 'wall', building: 'buildings',
  arch: 'arch', mixed: 'mixed',
};
const EDGE = { skim: 'tree line', edge: 'wood edge', wall: 'wall' };
const TALL = 2.5; // anything taller than this (m above ground) counts as in the way
const STRAIGHT_COS = Math.cos((20 * Math.PI) / 180);

// ---------- small formatting helpers

// Bearing in degrees clockwise from north for a vector given as (east, north).
export function bearingDeg(east, north) {
  return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
}

// "NE (045°)"
export function headingText(deg) {
  const d = ((Math.round(deg) % 360) + 360) % 360;
  return `${DIRS[Math.round(d / 45) % 8]} (${String(d).padStart(3, '0')}°)`;
}

// 6 -> "6", 5.5 -> "5.5", 3.44 -> "3.4", 12.3 -> "12"
export function fmtM(v) {
  if (!Number.isFinite(v)) return '?';
  const r = v < 10 ? Math.round(v * 10) / 10 : Math.round(v);
  return String(r);
}

const dots = (d) => (d >= 1 && d <= 3 ? '●'.repeat(Math.round(d)) : '');

// ---------- flight path helpers (fp from buildFlightPath)

const _sOut = { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } };

// Position at arc length `targetS` (metres), independent of sample spacing (0.5 m or uniform time).
function posAtS(fp, targetS) {
  const P = fp.positions, S = fp.s;
  const L = fp.totalLength ?? (S?.length ? S[S.length - 1] : 0);
  const sc = Math.max(0, Math.min(L, targetS));
  if (typeof fp.sampleAtS === 'function') {
    const p = fp.sampleAtS(sc, _sOut).position;
    return { x: p.x, y: p.y, z: p.z };
  }
  if (!S || S.length !== P.length) return P[0];
  let lo = 0, hi = S.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (S[mid] <= sc) lo = mid;
    else hi = mid;
  }
  const ds = S[hi] - S[lo];
  const f = ds > 1e-9 ? Math.max(0, Math.min(1, (sc - S[lo]) / ds)) : 0;
  return {
    x: P[lo].x + (P[hi].x - P[lo].x) * f,
    y: P[lo].y + (P[hi].y - P[lo].y) * f,
    z: P[lo].z + (P[hi].z - P[lo].z) * f,
  };
}

// Unit horizontal tangent { x, z } over [s - halfSpan, s + halfSpan] metres.
function tangentAtS(fp, sTarget, halfSpan = 1) {
  const L = fp?.totalLength ?? (fp?.s?.length ? fp.s[fp.s.length - 1] : 0);
  if (!(L > 1e-3) || !fp?.positions || fp.positions.length < 2) return null;
  const s0 = Math.max(0, sTarget - halfSpan);
  const s1 = Math.min(L, sTarget + halfSpan);
  if (s1 - s0 < 1e-3) return null;
  const a = posAtS(fp, s0), b = posAtS(fp, s1);
  const dx = b.x - a.x, dz = b.z - a.z;
  const l = Math.hypot(dx, dz);
  if (l < 1e-3) return null;
  return { x: dx / l, z: dz / l };
}

function headingAtS(fp, sTarget, halfSpan = 1) {
  const t = tangentAtS(fp, sTarget, halfSpan);
  return t ? bearingDeg(t.x, -t.z) : null;
}

// Nearest path sample to (x, z) between i0 and i1.
function nearestIdx(fp, x, z, i0, i1) {
  const P = fp.positions;
  let best = Math.max(0, Math.min(P.length - 1, i0)), bd = Infinity;
  for (let i = Math.max(0, i0); i <= Math.min(P.length - 1, i1); i++) {
    const d = (P[i].x - x) ** 2 + (P[i].z - z) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

// Straight, level-ish distance flown along `dir` (unit {x, z}) from arc length `startS`,
// going back (sign -1) or forward (+1), until the path turns more than 20° off `dir` or hits `limitS`.
// Steps along `posAtS` in fixed 0.5 m increments so results are invariant to fp sample spacing.
function straightRun(fp, startS, dir, sign, limitS, step = 0.5) {
  const L = fp.totalLength ?? (fp.s?.length ? fp.s[fp.s.length - 1] : 0);
  const lo = sign < 0 ? Math.max(0, limitS ?? 0) : 0;
  const hi = sign > 0 ? Math.min(L, limitS ?? L) : L;
  let curS = Math.max(lo, Math.min(hi, startS));
  let prev = posAtS(fp, curS);
  let dist = 0;
  while (true) {
    const nextS = sign < 0 ? Math.max(lo, curS - step) : Math.min(hi, curS + step);
    if (Math.abs(nextS - curS) < 1e-4) break;
    const next = posAtS(fp, nextS);
    const dx = (next.x - prev.x) * sign;
    const dz = (next.z - prev.z) * sign;
    const l = Math.hypot(dx, dz);
    if (l >= 1e-5 && (dx * dir.x + dz * dir.z) / l < STRAIGHT_COS) break;
    dist += l;
    curS = nextS;
    prev = next;
  }
  return dist;
}

// Continuous arc-length of closest point to (x, z) inside [sLo, sHi], independent of sample spacing.
function nearestS(fp, x, z, i0, i1) {
  const idx = nearestIdx(fp, x, z, i0, i1);
  if (!fp.s) return 0;
  const L = fp.totalLength ?? fp.s[fp.s.length - 1] ?? 0;
  const sLo = Math.max(0, fp.s[Math.max(0, i0)] ?? 0);
  const sHi = Math.min(L, fp.s[Math.min(fp.s.length - 1, i1)] ?? L);
  let bestS = Math.max(sLo, Math.min(sHi, fp.s[idx]));
  let p = posAtS(fp, bestS);
  let bestD2 = (p.x - x) ** 2 + (p.z - z) ** 2;
  for (const h of [0.5, 0.15, 0.04]) {
    for (const sgn of [-1, 1]) {
      const cand = Math.max(sLo, Math.min(sHi, bestS + sgn * h));
      const cp = posAtS(fp, cand);
      const d2 = (cp.x - x) ** 2 + (cp.z - z) ** 2;
      if (d2 < bestD2) { bestD2 = d2; bestS = cand; }
    }
  }
  return bestS;
}

// Open ground round a tree: walk 16 rays out from the crown centre, skip the tree's own canopy, and
// measure to the next tall thing (or grid boundary). Returns { clear, capped } (capped = open past maxR).
export function clearAround(cx, cz, groundAt, topAt, maxR = 30, step = 1) {
  if (typeof groundAt !== 'function' || typeof topAt !== 'function') return null;
  if (!Number.isFinite(topAt(cx, cz, Infinity)) || !Number.isFinite(groundAt(cx, cz))) return null;
  let min = Infinity, capped = true;
  for (let a = 0; a < 16; a++) {
    const ang = (a / 16) * 2 * Math.PI, ux = Math.sin(ang), uz = -Math.cos(ang);
    let canopyEnd = 0, inCanopy = true, found = null, edge = null;
    for (let r = step * 0.5; r <= maxR; r += step) {
      const x = cx + ux * r, z = cz + uz * r;
      const top = topAt(x, z, Infinity), g = groundAt(x, z);
      if (!Number.isFinite(top) || !Number.isFinite(g)) {
        edge = Math.max(0, r - step * 0.5);
        break;
      }
      const tall = top - g >= TALL;
      if (inCanopy) {
        if (tall) canopyEnd = r;
        else inCanopy = false;
      } else if (tall) {
        found = r;
        break;
      }
    }
    let clear;
    if (inCanopy) {
      clear = 0;
      capped = false;
    } else if (found != null) {
      clear = found - canopyEnd;
      capped = false;
    } else if (edge != null) {
      clear = edge - canopyEnd;
      capped = false;
    } else {
      clear = maxR - canopyEnd;
    }
    if (clear < min) min = clear;
  }
  return { clear: Math.max(0, min), capped };
}

function clearText(c) {
  if (!c) return null;
  if (c.clear < 0.5) return 'Tight: obstacles right next to it';
  if (c.clear < 3) return `Tight: only ${fmtM(c.clear)} m clear on one side`;
  if (c.capped) return `${Math.floor(c.clear)}+ m clear all round`;
  return `${Math.floor(c.clear)} m clear all round`;
}

// Same filter the planner uses, so card i lines up with fp.moves[i].
// Name for a trick as this drone can fly it: only the freestyle quad is fast enough to go inverted.
// (lineplan.js swaps the manoeuvre itself the same way.)
export function trickName(xm, profile) {
  if (profile !== 'freestyle5') {
    if (xm?.trick === 'power_loop') return KIND_NAME.over_top;
    if (xm?.trick === 'split_s') return KIND_NAME.drop_turn;
  }
  return xm?.name || null;
}

function filteredMoves(line, half) {
  const raw = line?.moves || [];
  return Number.isFinite(half) ? raw.filter((m) => Math.abs(m[3]) <= half && Math.abs(m[4]) <= half) : raw.slice();
}

function nearestListItem(list, dx, dy, ix, iy, maxD) {
  let best = null, bd = maxD;
  for (const it of list || []) {
    const d = Math.hypot(it[ix] - dx, it[iy] - dy);
    if (d <= bd) { bd = d; best = it; }
  }
  return best;
}

const isArchy = (m) => {
  const xm = m && m.length >= 7 && m[6] && typeof m[6] === 'object' ? m[6] : null;
  const t = xm?.trick || m?.[0];
  return t === 'arch' || t === 'weave';
};

// ---------- cards

// line: v1 or v2 line JSON; fp: buildFlightPath result for it (optional, adds headings, run-ups and
// times); env: { spot (gaps_list, lone_list), groundAt, topAt, half }.
// Returns [{ i, trick, name, diff, colour, title, facts: [string], startT, endT, startS, endS }].
export function moveCards(line, fp, env = {}) {
  const moves = filteredMoves(line, env.half);
  const fpm = fp?.moves || [];
  const beginner = line?.style === 'beginner';
  const cards = [];
  let lastT = 0, lastS = 0;

  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const [kind, , , dx, dy] = m;
    const xm = m.length >= 7 && m[6] && typeof m[6] === 'object' ? m[6] : null;
    const mv = fpm[i] || null;
    const trick = mv?.trick || xm?.trick || kind;
    const name = mv?.name || xm?.name || KIND_NAME[trick] || KIND_NAME[kind] || kind;
    const diff = xm?.diff ?? null;
    const hasFp = Boolean(mv && fp?.positions?.length > 1);
    const x = dx, z = -dy;
    const facts = [];
    let title = name;

    const anchorS = hasFp ? nearestS(fp, x, z, mv.startIdx, Math.max(mv.endIdx, mv.anchorIdx)) : null;
    let entryHeading = null;
    if (hasFp) {
      let entryS = Number.isFinite(mv.startS) ? mv.startS : (fp.s?.[mv.startIdx] ?? 0);
      if (trick === 'dive') {
        // v2 dive sets startIdx at the turning apex over the tree; sample the climb-in approach instead
        const prevMv = fpm[i - 1];
        const prevEndS = prevMv ? (Number.isFinite(prevMv.endS) ? prevMv.endS : (fp.s?.[prevMv.endIdx] ?? 0)) : 0;
        const approachGap = Math.max(0, entryS - prevEndS);
        entryS = Math.max(prevEndS, entryS - Math.min(14, approachGap * 0.5));
      }
      entryHeading = headingAtS(fp, entryS);
    }

    if (trick === 'gap' || trick === 'gap_spin' || (!xm && kind === 'gap')) {
      // v2 carries axis/w/h/gtype; v1 falls back to the nearest gaps_list entry (9-long ones have axis + gtype)
      let axis = xm?.axis, w = xm?.w, h = xm?.h, gtype = xm?.gtype;
      if (!xm) {
        const g = nearestListItem(env.spot?.gaps_list, dx, dy, 4, 5, 10);
        if (g) {
          w = g[2]; h = g[3];
          if (g.length >= 9) { axis = [g[6], g[7]]; gtype = g[8]; }
        }
      }
      const what = [GTYPE[gtype] && gtype !== 'mixed' ? GTYPE[gtype] : null,
        Number.isFinite(w) ? `${fmtM(w)} m wide` : null].filter(Boolean).join(' ');
      const size = [what || null, Number.isFinite(h) ? `${fmtM(h)} m high` : null].filter(Boolean).join(', ');
      if (size) title = `${name} · ${size}`;

      let dir = null, hdg = null;
      const flown = hasFp ? tangentAtS(fp, anchorS, 1) : null;
      if (Array.isArray(axis) && Math.hypot(axis[0], axis[1]) > 1e-6) {
        const l = Math.hypot(axis[0], axis[1]);
        dir = { x: axis[0] / l, z: -axis[1] / l };
        // the axis should already point the way the line flies; trust the flown path if they disagree
        if (flown && flown.x * dir.x + flown.z * dir.z < 0) dir = { x: -dir.x, z: -dir.z };
        hdg = bearingDeg(dir.x, -dir.z);
      } else if (flown) {
        dir = flown;
        hdg = bearingDeg(dir.x, -dir.z);
      }
      if (hdg != null) facts.push(`Fly through heading ${headingText(hdg)}`);
      if (hasFp && dir) {
        // stop at the neighbouring moves so the run-up/exit only counts the free straight
        const prevEndS = fpm[i - 1]
          ? (Number.isFinite(fpm[i - 1].endS) ? fpm[i - 1].endS : (fp.s?.[fpm[i - 1].endIdx] ?? 0))
          : 0;
        const nextStartS = fpm[i + 1]
          ? (Number.isFinite(fpm[i + 1].startS) ? fpm[i + 1].startS : (fp.s?.[fpm[i + 1].startIdx] ?? fp.totalLength))
          : (fp.totalLength ?? fp.s?.[fp.s.length - 1] ?? 0);
        const runUp = straightRun(fp, anchorS, dir, -1, prevEndS);
        const exit = straightRun(fp, anchorS, dir, 1, nextStartS);
        if (runUp >= 1) facts.push(`${Math.round(runUp)} m run-up`);
        if (exit >= 1) facts.push(`Exit straight for ${Math.round(exit)} m`);
      }
      if (trick === 'gap_spin') facts.push('Full yaw spin in the gap, keep the throttle on');
      else if (Number.isFinite(w) && w < 3) facts.push('Tight: under 3 m, go slow and line up early');
    } else if (
      trick === 'orbit' || trick === 'power_loop' || trick === 'split_s' ||
      trick === 'dive' || trick === 'over_top' || trick === 'drop_turn'
    ) {
      let tree = Array.isArray(xm?.tree) ? xm.tree : null;
      if (!tree) {
        const t = nearestListItem(env.spot?.lone_list, dx, dy, 3, 4, 10);
        tree = t ? [t[3], t[4], t[2]] : null;
      }
      const th = tree ? tree[2] : null;
      const cx = tree ? tree[0] : dx, cz = tree ? -tree[1] : z;
      if (Number.isFinite(th)) title = `${name} · ${fmtM(th)} m tree`;
      const treeTxt = Number.isFinite(th) ? `the ${fmtM(th)} m tree` : 'the tree';

      // radius straight from the flown path: ring distance for orbits, half the loop height for loops
      let radius = null;
      if (hasFp && mv.endIdx > mv.startIdx) {
        const P = fp.positions;
        if (trick === 'orbit') {
          const d = [];
          for (let k = mv.startIdx; k <= mv.endIdx; k++) d.push(Math.hypot(P[k].x - cx, P[k].z - cz));
          d.sort((a, b) => a - b);
          radius = d[Math.floor(d.length / 2)];
        } else if (trick === 'power_loop' || trick === 'split_s') {
          let lo = Infinity, hi = -Infinity;
          for (let k = mv.startIdx; k <= mv.endIdx; k++) { lo = Math.min(lo, P[k].y); hi = Math.max(hi, P[k].y); }
          radius = (hi - lo) / 2;
        }
      } else if (trick === 'orbit' && Number.isFinite(th)) {
        radius = Math.max(6, 0.45 * th);
      }

      if (trick === 'orbit') facts.push(radius ? `Circle ${treeTxt} about ${Math.round(radius)} m out` : `Circle ${treeTxt}`);
      else if (trick === 'power_loop') facts.push(`Pull up and loop over the top of ${treeTxt}`);
      else if (trick === 'over_top') facts.push(`Climb smoothly over the top of ${treeTxt} and level out past it`);
      else if (trick === 'split_s') facts.push(`Come in high over ${treeTxt}, half roll, pull through down the side`);
      else if (trick === 'drop_turn') facts.push(`Climb over ${treeTxt}, bank round smoothly and descend back past the side`);
      else facts.push(`Climb over ${treeTxt} and dive down the far side`);
      if (radius && (trick === 'power_loop' || trick === 'split_s')) facts.push(`Loop radius about ${Math.round(radius)} m`);
      if (entryHeading != null) facts.push(`Enter heading ${headingText(entryHeading)}`);
      if (xm || tree) {
        const c = clearText(clearAround(cx, cz, env.groundAt, env.topAt));
        if (c) facts.push(c);
      }
    } else if (trick === 'skim' || kind === 'edge' || kind === 'wall') {
      const edge = EDGE[kind] || 'edge';
      let len = null, hdg = null;
      if (Array.isArray(xm?.from) && Array.isArray(xm?.to)) {
        const ex = xm.to[0] - xm.from[0], ny = xm.to[1] - xm.from[1];
        len = Math.hypot(ex, ny);
        if (len > 1e-3) hdg = bearingDeg(ex, ny);
      } else if (hasFp) {
        hdg = headingAtS(fp, anchorS);
        if (mv.endS > mv.startS) len = mv.endS - mv.startS;
      }
      title = Number.isFinite(len) && len >= 1 ? `${name} · ${Math.round(len)} m along the ${edge}` : `${name} · along the ${edge}`;
      if (hdg != null) facts.push(`Heading ${headingText(hdg)}`);
      const off = beginner || diff === 1 ? 4 : 2;
      if (xm?.side === 1 || xm?.side === -1) facts.push(`${off} m off, edge on your ${xm.side === 1 ? 'left' : 'right'}`);
      else if (xm) facts.push(`${off} m off the edge`);
      else facts.push('Keep low and steady along it');
    } else if (trick === 'arch' || trick === 'weave') {
      if (Number.isFinite(xm?.w) || Number.isFinite(xm?.h)) {
        title = `${name} · ${[Number.isFinite(xm.w) ? `${fmtM(xm.w)} m wide` : null, Number.isFinite(xm.h) ? `${fmtM(xm.h)} m high` : null].filter(Boolean).join(', ')}`;
      }
      // count the run of arches this move sits in
      let a0 = i, a1 = i;
      while (a0 > 0 && isArchy(moves[a0 - 1])) a0--;
      while (a1 < moves.length - 1 && isArchy(moves[a1 + 1])) a1++;
      const n = a1 - a0 + 1;
      let hdg = null;
      const flown = hasFp ? tangentAtS(fp, anchorS, 1.5) : null;
      if (Array.isArray(xm?.axis) && Math.hypot(xm.axis[0], xm.axis[1]) > 1e-6) {
        const l = Math.hypot(xm.axis[0], xm.axis[1]);
        let dir = { x: xm.axis[0] / l, z: -xm.axis[1] / l };
        // arch 2+ weaves alternate direction regardless of raw xm.axis; trust the flown path
        if (flown) {
          const dot = flown.x * dir.x + flown.z * dir.z;
          if (Math.abs(dot) < 0.5) dir = flown;
          else if (dot < 0) dir = { x: -dir.x, z: -dir.z };
        }
        hdg = bearingDeg(dir.x, -dir.z);
      } else if (flown) {
        hdg = bearingDeg(flown.x, -flown.z);
      }
      if (hdg != null) facts.push(`Fly through heading ${headingText(hdg)}`);
      if (n > 1) {
        facts.push(trick === 'weave' ? `${n} arches in a row: weave round the pier between them` : `${n} arches in a row`);
        facts.push(`Arch ${i - a0 + 1} of ${n}`);
      } else {
        facts.push('1 arch');
      }
    } else if (entryHeading != null) {
      facts.push(`Heading ${headingText(entryHeading)}`);
    }

    // times: monotonic, end never before start
    let startT = null, endT = null, startS = null, endS = null;
    if (mv && Number.isFinite(mv.startTime)) {
      startT = Math.max(lastT, mv.startTime);
      endT = Math.max(startT, Number.isFinite(mv.endTime) ? mv.endTime : startT);
      lastT = startT;
      startS = Math.max(lastS, mv.startS ?? 0);
      endS = Math.max(startS, mv.endS ?? startS);
      lastS = startS;
    }

    cards.push({
      i,
      trick,
      name,
      diff,
      colour: mv?.colour || MOVE_COLOUR[trick] || MOVE_COLOUR[kind] || '#ffffff',
      title,
      facts,
      startT,
      endT,
      startS,
      endS,
    });
  }
  return cards;
}

// "Technical · 4 moves · 320 m · ●●●" (dots = hardest move); v1 lines drop what they don't have.
// half: half the 3D tile in metres. Moves outside it aren't flown in 3D, so they aren't counted there.
export function lineSummary(line, half) {
  const moves = filteredMoves(line, half);
  if (!moves.length) return '';
  let maxDiff = 0;
  for (const m of moves) {
    const d = m.length >= 7 && m[6] && typeof m[6] === 'object' ? Number(m[6].diff) : 0;
    if (d > maxDiff) maxDiff = d;
  }
  const parts = [
    STYLE_LABEL[line.style] || null,
    `${moves.length} move${moves.length === 1 ? '' : 's'}`,
    Number.isFinite(line.length_m) && line.length_m > 0 ? `${Math.round(line.length_m / 10) * 10} m` : null,
    dots(Math.min(3, maxDiff)) || null,
  ];
  return parts.filter(Boolean).join(' · ');
}
