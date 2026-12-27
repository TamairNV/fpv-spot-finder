import * as THREE from 'three';
import { PAINT } from './cars.js';
import { BODIES, KINDS, bodyGeometry } from './carbody.js';
import { MAJOR, MINOR } from './roads.js';          // strokes with `up` run over bridges and carry their heights, y (deckroads.js)

const cell = x => Math.floor(x / 24);
const key = (i, j, up) => i * 100003 + j + (up ? 5e11 : 0);          // what's on a bridge never meets what runs under it
const clamp = (v, r) => Math.max(-r, Math.min(r, v));
const dot = (a, b) => a.dx * b.dx + a.dz * b.dz;

function node(x, z) {
  return { x, z, out: [], owner: null, until: 0 };
}

// clear of what's parked along the kerb; one way: in the middle, or in the left lane where there are two or three
const besides = (road) => (road.one ? (road.w > 10 ? road.w / 3 : road.w > 6.5 ? road.w / 4 : 0) : Math.max(0.95, road.w * (road.w < 6.5 ? 0.18 : 0.25)));

// no: against the traffic of a one-way road. It's there so that every lane has one beside it, but nothing drives on it
function lane(a, b, road, len, no = false) {
  const dx = (b.x - a.x) / len, dz = (b.z - a.z) / len, side = besides(road);
  const l = { a, b, dx, dz, len, side, x: a.x + dz * side, z: a.z - dx * side,
    major: road.kind === MAJOR, top: road.fast ? (road.one ? 24 : 18) : road.kind === MAJOR ? 13 : 8.5, no, back: null, through: null, wait: 0, lead: null, loose: false, weight: 0, lo: 0, hi: 0, up: false, y0: 0, y1: 0 };
  a.out.push(l);
  return l;
}

// What each colour of car is, so that a car stays what it is: one van in ten, and a white one
const MAKE = [0, 3, 0, 2, 1, 0, 1, 0, 2, 0, 2, 1], SIZE = KINDS.map((k) => { const { l, w, h } = BODIES[k]; return { l, w, h }; });

