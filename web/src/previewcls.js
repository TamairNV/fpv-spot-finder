// Class of a pixel in a 3D preview PNG (spotfinder/export.py write_preview): R = class * 40
// (0 ground, 1 water, 2 road, 3 path, 4 tree, 5 building, 6 bridge/viaduct deck), or R = 10 for a hard
// thing the EA Vegetation Object Model says isn't vegetation (wall, van, shed, mast). 7 * 40 won't fit in
// a byte, and older code reads R = 10 as round(0.25) = ground clutter, which is what it drew before.
export const HARD = 7;

export function decodeCls(r) {
  return r >= 5 && r <= 15 ? HARD : Math.round(r / 40);
}
