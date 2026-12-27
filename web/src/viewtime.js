import SunCalc from 'suncalc';

const UP = 8 * Math.PI / 180, WINTER = 25 * Math.PI / 180;

/** The time of day a 3D view opens at: now, unless the sun is too low to see the place by. Then midday in winter, the golden hour for the rest of the year */
export function viewTime(now, date, lat, lon) {
  const high = (d) => SunCalc.getPosition(d, lat, lon).altitude;
  if (high(now) >= UP) return now;
  const t = SunCalc.getTimes(date, lat, lon);
  return high(t.solarNoon) < WINTER || Number.isNaN(+t.goldenHour) ? t.solarNoon : t.goldenHour;
}