export class Roads {
  constructor(list) {
    const grid = new Map(), vertices = [], lanes = this.lanes = [];
    // Snap all vertices, but only stroke ends can cut an unrelated segment at a T junction.
    for (const s of list) {
      if ((s.kind !== MAJOR && s.kind !== MINOR) || s.w < 4.5 || s.p.length < 4) continue;
      for (let i = 0; i < s.p.length; i += 2) {
        const x = s.p[i], z = s.p[i + 1], tip = i === 0 ? 0 : i === s.p.length - 2 ? 1 : 2;
        const up = Boolean(s.up) && !s.on?.[tip];          // its end on the ground is a place on the ground
        const y = up ? s.y[i / 2] : NaN, level = (n) => !up || Math.abs(n.y - y) < 1.2;          // two roads up there, one over the other
        let best = null, d = 2.25;
        for (let u = cell(x - 1.5); u <= cell(x + 1.5); u++) {
          for (let v = cell(z - 1.5); v <= cell(z + 1.5); v++) {
            const bucket = grid.get(key(u, v, up));
            if (bucket) for (const n of bucket) {
              const r = (x - n.x) ** 2 + (z - n.z) ** 2;
              if (r <= d && level(n)) { best = n; d = r; }
            }
          }
        }
        if (!best) {
          best = node(x, z); best.y = y;
          const k = key(cell(x), cell(z), up);
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push(best);
        }
        if (i === 0 || i === s.p.length - 2) best.end = true;
        vertices.push(best);
      }
    }
    let e = 0;
    for (const s of list) {
      if ((s.kind !== MAJOR && s.kind !== MINOR) || s.w < 4.5 || s.p.length < 4) continue;
      const p = s.p;
      let a = vertices[e++];
      for (let i = 2; i < p.length; i += 2) {
        const b = vertices[e++];
        const x = a.x, z = a.z, dx = b.x - x, dz = b.z - z, ll = dx * dx + dz * dz;
        if (!ll) continue;
        const ya = s.up ? s.y[i / 2 - 1] : 0, yb = s.up ? s.y[i / 2] : 0;
        const cuts = [], low = Math.min(z, b.z) - 1.5, high = Math.max(z, b.z) + 1.5;
        for (let u = cell(Math.min(x, b.x) - 1.5); u <= cell(Math.max(x, b.x) + 1.5); u++) {
          for (let v = cell(low); v <= cell(high); v++) {
            const bucket = grid.get(key(u, v, s.up));
            if (!bucket) continue;
            for (const n of bucket) {
              if (!n.end || n === a || n === b) continue;
              const t = ((n.x - x) * dx + (n.z - z) * dz) / ll;
              if (s.up && Math.abs(ya + (yb - ya) * t - n.y) > 1.2) continue;
              if (t <= 0) continue;
              if (t < 1 && (n.x - x - t * dx) ** 2 + (n.z - z - t * dz) ** 2 <= 2.25) cuts.push({ n, t });
            }
          }
        }
        if (cuts.length) cuts.sort((a, b) => a.t - b.t);
        let at = 0;
        for (let j = 0; j <= cuts.length; j++) {
          const from = at; at = j === cuts.length ? 1 : cuts[j].t;
          const n = j === cuts.length ? b : cuts[j].n, len = Math.sqrt((n.x - a.x) ** 2 + (n.z - a.z) ** 2);
          if (len < 0.01) continue;
          if (a.out.some(l => l.b === n)) { a = n; continue; }
          const f = lane(a, n, s, len), r = lane(n, a, s, len, Boolean(s.one));
          if (s.up) { f.up = r.up = true; f.y0 = r.y1 = ya + (yb - ya) * from; f.y1 = r.y0 = ya + (yb - ya) * at; }
          f.back = r; r.back = f; lanes.push(f, r); a = n;
        }
      }
    }
    for (const l of lanes) {
      const out = l.b.out; if (l.b.meet === undefined) l.b.meet = out.length > 2 && out.reduce((k, n) => k + !n.back.no, 0) > 1;          // more than one way in: they have to take turns
      if (l.b.meet) {
        l.wait = Math.min(4, Math.max(0, l.len - 10));
        for (const n of out) if (n !== l.back && dot(n, l.back) > 0.85) l.wait = 6;
      }
      if (out.length === 2) { l.through = out[0] === l.back ? out[1] : out[0]; if (l.through.no) l.through = null; }
    }
    // A cul-de-sac can have several bends before the end.
    for (const l of lanes) if (l.b.out.every((n) => n === l.back || n.no)) {
      let p = l;
      while (p) {
        p.loose = true;
        const out = p.a.out;
        p = out.length === 2 ? (out[0] === p ? out[1] : out[0]).back : null; if (p?.loose) break;
      }
    }
  }
}

/** The strokes with the stretches taken out where something stands in the way of a car: a pier, a deck too low, a house the map has on the
 * road. hit(x, z, y): is there anything at bonnet height? y is the deck's height, undefined on the ground */
export function clearRoads(list, hit) { const w = probeRoads(list, hit); for (;;) { const r = w.next(); if (r.done) return r.value; } }

/** The same a little at a time: it stops after every few metres, so that a whole neighbourhood can be spread over many pictures */
export function* probeRoads(list, hit) {
  const out = [], STEP = 0.8, CRUMB = 12;          // closer together than what's looked for is wide; what's left between two obstacles must be longer than this
  for (const r of list) {
    if ((r.kind !== MAJOR && r.kind !== MINOR) || r.w < 4.5) { out.push(r); continue; }
    const side = besides(r), only = r.one, s = [];
    for (let q = 0; q + 3 < r.p.length; q += 2) {
      const x = r.p[q], z = r.p[q + 1], dx = r.p[q + 2] - x, dz = r.p[q + 3] - z, l = Math.hypot(dx, dz), n = Math.max(1, Math.ceil(l / STEP)), last = q + 5 >= r.p.length;
      if (!l) continue;
      for (let i = 0; i < n + (last ? 1 : 0); i++) {
        const u = x + (dx * i) / n, w = z + (dz * i) / n, y = r.y ? r.y[q / 2] + ((r.y[q / 2 + 1] - r.y[q / 2]) * i) / n : undefined, ox = (dz / l) * side, oz = (-dx / l) * side;
        if (i % 16 === 15) yield;
        s.push([u, w, y, i === 0 || i === n, hit(u + ox, w + oz, y) || (!only && hit(u - ox, w - oz, y))]);
      }
    }
    yield;
    if (!s.some((k) => k[4])) { out.push(r); continue; }
    for (let a = 0; a < s.length; a++) {
      if (s[a][4]) continue;
      let b = a; while (b + 1 < s.length && !s[b + 1][4]) b++;
      const run = s.slice(a, b + 1).filter((k, i) => k[3] || i === 0 || i === b - a);
      let long = 0; for (let k = 1; k < run.length; k++) long += Math.hypot(run[k][0] - run[k - 1][0], run[k][1] - run[k - 1][1]);
      if (run.length > 1 && long > CRUMB) out.push({ ...r, p: Float32Array.from(run.flatMap((k) => [k[0], k[1]])), ...(r.y ? { y: Float32Array.from(run, (k) => k[2]), on: [a === 0 && r.on?.[0], b === s.length - 1 && r.on?.[1]] } : {}) });
      a = b;
    }
  }
  return out;
}

