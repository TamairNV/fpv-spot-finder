// Times to beat on a line: bronze, silver, gold, worked out from the line itself. And the line of the day. Pure.
// The speeds are a guess at a good pilot's until enough people have flown them.
export const MEDALS = ['', 'Bronze', 'Silver', 'Gold'];
const PACE = { freestyle5: 13, cine5: 11, cinewhoop35: 8, whoop85: 8 };          // m/s, for gold
const TURN_S = 1.8, GAP_S = 0.35, OFF_S = 2, EASIER = [0, 1.9, 1.35, 1];

/** course: buildCourse(); plan: seconds the drawn line takes one way -> [bronze, silver, gold] in seconds */
export function parTimes(course, plan, quad) {
  const legs = course.laps ? course.laps * 2 : 1, gaps = course.rings.filter((r) => r.gap).length;
  const gold = Math.max(course.length / (PACE[quad] || 10), 0.75 * (plan || 0) * legs) + TURN_S * (legs - 1) + GAP_S * gaps + OFF_S;
  return [1, 2, 3].map((k) => Math.ceil(gold * EASIER[k] * 2) / 2);
}

/** 0 none, 1 bronze, 2 silver, 3 gold */
export const medalFor = (t, par) => (!(t > 0) ? 0 : t <= par[2] ? 3 : t <= par[1] ? 2 : t <= par[0] ? 1 : 0);

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); h ^= h >>> 15; h = Math.imul(h, 2246822507); return (h ^ (h >>> 13)) >>> 0; }

/** The same line for everybody with this drone on this day (YYYY-MM-DD, British time), or null. From the better half of the spots with a proper line */
export function lineOfTheDay(features, day) {
  const ok = features.map((f) => f.properties).filter((p) => p?.preview?.file && (p.stats?.line_moves || 0) >= 3).sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)));
  let best = null, low = Infinity;
  for (const p of ok.slice(0, Math.max(12, Math.ceil(ok.length / 2)))) { const h = hash(`${day}|${p.id}`); if (h < low) { low = h; best = p; } }
  return best && { id: best.id, title: best.title || 'Unnamed place', where: best.locality || '', at: features.find((f) => f.properties === best).geometry?.coordinates || null };
}

export const today = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
