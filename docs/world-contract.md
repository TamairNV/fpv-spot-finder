# The country around the spots (`data/<region>/world/`)

Used by the simulator only, switched on by `sources.world` in the region's `meta.json`. Built by `python -m spotfinder.world`
(`~/apps/fpv-spotter-wt/r3d/run-world.sh <region>`, two workers at most: each holds 2-3 GB).

- `index.json`: `{ v, size: 320, gn: 65, bng: { o, e, n, lon, lat }, far, tiles: ["tx_ty", ...] }`. Square `tx_ty` covers
  `tx*size .. +size` east and `ty*size .. +size` north on the British National Grid. `bng` holds the cubic fits between
  longitude/latitude and grid metres (good to a millimetre inside the region).
- `<tx>_<ty>.json`: a scene file (docs/scene3d-contract.md) for that square: cm, x east, z south from its middle, but **y is
  height above sea level**. Extra keys: `g` ground heights (cm, 65 x 65 every 5 m, both edges included, row 0 north), `bush`
  (`[col, row, h*10]` on the 2 m grid), `water` (runs `[row, first col, cols]`).
- `far.png`: heights every `far.step` m for the hills, `(R*256 + G) / 10 + far.min`.

No satellite picture is ever stored: they are loaded live, as everywhere else on the site.
In the page: `atlas.js` (where things are), `tile.worker.js` + `tilebuild.js` (building), `country.js` (streaming and
drawing), `wideworld.js` (hitting things), `wideradio.js` (video link), `cars.js`, `boughs.js`.
Where water starts exactly on a square's border its two edges can differ by up to half a metre (each square carves only its own water).

After a region's re-score the squares stay valid (they don't depend on spots), except round new spots with no square yet.