const PATIENCE = 12;          // seconds a car waits for somebody on foot
// How far ahead a car looks: from there it can still stop as gently as step() brakes (v * v / 6), a car's length and the wait at a junction included
const sight = (v) => Math.max(36, (v * v) / 6 + 14);

function choose(l, random) {
  if (l.through) return l.through;
  const out = l.b.out;
  let pick = null, total = 0, loose = true;
  for (let i = 0; i < out.length; i++) {
    const n = out[i];
    if (n === l.back || n.no || (!loose && n.loose)) continue;
    if (loose && !n.loose) { loose = false; total = 0; }
    const w = 0.05 + (1 + dot(l, n)) ** 2;
    total += w;
    if (random() * total < w) pick = n;
  }
  return pick || l.back;
}

// A lane that leads to this one
function before(l, random) {
  const from = l.a.out.filter((n) => n !== l && !n.back.no);
  return from.length ? from[Math.floor(random() * from.length)].back : l.back;
}

function trim(l, n) {
  if (n.no) return 0;          // straight on to the end, no turning back
  return Math.min(l.len * 0.48, n.len * 0.48, n === l.back ? Math.max(1, l.side * Math.PI / 2) : 6);
}

function corner(l, n) {
  if (n.no) return Infinity;
  if (n === l.back) return 1.8;
  const bend = Math.sqrt(Math.max(0, (1 - dot(l, n)) / 2));
  return Math.max(1, Math.sqrt(2.5 * trim(l, n) * (1 - bend * bend) / Math.max(0.001, bend)));
}

// Round the last and first few metres of a pair of lanes together.
function pose(c, dt, ground) {
  let l = c.l, n = c.next, s = c.s - l.len;
  if (c.s < trim(c.prev, l)) { n = l; l = c.prev; s = c.s; }
  const r = trim(l, n);
  let x = c.l.x + c.s * c.l.dx, z = c.l.z + c.s * c.l.dz, yaw = Math.atan2(c.l.dz, c.l.dx);
  if (Math.abs(s) < r) {
    const t = (s + r) / (2 * r), u = 1 - t;
    if (n === l.back) {
      const angle = t * Math.PI, along = l.len - r + l.side * Math.sin(angle), across = l.side * (1 - Math.cos(angle));
      x = l.x + along * l.dx - across * l.dz; z = l.z + along * l.dz + across * l.dx;
      yaw = Math.atan2(l.dz, l.dx) + angle;
    } else {
      const ax = l.x + l.len * l.dx, az = l.z + l.len * l.dz;
      const blend = t * t * (3 - 2 * t);
      x = ax + blend * (n.x - ax) + r * (t * t * n.dx - u * u * l.dx);
      z = az + blend * (n.z - az) + r * (t * t * n.dz - u * u * l.dz);
      yaw = Math.atan2(u * l.dz + t * n.dz, u * l.dx + t * n.dx);
    }
  }
  const delta = yaw - c.yaw;
  c.yaw = dt ? c.yaw + clamp(Math.atan2(Math.sin(delta), Math.cos(delta)), dt * 2.4) : yaw;
  // A newly loaded square can move a join or turn a dead end into a through road.
  const travel = dt * Math.max(18, c.v * 1.4), dist = Math.sqrt((x - c.x) ** 2 + (z - c.z) ** 2);
  if (dt && dist > travel) { x = c.x + (x - c.x) * travel / dist; z = c.z + (z - c.z) * travel / dist; }
  c.x = x; c.z = z;
  const dx = Math.cos(c.yaw) * 1.4, dz = Math.sin(c.yaw) * 1.4;
  const on = c.l, y = on.up ? on.y0 + (on.y1 - on.y0) * Math.min(1, c.s / on.len) : ground(x, z);
  const slope = on.up ? Math.atan2(on.y1 - on.y0, on.len) : Math.atan2(ground(x + dx, z + dz) - ground(x - dx, z - dz), 2.8);
  if (Number.isFinite(y)) c.y = dt ? c.y + clamp((y - c.y) * Math.min(1, dt * 15), dt * 6) : y;
  if (Number.isFinite(slope)) c.pitch = dt ? c.pitch + clamp(slope - c.pitch, dt) : slope;
}

