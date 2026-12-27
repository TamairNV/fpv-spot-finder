# 3D models

## pilot-1.glb: the pilot

| | |
|---|---|
| What | A person in outdoor clothes with FPV goggles and a radio, 16,700 triangles near, 4,700 from a distance |
| Based on | MakeHuman base mesh and shapes, and from its system asset pack: `male1591` (body), `male_casualsuit05` (jacket, shirt, jeans), `shoes02`, `short02` (hair), `young_caucasian_male2` (skin) |
| Authors | The MakeHuman team; copyright holders at release: Data Collection AB, Joel Palmius, Jonas Hauquier |
| Source | https://github.com/makehumancommunity/makehuman (base mesh, shapes, skeleton) and https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html |
| Licence | CC0 1.0 (public domain dedication), stated in `LICENSE.md` section C, in the pack's list and at the top of each file used. https://creativecommons.org/publicdomain/zero/1.0/ |
| Read on | 2026-12-23 |
| Changed | Average of three base shapes (nobody in particular), posed, skin under the clothes removed, jacket dyed, textures packed into one, light version added |
| Our own | Goggles, straps, antennas, radio, neck strap (`web/scripts/pilot/gear.mjs`): no real product, no logos |

CC0 asks for no credit; it's given here because it's deserved. Rebuild with `web/scripts/pilot/build.py`.

## The quads

Built in code (`web/src/sim/dronemodel.js`), no files and nothing downloaded.
