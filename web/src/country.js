// The words that depend on the country a region is in. Britain asks how far you are from houses (A3), the United
// States whose land you stand on and whether you're near an airport. The pipeline writes `country` in meta.json
// (none = Britain) and puts the US's "share of open land" where Britain has its A3 share, so the same badges, map
// layer and filter work for both. See spotfinder/legal_us.py.

const GB = {
  code: 'gb',
  label: { clear: 'A3 clear', partly: 'Partly A3', sub250: 'Sub-250 g only', nofly: 'No-fly zone' },
  small: { ok: 'A1 ok', owner: 'A1 · check owner' },                       // under 250 g
  strip: { clear: 'A3 CLEAR', part: (pct) => `A3 ${pct}%`, no: 'SUB-250', smallOk: 'A1 OK', smallOwner: 'A1 · owner' },
  partlyBig: (pct) => `Partly A3 (${pct}%)`,
  legend: 'Not A3-clear', legendZone: 'Flight restriction zone',
  layer: ['Not A3-clear', '(5" needs 150 m from houses and parks)'], layerZones: ['Flight restriction zones', '(airports, prisons)'],
  chip: ['A3 clear', 'Only spots that are mostly 150 m clear of houses and parks'],
  laser: 'EA LiDAR',
  lookup: (q) => `Search UK postcodes / towns for “${q}”`, lookupSub: 'Press Enter to jump anywhere in England',
  lookupNone: (q) => `Couldn’t find a UK postcode or place matching “${q}”.`, lookupNoneShort: (q) => `Couldn’t find “${q}” in the UK.`,
  lookupHint: 'UK postcode or town (e.g. M1 1AE, Bristol)', lookupDenied: 'Location permission denied — enter a UK postcode or town below.',
  covers: '1 m LiDAR spot coverage currently covers England.',
  onboard: { freestyle5: 'Open A3 · Gaps & trees', cine5: 'Open A3 · Landmarks & coast', cine85: 'Open A1 · Sub-250 g' },
  licence: 'Over 25 mW on 5.8 GHz needs a UK amateur radio licence.',
};

const US = {
  code: 'us',
  label: { clear: 'Open land', partly: 'Partly open land', sub250: 'Ask the owner', nofly: 'No drones' },
  strip: { clear: 'OPEN LAND', part: (pct) => `OPEN ${pct}%`, no: 'ASK OWNER' },
  partlyBig: (pct) => `Partly open land (${pct}%)`,
  legend: 'Not known to be open land', legendZone: 'No drones, or an airport near',
  layer: ['Not known to be open land', '(private, or rules not checked: ask first)'],
  layerZones: ['No-drone land and airports', '(from the FAA and the land managers)'],
  chip: ['Open land', 'Only spots mostly on public land where hobby flying is allowed as far as we know'],
  laser: 'USGS laser',
  lookup: (q) => `Search US towns and ZIP codes for “${q}”`, lookupSub: 'Press Enter to jump there',
  lookupNone: (q) => `Couldn’t find a US place matching “${q}”.`, lookupNoneShort: (q) => `Couldn’t find “${q}” in the US.`,
  lookupHint: 'US town or ZIP code (e.g. Boulder, 80466)', lookupDenied: 'Location permission denied — enter a US town or ZIP code below.',
  covers: 'this test only covers the area round Boulder and Nederland, Colorado.',
  onboard: { freestyle5: 'Gaps & trees', cine5: 'Landmarks & mountains', cine85: 'Under 250 g · Town & trees' },
  licence: 'In the US, analog video on 5.8 GHz usually needs an amateur radio license.',
};

let now = GB;

/** Called with every region's meta.json. */
export function setCountry(meta) {
  now = meta?.country === 'us' ? US : GB;
  return now;
}
export const words = () => now;
export const isUS = () => now === US;

/** Does this drone's profile look at the land rule (A3 in Britain, open land for every drone in the US)? */
export const landRule = (category) => /A3/.test(category || '') || (isUS() && category === 'Open land');

/** index.html is written for Britain: say the American thing where it differs. */
export function dressPage(doc = document) {
  if (!isUS() || doc.documentElement.dataset.country === 'us') return;
  doc.documentElement.dataset.country = 'us';
  const pair = (sel, [a, b]) => {
    const s = doc.querySelector(sel);
    if (s) { s.firstChild.textContent = `${a} `; const small = s.querySelector('small'); if (small) small.textContent = b; }
  };
  pair('#lyr-legal-row span', US.layer);
  pair('label:has(#lyr-zones) span', US.layerZones);
  const intro = doc.querySelector('#onboard .ob-sub');
  if (intro) intro.textContent = 'A test of Spotter in the United States: laser heights from the USGS, FAA airspace and public land checks, round Boulder and Nederland, Colorado.';
  const more = doc.querySelector('.more-areas');
  if (more) {
    const p = doc.createElement('p');
    p.textContent = 'A test area. Spotter measures every 50 m square with USGS laser data and ranks what’s fun to fly. It checks each spot against the FAA’s airspace and the public land we know the drone rules of. It doesn’t know temporary flight restrictions: check those yourself before every flight.';
    more.replaceChildren(p);
  }
}

// One rule for every drone there: whose land it is, and the airspace (spotfinder/legal_us.py).
export function usVerdicts(meta, hit, zoneNames) {
  const flags = Object.entries(meta.flag_bits).filter(([bit]) => hit.flags & Number(bit)).map(([, t]) => t);
  const zone = zoneNames.length ? ` (${zoneNames.join(', ')})` : '';
  const no = hit.code === 1 || hit.code === 2;
  return { flags, verdicts: [{ who: 'Any drone', ok: hit.code === 0, text: `${meta.legal_codes[hit.code]}${no ? zone : ''}` }] };
}