// Include the two-metre rematching tolerance so each car needs just one lookup.
function laneGrid(lanes) {
  const grid = new Map();
  for (const l of lanes) {
    const x = l.x + l.len * l.dx, z = l.z + l.len * l.dz;
    for (let i = cell(Math.min(l.x, x) - 2); i <= cell(Math.max(l.x, x) + 2); i++) {
      for (let j = cell(Math.min(l.z, z) - 2); j <= cell(Math.max(l.z, z) + 2); j++) {
        const k = key(i, j);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(l);
      }
    }
  }
  return grid;
}

export class Traffic {
  constructor({ groundAt, seed = 9, max = 60 }) {
    this.ground = groundAt;
    this.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    this.n = this.time = 0;
    this.lastX = this.lastZ = NaN;
    this.first = true; this.lanes = []; this.pool = []; this.refresh = 0;
    this.folk = null;          // people on foot (walkers.js): cars stop for one who is on the road
    this.pos = new Float32Array(max * 3); this.dir = new Float32Array(max * 4);
    this.tint = new Uint8Array(max); this.speed = new Float32Array(max);
    this.cars = Array.from({ length: max }, () => ({ l: null, prev: null, next: null, s: 0, v: 0, pace: 0,
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0, colour: 0, junction: null, exit: null, ticket: Infinity, stop: 0, wait: 0, behind: null, advance: 0, withdrawn: false, kept: 0, fedUp: false }));
  }

  setRoads(list) {
    const { lanes } = new Roads(list), up = (l, s) => l.y0 + (l.y1 - l.y0) * (s / (l.len || 1));
    const grid = this.n ? laneGrid(lanes) : null;
    this.lanes = lanes; this.pool = new Array(lanes.length); this.refresh = 0; this.setGates(this.gates || []);
    for (let i = 0; i < this.n; i++) {
      const c = this.cars[i], old = c.l;
      const x = old.x + c.s * old.dx, z = old.z + c.s * old.dz;
      let best = 4, found = null, along = c.s;
      for (const l of grid.get(key(cell(x), cell(z))) || []) {
        if (l.x === old.x && l.z === old.z && l.len === old.len && l.dx === old.dx && l.dz === old.dz && l.up === old.up && !(l.up && Math.abs(up(l, c.s) - up(old, c.s)) > 1.2)) {
          found = l; along = c.s; break;
        }
        if (l.no || dot(old, l) < 0.9 || old.up !== l.up) continue;
        const s = Math.max(0, Math.min(l.len, (x - l.x) * l.dx + (z - l.z) * l.dz));
        if (l.up && Math.abs(up(l, s) - up(old, c.s)) > 1.2) continue;          // another bridge, over or under it
        const d = (x - l.x - s * l.dx) ** 2 + (z - l.z - s * l.dz) ** 2;
        if (d < best) { found = l; best = d; along = s; }
      }
      // Let a car on a withdrawn square finish out of sight.
      c.withdrawn = !found;
      if (!found) continue;
      c.l = found; c.s = along;
      const next = found.b.out.find(l => l.b.x === c.next.b.x && l.b.z === c.next.b.z);
      c.next = next && !next.no && next !== found.back && (!next.loose || found.b.out.every(l => l === found.back || l.loose)) ? next : choose(found, this.random);
      c.prev = found.a.out.find(l => l.b.x === c.prev.a.x && l.b.z === c.prev.a.z)?.back || before(found, this.random); if (c.prev.no) c.prev = before(found, this.random);
      if (c.junction) {
        let approach = found, d = found.len - c.s;
        while (approach.through && d < 36) { approach = approach.through; d += approach.len; }
        if (approach.b.x !== c.junction.x || approach.b.z !== c.junction.z) c.junction = null;
        else {
          if (c.junction.owner === c) { approach.b.owner = c; approach.b.until = c.junction.until; }
          const exit = c.exit;
          c.junction = approach.b;
          c.exit = approach === found ? c.next : approach.b.out.find(l => l.b.x === exit.b.x && l.b.z === exit.b.z) || choose(approach, this.random);
        }
      }
      if (old.b.owner === c) { found.b.owner = c; found.b.until = old.b.until; }
      if (old.a.owner === c) { found.a.owner = c; found.a.until = old.a.until; }
    }
  }

