# Scene file: `web/public/data/<region>/scene/<preview name>.json`

One per 3D preview (`previews/500-262.png` -> `scene/500-262.json`). It says what really stands in the
square: measured roofs, power lines, barriers, single trees. The preview PNG stays as it is (ground, land
classes, the grid lines are planned on); the scene only changes what is drawn and what blocks the signal.
A missing file, or any missing key, means "draw it the old way".

**All coordinates are whole CENTIMETRES (integers).** Local axes: x east, z SOUTH, y up from `ground_min`
of the preview. Minified JSON, target under 400 KB raw for a dense housing square.

```jsonc
{
  "v": 1,
  "size": 32000,                 // side of the square
  "src": "laz",                  // roofs from: "laz" point cloud | "ndsm" 1 m grid | "none"
  "year": 2021,                  // survey year, or null
  "b": [{                        // buildings
    "t": "gable",                // flat | shed | gable | hip | complex
    "k": "house",                // Overture class, or ""
    "m": "brick",                // brick | stone | render | concrete | metal | glass | ruin
    "base": 1200, "eave": 1710, "ridge": 1985,   // y of the lowest ground at the walls, the eave, the top
    "err": 21,                   // RMSE roof vs points, cm; absent when est
    "est": 1,                    // present when there was no usable LiDAR: height is an estimate
    "v": [x,y,z, x,y,z, ...],    // roof vertices
    "f": [a,b,c, ...],           // roof triangles, counter-clockwise seen from ABOVE (normal points up)
    "w": [[x,z,y, x,z,y, ...]]   // wall rings: outline of the roof, NOT repeating the first point; y = wall top there.
                                 // Outer ring first then courtyards. Outer rings run counter-clockwise seen from
                                 // above (x east, north up), courtyards clockwise, so outside is on the right.
                                 // A gable end has the ridge end as a ring point, so walls fill the triangle.
                                 // The browser drops walls to the ground itself (below "base").
  }],
  "power": {
    "towers": [{"k": "tower", "x":, "z":, "y":, "h":, "a": 0.52}],  // k: tower|pole; y ground, h height (cm); a = line direction, radians, atan2(dz, dx)
    "cables": [{"k": "line", "p": [x,y,z, ...], "est": 1}]    // k: line|minor_line; sagging polyline, already clipped to the square; est = heights not measured
  },
  "bar": [{"k": "wall", "h": 180, "p": [x,z, x,z, ...]}],     // wall | fence | hedge; stands on the drawn ground
  "trees": [x,z,h,r,c, ...],     // flat, five numbers a tree: height, crown radius, height of the crown's underside
  "tk": [0, 1, ...],            // optional, one per tree: 1 = conifer (OSM leaf_type), 0 = broadleaf or unknown
  "blk": [x,z,h, ...],           // solid lumps that are neither tree nor building (tank, wall, mast base): 2 m columns, height above ground.
                                 // Present (even empty) = the point cloud was read, so the preview's own tall clutter isn't drawn
  "poles": [{"k": "lamp", "x":, "z":, "h":}]                  // lamp | mast | floodlight | chimney
}
```

## Power attachments

Each tower or pole may carry `"arms": [[2600,350],[2150,430],[1700,380]]`.
Each pair gives the wire height above the foot and the half width across the line, both in cm.
The insulators hang from the arm down to that height. Zero width means a central attachment.
An earth wire meets the peak. Without `arms` the viewer uses the original fixed proportions.

`python -m spotfinder.wholelines REGION SQUARES --spots SCENES --web DATA --workers 1`
reports changes. Add `--write` to replace only the power sections. The fit uses metres above
sea level. Square files store absolute cm (`index.gn` counts ground samples per side).
Spot files subtract the preview's `ground_min` before rounding to cm. The foot follows the
local ground, so its height can differ between files while the top and wires stay aligned.

## `br` (optional)

Bridges and viaducts (`spotfinder/bridges.py`): `[{"k": "deck", "v": [x,y,z, ...], "f": [corners]}]`, plain triangles in cm.
Kinds: `deck` (the top, faces up, takes the satellite picture), `side` / `stone` (sides, underside, parapets), `steel`
(arches, truss tops, hangers), `pier`. Where a bridge is comes from OSM; heights, arches, lower decks and piers are measured.
A pier the laser didn't see is NOT drawn, so some decks float. The hangers and a pier's cut-outs are guesses. Where a `deck` is
drawn, the preview's own deck blocks are left out; the preview PNG still has them (lines are planned on it).

Kinds `green white red rust ashlar granite shell` are landmarks (`spotfinder/landmarks.py`, docs/world-contract.md).

Two more kinds come from stadiums (`spotfinder/stands.py`): `canopy`, a roof with an underside, and `seats`, the rows below it. A
stand's back and outer wall are ordinary `b` parts. The roof is measured; the rake of the seats is a typical one.

## `ground` (optional)

`"ground": 1` means `ground/<preview>.webp` exists: the ground of the plain (LiDAR) view, painted from the laser's
brightness (`spotfinder/groundtex.py`, `scripts/ground_textures.py`). 0.5 m per pixel, row 0 = north, and it covers the
preview's cell CENTRES corner to corner, so it is one preview cell smaller than the square. Rebuilding the scene files
drops the key: run the script again afterwards. The satellite view doesn't use it.
