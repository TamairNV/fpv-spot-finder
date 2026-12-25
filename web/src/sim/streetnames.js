// What the street under you is called, for the caption. The names come with the squares (key `nm`, docs/world-contract.md). Pure.
const NEAR = 24, HIGH = 110;                // metres from a street's middle, and above the ground, to be "on" it
const STAY = 0.7, SHOW = 3.6, AGAIN = 25;   // seconds over it before it's named, on the screen, and until the same one is worth naming again

/** A square's `nm` as the page keeps it, or null: { in: 'Byker', st: [{ name, p: [x, z, ...] }] }, metres from its middle */
export function readNames(nm) {
  if (!nm || typeof nm !== 'object') return null;
  const st = [];
  for (const [name, ...parts] of Array.isArray(nm.st) ? nm.st.filter(Array.isArray) : []) if (typeof name === 'string') for (const p of parts) if (Array.isArray(p) && p.length > 3 && p.every(Number.isFinite)) st.push({ name, p });
  const where = typeof nm.in === 'string' ? nm.in : '';
  return where || st.length ? { in: where, st } : null;
}

/** The nearest street to a point of its square, within `reach` -> its name, or '' */
export function streetAt(names, x, z, reach = NEAR) {
  let best = '', d = reach;
  for (const { name, p } of names?.st || []) for (let q = 0; q + 3 < p.length; q += 2) {
    const dx = p[q + 2] - p[q], dz = p[q + 3] - p[q + 1], t = Math.max(0, Math.min(1, ((x - p[q]) * dx + (z - p[q + 1]) * dz) / (dx * dx + dz * dz || 1)));
    const e = Math.hypot(x - p[q] - t * dx, z - p[q + 1] - t * dz);
    if (e < d) { d = e; best = name; }
  }
  return best;
}

/** Decides when a name is worth showing. step() -> null: leave the caption as it is, '' to take it away, or { street, area } */
export class Caption {
  constructor() { this.reset(); }

  reset() { this.over = ''; this.since = 0; this.left = 0; this.clock = 0; this.seen = new Map(); this.area = this.current = ''; }

  step(dt, { street = '', area = '', up = 0 }) {
    this.clock += dt;
    if (up > HIGH) street = '';
    // between two streets the last one still counts, so flying along one with bends doesn't start again
    if (street && street !== this.over) { this.over = street; this.since = 0; } else if (street) this.since += dt;
    let out = null;
    if (this.left > 0 && (this.left -= dt) <= 0) out = '';
    const fresh = (k) => !(this.clock - this.seen.get(k) < AGAIN);
    if (street && this.since >= STAY && this.current !== street) {
      this.current = street;
      if (fresh(street)) { out = { street, area }; this.area = area || this.area; this.left = SHOW; }
    } else if (!street && up > HIGH && area && area !== this.area) { this.area = area; if (fresh(`in ${area}`)) { out = { street: '', area }; this.left = SHOW; this.seen.set(`in ${area}`, this.clock); } }
    if (street && street === this.current) this.seen.set(street, this.clock);
    return out;
  }
}