  /** Level crossings (crossings.js): cars stop in front of one that is shut */
  setGates(list) {
    this.gates = list;
    for (const l of this.lanes) {
      l.gates = null; if (l.up) continue;
      for (const g of list) {
        const x = g.x - l.a.x, z = g.z - l.a.z, s = x * l.dx + z * l.dz;
        if (s > 0 && s <= l.len && Math.abs(x * l.dz - z * l.dx) < 3 && Math.abs(l.dx * g.dx + l.dz * g.dz) > 0.7) (l.gates ||= []).push({ g, s: s - g.reach + 3.4, over: s + g.reach + 9 });          // where a car has to stop for it, and the room it needs to be off it again
      }
    }
  }

  nearby(x, z) {
    let total = 0, count = 0;
    for (let i = 0; i < this.lanes.length; i++) {
      const l = this.lanes[i], dx = x - l.x, dz = z - l.z, t = dx * l.dx + dz * l.dz;
      const r = Math.sqrt(260 ** 2 - (dx * l.dz - dz * l.dx) ** 2);
      l.lo = Math.max(0, t - r); l.hi = Math.min(l.len, t + r);
      if (!(l.hi > l.lo)) continue;
      if (l.no) continue;
      total += (l.hi - l.lo) / (l.major ? 140 : 360);
      l.weight = total; this.pool[count++] = l;
    }
    this.count = count; this.total = total; this.refresh = this.time + 0.4;
    this.eyeX = x; this.eyeZ = z;
  }

