// The land owner's rule in one short line, for the top of the spot sheet. The full text is in the legal box further
// down, folded away at first, so a spot could read "A3 clear" with a drone ban out of sight.
// Keys are how the pipeline's flag texts start (spotfinder/legal.py FLAG_TEXT); strictest first.
const OWNERS = [
  ['MOD / military', 'Military land: keep out'],
  ['National Trust', 'National Trust land: no take-off without a permit'],
  ['English Heritage', 'English Heritage site: no take-off or landing on it'],
  ['North Tyneside open space', 'The council bans drones on its parks and beaches here'],
  ['County Durham open space', 'On council land here you need a drone licence'],
  ['Forestry England', 'Forestry England land: ask them first'],
  ['Woodland Trust', 'Woodland Trust land: ask them first'],
  ['Golf course', 'Golf course: private land'],
  ['Quarry', 'Quarry: private site'],
  ['Military or closed government', 'Military or closed government land: keep out'],
  ['Not mapped as public', 'Ask the owner: it isn’t mapped as public land'],
  ['Public land whose drone', 'Public land, drone rules not checked: ask first'],
  ['Near an airport', 'Near an airport: get LAANC approval first'],
  ['National forest', 'National forest: check its own orders'],
];

/** The strictest owner rule touching this spot, and how many more there are. Null when there's none. */
export function ownerNote(flags) {
  const hits = OWNERS.filter(([k]) => (flags || []).some((f) => f.startsWith(k)));
  return hits.length ? { text: hits[0][1], more: hits.length - 1 } : null;
}