  fill(x, z) {
    const random = this.random, want = Math.min(this.cars.length, Math.round(this.total));
    for (let tries = this.first ? want * 12 : 8; this.n < want && tries > 0; tries--) {
      const w = random() * this.total;
      let a = 0, b = this.count - 1;
      while (a < b) { const m = (a + b) >> 1; if (this.pool[m].weight < w) a = m + 1; else b = m; }
      const c = this.cars[this.n], l = this.pool[a];
      c.s = l.lo + random() * (l.hi - l.lo);
      if ((l.a.out.length !== 2 && c.s < 7) || (l.b.out.length !== 2 && l.len - c.s < 7)) continue;
      c.l = l; c.next = choose(l, random); c.prev = before(l, random);
      c.pitch = c.y = 0;
      pose(c, 0, this.ground);
      const d = (c.x - x) ** 2 + (c.z - z) ** 2;
      if (this.gates?.some((g) => (g.x - c.x) ** 2 + (g.z - c.z) ** 2 < (g.reach + 16) ** 2)) continue;          // none appears on a level crossing
      if (d > 260 ** 2 || d < (this.first ? 30 : 200) ** 2 || !(l.up || Number.isFinite(this.ground(c.x, c.z)))) continue;
      let free = true;
      for (let j = 0; j < this.n; j++) {
        const p = this.cars[j];
        if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 12 ** 2) { free = false; break; }
      }
      if (!free) continue;
      c.colour = Math.floor(random() ** 1.3 * PAINT.length);
      c.pace = 0.9 + random() * 0.2;
      c.v = Math.min(5 * c.pace, corner(l, c.next), corner(c.prev, l));
      c.ticket = Infinity; c.junction = null; c.withdrawn = c.gone = c.fedUp = false; c.kept = 0;
      this.write(this.n++);
    }
    if (this.n) this.first = false;
  }

  write(i) {
    const c = this.cars[i], p = i * 3, q = i * 4;
    this.pos[p] = c.x; this.pos[p + 1] = c.y; this.pos[p + 2] = c.z;
    const a = Math.sin(-c.yaw / 2), b = Math.cos(c.yaw / 2), h = Math.sin(c.pitch / 2), k = Math.cos(c.pitch / 2);
    this.dir[q] = a * h; this.dir[q + 1] = a * k; this.dir[q + 2] = b * h; this.dir[q + 3] = b * k;
    this.tint[i] = c.colour; this.speed[i] = c.v;
  }

  step(dt, x, z) {
    this.time += dt;
    if ((x - this.lastX) ** 2 + (z - this.lastZ) ** 2 > 120 ** 2) {
      for (let i = 0; i < this.lanes.length; i++) this.lanes[i].a.owner = null;
      this.n = 0;
      this.first = true;
    }
    this.lastX = x; this.lastZ = z;
    if (this.time >= this.refresh || (x - this.eyeX) ** 2 + (z - this.eyeZ) ** 2 > 100) this.nearby(x, z);
    // Chain cars on each occupied lane. Look through short pieces of road to the next junction.
    for (let i = 0; i < this.n; i++) {
      const c = this.cars[i], l = c.l;
      if (c.gone || (c.x - x) ** 2 + (c.z - z) ** 2 > (c.withdrawn ? 200 : 260) ** 2) {
        if (c.junction?.owner === c) c.junction.owner = null;
        this.cars[i] = this.cars[--this.n]; this.cars[this.n] = c; i--; continue;
      }
      c.behind = l.lead; l.lead = c;
      let p = l, d = l.len - c.s;
      const far = sight(c.v);
      while (p.through && d < far) { p = p.through; d += p.len; }
      const junction = d < far && p.b.meet ? p.b : null;
      if (junction !== c.junction) {
        c.junction = junction; c.ticket = junction ? this.time : Infinity;
        c.exit = !junction ? null : p === l ? c.next : choose(p, this.random);
      }
      c.stop = d; c.wait = p.wait;
    }
    for (let i = 0; i < this.n; i++) {
      const c = this.cars[i], l = c.l, n = c.next, end = c.junction;
      let gap = Infinity, free = Infinity, held = null, target = c.pace * l.top;
      if (c.s < trim(c.prev, l)) target = Math.min(target, corner(c.prev, l));
      let p = l, next = n, d = -c.s;
      const see = sight(c.v) + 10;
      while (d < see) {
        for (let b = p.lead; b; b = b.behind) {
          if (b !== c && b.s + d > 0) { gap = Math.min(gap, b.s + d); free = Math.min(free, b.s + d + b.v * 1.5); }
        }
        // one that can't stop any more drives on, and so does one that's already past the arm
        if (p.gates) for (const { g, s, over } of p.gates) if (s + d - 6.5 > (c.v * c.v) / 7.5 - 0.4) { if (g.shut) { gap = Math.min(gap, s + d); free = Math.min(free, s + d); } if (!held) held = [s + d, over + d]; }
        d += p.len;
        if (!next) break;
        const limit = Math.min(corner(p, next), c.pace * next.top);
        target = Math.min(target, Math.sqrt(limit ** 2 + 6 * Math.max(0, d - trim(p, next))));
        p = next; next = p.through || (p.b === end ? c.exit : null);
      }
      // At a shallow fork the two approaches can share tarmac for several metres.
      const u = Math.cos(c.yaw), v = Math.sin(c.yaw);
      for (let j = 0; j < this.n; j++) {
        const b = this.cars[j], dx = b.x - c.x, dz = b.z - c.z;
        if (dx * dx + dz * dz > 144 || Math.abs(b.y - c.y) > 3 || Math.abs(dx * v - dz * u) > 2.1) continue;
        const ahead = dx * u + dz * v;
        if (ahead > 0 && Math.cos(b.yaw - c.yaw) > 0.85) gap = Math.min(gap, ahead + 1.5);
      }
      // for somebody on the road, but not for ever: a path may run along it
      let kept = false;
      if (this.folk) for (const b of this.folk) if (b.road || b.with?.road) {
        const dx = b.x - c.x, dz = b.z - c.z, ahead = dx * u + dz * v;
        if (ahead > 0.5 && ahead < sight(c.v) && Math.abs(dx * v - dz * u) < 2.4 && Math.abs(b.y - c.y) < 3) { const slow = Math.sqrt(6 * Math.max(0, ahead - 4)); kept ||= slow < 2.5; if (!c.fedUp) target = Math.min(target, slow); }
      }
      c.kept = kept ? c.kept + dt : Math.max(0, c.kept - dt); c.fedUp = c.fedUp ? kept : c.kept > PATIENCE;
      // Reserve the crossing until the tail clears it. Expire stalled claims and old tickets.
      if (end) {
        const owner = end.owner;
        if (end.until < this.time || (owner && owner.junction !== end && (owner.x - end.x) ** 2 + (owner.z - end.z) ** 2 > 36)) end.owner = null;
        if (!end.owner && gap > 6.6 && gap >= c.stop) {          // not past a car that is still in front of it, nor through a shut crossing
          let first = true;
          for (let j = 0; j < this.n; j++) {
            const b = this.cars[j];
            if (b.junction === end && this.time - b.ticket < 8 && (b.ticket < c.ticket || (b.ticket === c.ticket && b.stop < c.stop))) { first = false; break; }
          }
          if (first) { end.owner = c; end.until = this.time + 10; }
        }
        if (end.owner !== c) { gap = Math.min(gap, c.stop - c.wait); free = Math.min(free, c.stop - c.wait); }
      }
      if (held && free > held[0] && free < held[1]) gap = Math.min(gap, held[0]);          // no room beyond the level crossing yet: wait in front of it
      const room = Math.max(0, gap - 6.5);
      target = Math.min(target, Math.sqrt(6 * room), room * 1.5);
      c.v += Math.max(-4 * dt, Math.min(2.3 * dt, target - c.v));
      c.advance = Math.min(room, dt * c.v);
    }
    for (let i = 0; i < this.n; i++) {
      const c = this.cars[i];
      c.l.lead = null;
      c.s += c.advance;
      while (c.s >= c.l.len) {
        if (c.next.no) { c.s = c.l.len; c.gone = true; break; }          // the end of a one-way road, as far as it is known
        c.s -= c.l.len; c.prev = c.l; c.l = c.next;
        c.next = c.l.b === c.junction && !c.exit.no ? c.exit : choose(c.l, this.random);
      }
      if (dt) pose(c, dt, this.ground);
      this.write(i);
    }
    this.fill(x, z);
  }

  hit(x, y, z, r) {
    for (let i = 0; i < this.n; i++) {
      const c = this.cars[i], b2 = SIZE[MAKE[c.colour]], dx = x - c.x, dy = y - c.y, dz = z - c.z;
      const a = Math.cos(c.yaw), b = Math.sin(c.yaw), u = a * dx + b * dz;
      const h = Math.sin(c.pitch), k = Math.cos(c.pitch);
      const ex = Math.max(0, Math.abs(k * u + h * dy) - b2.l / 2 - 0.02), ey = Math.max(0, Math.abs(k * dy - h * u - b2.h / 2) - b2.h / 2);
      const ez = Math.max(0, Math.abs(a * dz - b * dx) - b2.w / 2);
      if (ex * ex + ey * ey + ez * ez <= r * r) return i;
    }
    return -1;
  }
}

export function trafficMesh(max, mat) {
  const group = new THREE.Group();
  for (const k of KINDS) {
    const mesh = new THREE.InstancedMesh(bodyGeometry(k), mat, max);
    mesh.receiveShadow = true; mesh.frustumCulled = false; mesh.count = 0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.userData.tint = new Uint8Array(max).fill(255);
    mesh.userData.pose = new Float32Array(max * 7).fill(NaN);
    group.add(mesh);
  }
  return group;
}

const matrix = new THREE.Matrix4(), rotation = new THREE.Quaternion(), centre = new THREE.Vector3();
const size = new THREE.Vector3(), colour = new THREE.Color();

export function place(group, cars) { group.children.forEach((mesh, make) => put(mesh, make, cars)); }

function put(mesh, make, { n, pos, dir, tint }) {
  const cache = mesh.userData;
  let moved = false, painted = false, at = 0;
  for (let i = 0; i < n; i++) {
    if (MAKE[tint[i]] !== make) continue;
    let changed = false;
    for (let j = 0; j < 7; j++) {
      const v = j < 3 ? pos[i * 3 + j] : dir[i * 4 + j - 3], k = at * 7 + j;
      if (cache.pose[k] !== v) { cache.pose[k] = v; changed = true; }
    }
    if (changed) {
      const { l, h, w } = SIZE[make];
      mesh.setMatrixAt(at, matrix.compose(centre.fromArray(pos, i * 3), rotation.fromArray(dir, i * 4), size.set(l, h, w)));
      moved = true;
    }
    if (cache.tint[at] !== tint[i]) {
      cache.tint[at] = tint[i]; mesh.setColorAt(at, colour.set(PAINT[tint[i]])); painted = true;
    }
    at++;
  }
  mesh.count = at;
  if (moved) mesh.instanceMatrix.needsUpdate = true;
  if (painted) mesh.instanceColor.needsUpdate = true;
}
