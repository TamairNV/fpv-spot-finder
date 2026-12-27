# The country around the spots (`data/<region>/world/`)

Used by the simulator only, switched on by `sources.world` in the region's `meta.json`. Built by `python -m spotfinder.world`
(`~/apps/fpv-spotter-wt/r3d/run-world.sh <region>`, two workers at most: each holds 2-3 GB).

- `index.json`: `{ v, size: 320, gn: 65, bng: { o, e, n, lon, lat }, far, rev, tiles: ["tx_ty", ...] }` (`rev`: changes with every install; browsers keep squares for a week and ask again when it does). Square `tx_ty` covers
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

## Joining regions

After installing the squares and setting `sources.world`, run
`python web/scripts/build_worlds.py --data <web data dir>`. Publish the resulting `worlds.json` beside
`regions.json`. The script replaces it by rename. It keeps the order in `regions.json` and skips regions
without an enabled, non-empty world.

```json
{"v":1,"regions":[{"key":"newcastle","bbox":[405120,545280,444800,584960],"rev":"2612241146"}]}
```

`bbox` runs from the south-west to the north-east **outer edges of the listed squares**, in national grid
metres. It includes gaps. Only the region's index says which squares exist. `rev` comes from that index
(empty for old builds). Regenerate the list whenever coverage or revisions change.

The simulator starts the spot's own squares independently of this optional list. A missing or broken list
leaves that region on its own. Within streaming distance of a box it asks once for that index, keeps it
for the flight and cancels outstanding requests on close. The spot's region wins overlaps, then list order,
regardless of reply order. Famous places always come from the spot's region alone.

`web/src/sim/worlds.js` keeps the spot's grid origin for every mesh. Each square uses its owner's folder,
revision and picture fit. The moving view of the hills uses the fit at its centre and samples one mesh
from the available height maps, blending over their outer kilometre. Beyond coverage it extends the
nearest edge. No extra squares or measured heights can be recovered where the source data has gaps.

## `rd`: roads for the ground close to you

A list of `[kind, width, pavement, x, z, x, z, ...]`, decimetres from the square's middle (z south), whole numbers. kind: 0 road with
markings, 1 road, 2 service road, 3 footway or cycleway, 4 car park (the points are its outline, width 0), 5 railway. pavement: 1 =
houses along it, so it has pavements. Widths are typical British ones, the map has none. `bd` is the same list for the stretches on
bridges (roads and railways, only in squares that have some); the page paints them on the decks from a picture of their own, because
other roads run underneath. The map's bridge flag holds for part of a line only (`overture.load_bridges`). The two lists overlap by up to 14 m at each
end of a bridge; `web/src/sim/deckroads.js` finds the deck's height along them and joins them up for the moving cars. Written by `spotfinder/roads.py`, from the map alone: `python -m spotfinder.roads <region> <dir>` gives finished
squares theirs. A square without `rd` just shows the satellite picture. Tunnels, railway bridges and lifted tracks are left out (`overture.load_off_ground`). Painted by `web/src/sim/roads.js` (worker) into one picture
of 256 m that follows the camera, laid over the satellite picture in `terraindetail.js`; no grass grows on it, no car parks on rails.

## `o` on a building part: what stands on its roof

Rows of `[kind, x, z, turn, length, width, bottom, top]`, centimetres (same axes and heights as the part's `v`) and whole degrees
(length runs along `turn`, from x towards z). kind: 0 chimney stack, 1 box (plant, lift housing), 2 dormer, with two more numbers: the
direction its windows look and the roof's height there. All measured from laser points (`spotfinder/rooftops.py`), in spot scenes and
squares alike; a stack the laser missed isn't there. Pots, coping and windows are drawn by `buildWallArrays` in `scene3d.js`. You can hit
them; the radio link looks through them (its grid is 2 m). Added to finished files by `python -m spotfinder.rooftops <region> <dir>
[--web <web data dir>]` (needs the raw laser files), after `nottrees` and `roads`; a rebuilt square loses it until that is run again.

## Buildings across a square's border

`world.py` builds a building whole, in the square its middle is in. The last step, `python -m spotfinder.borders <built> <publish>`,
cuts it along the borders and hands every square its piece, so nothing in a published square reaches out of it. Pieces have `s`,
`[x, z, height]`: the seed for the wall colours, the same for all of them. `x: 1` says it was cut (parts of the same building that weren't get `s` alone). The page draws no wall along a cut (`b.cut`), and where a
building runs into a spot's own square it draws what's left outside (`web/src/sim/cutout.js`).

Stadiums again without rebuilding anything else: `python -m spotfinder.stands <region> <built dir> --web <web data dir> --refit --write`
(squares: before borders; then run the rest of the order).

ORDER: world -> nottrees -> roads -> rooftops -> stands -> wholebridges -> cliffs -> waterside -> borders (into an empty folder). Keep `<built>`: a rebuilt square goes in there, then borders runs again.

## Bridges across squares

`python -m spotfinder.wholebridges <region> <dir> --spots <scene dir> --web <web data dir> --points <dir> --write` fits every bridge once,
over its whole length, and cuts it into the squares and spots it crosses (`br`). A square by itself only sees its own stretch: decks
stopped at borders or stepped there. Buildings and lumps a square had made of a deck go.

## Cliffs

`python -m spotfinder.cliffs <region> <dir> [--web <web data dir>] --write`, after stands and before waterside: groups of small unmapped
building pieces that end where the ground beside them does are rock faces (the ground model rounds cliffs off) and go, with the thin
trees and lumps among them. A group that touches a mapped building stays whole. On slopes by the open sea (within 70 m, steeper ones to 150 m) lumps and trees go too, unless the trees stand in a wood the maps know: there they are cliff edges, sea walls and boulders.

## Afloat

In the water away from bridges (`spotfinder/afloat.py`, part of waterside): flat groups become `br` parts of kind `jetty` (planks on posts,
open underneath; in the open sea they stay stone), boat-sized ones `hull` + `cabin`, big tall ones buildings of kind `ship`. Place, size
and height are measured; hulls, posts and which end is the bow are typical ones. The simulator's coarse radio grid outside the spot leaves boats out.

## Water, piers, sea walls

The map draws a pier or quay as land: big low things nobody mapped at the sea or a river's edge, and all on a mapped pier, are kind `pier` (in the river a mapped pier becomes a jetty).

`python -m spotfinder.waterside <region> <dir> [--web <web data dir>] --write`, after stands and before borders. `water` becomes the map's
whole water, also under decks, crowns and piers (a grid cell has one class); spot files get the same key on the preview's grid. Building
parts that hold a deck up, and unmapped ones in the water, get kind `pier`: plain masonry, no windows. Poles taken for trees there go.

Building parts of kind `rock` (set by `cliffs.py`): crags and sea stacks nobody mapped, by the open sea. They keep the shape the laser
measured; the page draws them as beds of stone, without windows, tiles or chimneys.

## The tide

`spotfinder/tide.py`, called by the waterside step. The ground model holds whatever tide the laser flew at (-2 to +0.6 m) and far out the
seabed (-43 m), and the map's sea begins at the high-water mark. So the sea stands at half tide, 0.7 m above sea level: mapped sea that
lies higher and hangs on to the land is beach or rock, all the rest is flat water, and the last 3 km of the rivers rise to meet it. A square
gets it in `g` and `water`; `far.png` gets it too. A spot, whose ground is in its preview, gets `tide`: [[level in cm above the
preview's zero, row, first, count, ...], ...] and `dry`: runs of cells the preview has as water. Its painted ground has to be painted again
(`scripts/ground_textures.py paint ... --scenes <finished scenes>`, then `ground` one higher, or browsers keep the old one for a week).
The Fens lie below sea level: only mapped sea and mapped rivers are touched, but look there before publishing.

Some coasts were flown at high tide, or with a swell running (Redcar to Saltburn: 2 m up, with waves of 2 m). `surface()` finds the
level sea of a calm day, `swell()` the rough one: averaged over 150 m the sea is flat and a beach still slopes, and flat sands have no
waves. What the plane saw as sea is sea here too, so the beach below that day's waterline is missing on such coasts.

## The open sea

`index.json` may carry `sea`: `{ x0, y0, w, h, v }`, h rows of w digits, south row first, `x0`/`y0` the first square's numbers. A digit is
how much of the 480 m round a square's middle is open sea (0 none, 9 all). Estuaries and harbours narrower than ~500 m don't count.
Made by `python -m spotfinder.shore <region> <published world dir>`, after borders. The page puts surf there, and wet
sand below the spring-tide mark where the picture still shows the sea.

## Landmarks

`python -m spotfinder.landmarks <region> <published squares>`, and the same with the spots' scenes plus `--web <region's published folder>`:
the very last step, after shore; safe to run again (it takes its own parts out first). Famous things the general rules can't draw
(the Angel of the North is a tree to them, a lighthouse a block of flats) are built by hand in `spotfinder/landmarks.py`: placed, turned
and sized from the laser points, finer detail (rivets, bands, lattice, statues) typical, not measured. What stood in their place is taken out.
They are `br` parts of kind `green white red rust ashlar granite shell`; `green` counts as open steelwork to the radio, the rest as solid.
`index.json` gets `famous`: `[{ n: name, e, y: metres on the national grid, at: [lon, lat] }]` for the simulator's Places tab, which leads to the
nearest spot within 450 m; things the general rules do well enough can be listed too (`ALSO`).


Teesside has a list of its own: the Transporter Bridge (kind `blue`), the Newport Bridge and the Infinity Bridge, all read off the laser
points. A page older than the kind `blue` doesn't draw it, so the page goes first.

Lighthouses: `lighthouses.py` measures every one the map names from the laser points (axis, height, width) and builds it with a typical
gallery and lantern; white unless the map says otherwise. Ones that are too low, too stout or hardly seen stay as they were.

Ruins: buildings the map calls ruins, or unnamed ones in a place it calls one, are bare stone without windows (`ruins()`).

Both run in the landmarks step, for every region.

Seaside piers: from above the laser can't tell a pier on legs from a stone quay, so every pier comes out solid. `on_legs()` in
`landmarks.py` builds one from the map's outline and the measured height of its deck (Saltburn). Steetley Pier at Hartlepool
is built the same way, wholly from laser points: its deck, the 20 m taken out near the beach and the distance between its legs are measured,
the bracing is typical. `afloat.py` calls nothing a ship that is more than 12 times as long as it is wide.

Hills of water: high girders over a river can pull the whole laser surface up to them (52 m under the Transporter Bridge). `lifted()` in
`underdecks.py` puts the water back level with the river around it. It needs `--older` and the map's `water_1m.tif`.

## Quays

`python -m spotfinder.quays <region> <dir> [--web ..]`, after landmarks and safe to run again. Where the 2 m laser ground jumps 1.2-8 m at the
mapped edge of a river or dock and is level behind it, in town, not wooded and not a green, the bank gets `br` parts of kind `quay`: a wall into the
water and ~10 m of paving at the measured height (its back edge runs into the coarse ground). `quayfloor.js` makes the paving part of the page's
ground: cars, bushes, pads and pilots stand on it. The ground underneath (`earthAt`) stays for what must not see it: house walls' feet, the collar
round a spot, and the quad's own ground contact, which meets the quay's triangles instead. The stone and the paving pattern are typical, not measured.

The same step makes plain buildings up to 10 m that stand mostly in a river kind `pier`, and drops trees over 4 m out from the bank.

ORDER, whole: world -> nottrees -> roads -> rooftops -> stands -> wholebridges -> cliffs -> waterside -> nothouses -> borders (empty folder) -> shore -> landmarks -> quays -> lumps -> nottrees --crowns (again: it also finds slim poles at walls).

A building cut at a square's border carries `s`, the name its colours come from; `towers()` in borders.py and in scene3d.js must stay the same rule.

## Trees taken for buildings

`spotfinder/nothouses.py`, on whole buildings (before borders). A group of touching parts over 5 m high that has no kind, is more than 4 m from any mapped
building, and stands where the tree-height map has trees both on it (70%) and round it (10%) becomes trees of the same height. Lower ones are left alone: about a
quarter of those are real garages, sheds and vans. Needs `lidar_vom_1m.tif` in the region's cache.

## Poles that are cables, and thin crowns

`nottrees.py` also takes out slim "trees" within 3 m of a high-voltage cable (kind `line`): the laser hits the cables. Under small lines there are no more of them than elsewhere, so those stay. `--crowns`, only in the very last run, gives trees over 10 m
measured thinner than 0.16 of their height that much crown (a guess: 95% of trees have more), or as much as the nearest wall allows.

## Tall lumps

`spotfinder/lumps.py`: columns (`blk`) over 3 m, drawn as bare slabs, are sorted: among trees (tree-height map) -> tree; within 5 m of a wall and no higher -> gone;
at a high-voltage cable or a pylon's foot -> gone; one or two in the open -> one pole of kind `mast`; bigger heaps stay. Newcastle: 17,549 -> ~2,400. Known: at a square's
border two trees can end up 2 m apart, and a post can go missing where a cable is involved.

`Landmark.old`: areas where buildings are old stone or ruins (Tynemouth Priory and Castle): material only, the shapes stay measured. The Glasshouse's roof is
smoothed within ~6 m of its edge, where the laser frays. The Tyne Bridge towers' pilasters and mouldings are typical, not measured.

### Sheds (`nothouses.py`, before borders)
A building the maps give no sort (or call a shop), 800 m2 and up, 12 m deep on average, low (under 13 m; shops 10), hardly any chimneys, and not flat-roofed unless
it is over 2,000 m2: metal instead of a block with house windows. 35 of 40 looked at on satellite pictures were sheds or shops; the terraces and care homes among
them set the limits. Decided on whole squares; spots are told with `--whole <squares before this step>` (they may see only a strip). A metal building in pieces
gets one `s`. The page gives metal walls over 4 m a brick foot, trim and doors (wall mode 1.3, or 1.4 for a piece cut at a border): typical ones, not measured.

What the maps give neither sort nor height and the laser never met (roofs.py's 7 m) is a 3 m hut, unless two new homes stand within 40 m: 32 of 40 looked at were
allotment sheds, greenhouses, caravans, cars or nothing.

An extension up to 1 m off its house is pulled up to it (`lean`), unless that folds it, parts walls from roof or pushes it into something.

### Trees beside the railway (`railclear.py`, after the last nottrees)

The laser finds the top of a tree, and by a railway that often hangs over the track while the trunk stands beside it. Trees and poles whose foot is
within 2.7 m of a mapped track on the ground are moved to the nearest place that isn't (9 m at most). Trains run there (`web/src/sim/trains.js`).

### Arches (`arches.py`, called by bridges.py)

A railway viaduct the map calls a viaduct, at least 6.5 m high, gets masonry arches (`br` parts of kind `stone`), unless a measured arch or
truss is there already. The laser sees the deck, seldom an arch. Where the piers stand comes from, in this order: piers the laser hit
(three or more, for wide arches); the ground nobody hit beside a pier's foot, when a regular row of piers explains it better than 95% of
shuffled measurements do; else a typical spacing for the height, moved so that no pier stands in a road. Over more than 70 m of water nothing is
made up. The arches' shape (round where there's room) and the piers' width are typical, never measured. Each slice has a lid inside the deck, so
`spans.js` knows the masonry is solid above an arch and open under it.

### Extensions and huts (`nothouses.py`, before borders)
What the laser saw against a house and no map has is an extension: it takes the house's `m`, and both carry `s` (the house's colour name), also uncut (no `x`).
A free-standing building nobody measured (`est`) that is taller than 1.25 times the side of its mapped footprint is lowered to 3 m, homes from 25 m2 and tanks, towers and churches excepted.

## Bridges the map has several times

`python -m spotfinder.onedeck <dir> --write`, the last step for spots and squares, after `roads`. The map often has one bridge as an
outline, as the road over it and as its approach; each is fitted on its own. This leaves one deck, takes out parapets that stand across
the roadway, cuts piers off below the deck they carry and closes compact holes in a deck. Bridges over bridges, and two side by side,
stay as they are. Running it again changes next to nothing.

## Open roofs

`python -m spotfinder.openroofs <region> <dir of squares> --write`, then the spots with `--web <the region's published folder>
--sheds <dir of squares>-sheds.json`; after `borders` and `railclear`, before `stations`. Safe to run again. Buildings the map calls a
roof or a carport (petrol stations, canopies), and the part of a building that has a railway on the ground running through it, stop being
solid: they become `br` parts of kind `cover` (roof, underside, posts), and what's left of the building keeps its walls. The roof's shape
is measured; the posts are typical, the laser doesn't see them.

A train shed (over 900 m2 above tracks and platforms) lies in many pieces across squares. Its roof is made once, as one smooth sheet from
all the pieces, and kept in `<dir of squares>-sheds.json` so that the spots get the same one. Delete that file before building a region
again. A footbridge inside a shed that is as high as the shed's roof got its height from it, and goes.

`fl` in a square: outlines of the ground under those roofs, decimetres, `[x, z, x, z, ...]`; the page paves it.

## Stations

`spotfinder/stations.py` (after `roads` and `railclear`, safe to run again; squares and spots). Where a platform is and what the station is
called are the map's; it is cut 1.5 m clear of the middle of its track and stands 1.03 m above the ground beside it. Two kinds of `br` part:
`platform` (surface, walls down into the ground) and `edge` (the white line along the track). Both are real ground, like a quay (`quayfloor.js`).

`sta` (squares only, also inside spots): `[what, x, z, y, bearing, extra]`, cm from the middle, y = the platform's surface, bearing in 1/1000 rad from x towards z (the way it
faces: the track). what: 0 shelter (extra 1 = a hut the laser saw there), 1 name board (extra = the name), 2 lamp, 3 bench, 4 where trains
stop (the middle of the platform, on the track; extra = its length in m). Lamps, boards, benches and most shelters are typical ones.

Small huts, trees, columns and bushes on a platform are taken away; whole buildings stay, and nothing is put into them. Platforms with no
track on the ground beside them (tunnels, bridges) are left out. `railclear` also takes bushes off the tracks: lumps there were trains.

## Substations

Inside a substation the map has no pylons, only wires with bends 5 to 20 m apart. Each bend used to become a 46 m pylon (118 in one square
at Stella West). A bend that isn't a mapped support and has two others within 30 m is now a steel frame of 11 m with three wires side by side
(`_switchyard` in hazards3d.py; the height is a typical one).

## Street names

`spotfinder/streetnames.py` (last, safe to run again; squares only). `nm`: `in` = the town, suburb or hamlet you'd say you were in (from the
map's own labels, `places.json`), `st` = `[[name, [x, z, x, z, ...], ...], ...]`: every named street in the square and 30 m round it, whole
metres from the middle, z south, thinned to 3 m. Only for the caption in the simulator (`web/src/sim/streetnames.js`). No tunnels.

## Water at the borders

The page lowers the ground under the water of a square, and knows nothing of the river next door: that left steps in the banks at
three borders in ten that have water. `node web/scripts/water_borders.mjs <world dir> [--beside <world dir of a region next door>]`
works out with the page's own code how deep each point on a border lies in the squares that share it, and writes key `dip` into those
that have it higher: `[point, cm above sea level, ...]`, point = row * 65 + column of `g`. It is the last step for a region, takes
about 15 s and can be run again; run it again on both regions when one next door is installed. `sim-check/bedsteps.mjs` measures it.

## Terraces (`terraces.py`, before plant; safe to run again)

`python -m spotfinder.terraces <region> <squares> --scenes <spots> --web <web data> --write`. A big building with several roof heights
(a shopping centre with a tower on it) used to get one sheet laid over the laser points, which hung from the high parts in spikes. A part
with more than 40 m2 of spikes is cut into its levels, each a building part of its own with a fitted or a flat roof; all keep the old
part's kind, material, `s` and `x`, and `o` goes with the roof it stands on. The old roof stays where the levels fit the points worse.
Where the laser file is missing the 1 m height map is used. A building cut at a square's border has no walls there (`x`: 1); once a half has a new roof, all its
halves have `x`: 2, which draws them. The levels are measured; their outlines are good to about a metre.

## Glass fronts (page only)

Material `glass` (tall offices, hotels and shops; a guess from the map's kind and the height) is drawn as a curtain wall, as bands of
glass or as glass in a grid of frames, one sort for the whole building, by its seed (`wMode` 2 in `patchWallMaterial`, scenemesh.js). Floors of
3.5 m from the building's foot, blinds, lit rooms at night: typical ones, nobody measured them.

## Plant
`python -m spotfinder.plant <region> <squares> --scenes <spots> --web <web data> --write` (after wholelines; safe to run again). Maps
draw chemical works and grain stores without a kind, so they had flats' windows. Blocks on industrial land that nobody named, at least
18 m high (parts that touch count as one, over the squares' borders), get material `metal` and kind `silo`, or `industrial` when they
are over 30 m across: sheet metal, no rows of windows. Where and how high is measured; that they're clad in sheet metal is a guess. 56
were looked at on satellite pictures: silos, process towers, metal sheds, two clumps of trees, or gone since; none had floors.

## Pitches

`spotfinder/pitches.py` (last, safe to run again). `pt` in squares: rows `[sport, stadium 0/1, own 0/1, x, z of 4 corners]` in decimetres
from the square's middle, z south, long side first. Sports: 0 football, 1 rugby, 2 tennis, 3 basketball or netball. A pitch is whole in every
square it touches; `own` marks the one its middle is in. Place, size and sport are the map's; lines, stripes, worn grass and goals are typical
ones, and nobody knows whether the posts are up. `stadium` is 1 only where stands go all round the pitch.
With `--scenes <spots' files> --web <web data dir>` the spots lose the loose blocks (`blk`) that stand on a pitch, as the squares do.

### Stadiums in the spots (`stands.py --from`, after borders)

A spot sees only its corner of a stadium and used to fit that corner alone, which bent the wall. `python -m spotfinder.stands <region>
<spots' files> --web <web data dir> --from <published squares> --write` gives it the squares' stadium instead, cut at the spot's edge.

## Gates

`spotfinder/gates.py` (after railclear, before stations; safe to run again; squares and, with `--web`, spots). The map draws fences, walls
and hedges (`bar`) straight across the roads, tracks and paths that go through them. They are cut there, as wide as the road and 0.5 m on
each side. Whether the gate is open is a guess. A barrier that runs along a road stays, even where our guess of the road's width covers it.
The page also leaves out parked cars that would stand across a barrier (`astride()` in `web/src/sim/cars.js`).
The same step takes away "buildings" that were vehicles when the laser flew (`parked()`): unmapped, no taller than 4.7 m, 80% or more on a
road, and clear of every other building. Of 24 looked at on satellite pictures about 21 were open road. Looser rules took real extensions.

## Heaps

`python -m spotfinder.heaps <region> <dir> --world <squares> [--web ..] --write`, after `gates`: groups of pieces no map knows, in quarries and
on industrial or waste ground, with edges far lower than their tops and no straight sides, become kind `rock` (stone, no windows, no tiles).
They keep their measured shape. Found once per region in the squares, then marked in squares and spots. Of 48 groups looked at on satellite
pictures about 43 were heaps or bare ground, the rest a tank, roofs and a shed.

## Ramps

`python -m spotfinder.ramps <region> <squares> [--scenes <spots' files> --web <web data dir>] --write`, after everything else that touches
bridges (`onedeck`, `wholelines`); safe to run again, it replaces its own pieces. A deck's height is measured and the ground beside it comes
from a coarser model, so nearly every deck began with a step of 25 cm to 2 m across the road. Where a road leaves a deck 12 cm to 3 m above
the ground, a piece of `deck` with `ramp: 1` goes down to the ground, as wide as the bridge, at 6% where there's room (at most 20%, 30 m),
stopping short of the road it meets. Cracks of up to 2 m between two pieces of one bridge that a road crosses are closed the same way.
Slope and length are typical, not measured. Behind many bridges the ground model dips where the real bank is: a step of up to 9 m is filled the
same way if the ground comes back up to the deck within 30 m (railways: 60 m, at 2.5%; up to 5% only where a step under 2 m would else stay as a wall). Where the map has a
bridge and there's no deck, up to 160 m of it get one, 0.9 m thick with air below, from the measured deck to the next one or to the bank;
small unmapped buildings that reach into it were the bridge itself and go. Not done: steps over 3 m with no bank behind them.
A second track or carriageway beside such a piece gets what is left of its own width (`next_to`). Parapets that stand across a road or track, at a
deck's end or where two decks meet, are cut down to the deck (`open_ends`); the ones alongside stay. Check: `sim-check/crosswalls.py <squares>`.

On the page (`web/src/sim/deckroads.js`): a road or railway that begins on a deck road stays up until the deck ends (`stayUp`; the map's bridge
often ends first); one on the ground isn't joined to one that ends more than 1.2 m above it; trains ride up to 1.2 m lower where a road bridge leaves
them too little room, and take a deck that is lower still for the end of the line (`lowDecks`, `Rails.ride`, `Rails.blocked`). Trees and bushes that reach into a deck are left out (`pokes` in spans.js).
Where the track still stands a wall higher or lower (over 0.9 m in 4 m: a bank the survey lacks), trains take it for the end of the line (`Route.lay`).
Check: `sim-check/plunge.mjs <world dir>` follows every lane and railway and lists where a vehicle is inside a deck or its height jumps.

On the page `lowWalls()` (`web/src/lowwalls.js`) stops walls and fences below a deck: a retaining wall came up through the road.

## Floors, windows and doors (page only)

`buildWallArrays` in `web/src/scene3d.js`: floors are counted from the ground along a building's walls (`footing()`), not from `base`, which
is the lowest ground near it; pieces cut at a square's border keep `base`, so both halves agree. A front is as high as seven eighths of it
reach, so one corner measured too low doesn't take a house's windows. Front doors only where the ground is within 0.45 m of the floor all
along the front (told to the shader by 10 on the spacing in `aWallStyle.y`).
A house has two floors from 3.8 m of wall up, any other building from 4.6 m (`storeyHeight()`): of 61,861 fronts of houses in the three
regions, most measure 2.2 to 2.8 m or 4.6 to 5.8 m and fewest about 3.6 m.

Front doors stand on one side of a building only: the one from which you come to a road first (`frontSide()` in scene3d.js; without a
road its longest side or the one across from it, and for a piece cut at a square's border always the same way). Which windows are doors
is worked out twice and must stay equal: `doorsAlong()` in scene3d.js and `door` in `patchWallMaterial`. The tens on the wall's spacing
tell the shader how many there are. `dressUp()` adds a step, often a small roof over the door, a satellite dish and an aerial: all typical,
nobody measured them. You can hit them like everything that is drawn. Homes have windows from 1.7 m of wall and a door from 2.15 m, because the gutter of a
bungalow is often measured that low.

## Shops (drawn by the page, no data of their own)

`web/src/shopfronts.js`. Buildings the map calls retail or commercial have shops along the walls that face a road or path; so do unnamed ones, flats,
hotels and offices in a shopping street: eight parts of shop buildings within some 60 m, two for a wall over 9 m, or a dozen parts of buildings over 12 m
(the middle of a city, where the map names few). Each shop is a thin panel before the wall with its own floor, so that a row steps down a hill;
`wMode > 7.5` in `patchWallMaterial` paints it. Windows, doors, awnings, colours and names are typical ones picked by chance: trades only, never a
real firm. `forecourts()` paves the ground before them and `squares()` the rest of such a street, but for what is leaf green in the satellite picture.

## Gardens

`gd` (squares and spots): `[[kind, height cm, x, z, x, z], ...]`, positions in dm. Kind 0 = timber fence, 1 = low brick wall, 2 = hedge.
Made by `python -m spotfinder.fences <region> <dir> [--web <web data dir>]`, any time after the buildings are finished; it can
be run again.

- Position and height are measured: a fence is a single row of laser points in the air with nothing beside it. What it is made of is a
  guess by height (over 1.25 m = timber).
- Only within 26 m of a home. Elsewhere such rows are parked cars, boats, goods and undergrowth. Rows in car parks, along kerbs and under
  trees are left out for the same reason.
- Ends are joined to a house or to each other within 2.6 m. The fence along the backs of a row of gardens is often not seen by the laser
  and is filled in where two side fences end beside each other. Fences stop at roads and paths.
- The page leaves out the bushes along a fence (`fenceLumps` in scene3d.js): the laser's grid had made bushes of it. The video link does
  not count these fences as walls.

## Street furniture (drawn by the page, no data of its own)

`web/src/sim/streetthings.js`: bins, benches, planters, post boxes and phone boxes on the pavements of shopping streets, and a bus shelter with its stop
every few hundred metres along main roads. The map has none of them: where they stand is a guess that keeps clear of roads, walls, fences, trees,
lamps, parked cars and bushes. They join the station things (`sta`, kinds 5 to 9, marked `street`) in the worker, so they are drawn, hit and waited
beside like those; inside the spot they stand on the spot's own ground and keep off the line flown. More people walk where there are shops (`busy`).

## Dual carriageways, one-way roads

The third number of an `rd` or `bd` road has bits: 1 it has pavements, 2 it runs one way and is drawn that way, 4 its limit is 50 mph or more
(`PAVE`, `ONE_WAY`, `FAST` in `spotfinder/roads.py`; from Overture's access rules and speed limits, `overture.load_rules`). A slip road is 5 m wide.
The page paints edge lines on fast roads and a metre of tarmac outside them where they run one way; cars keep to the direction and go faster there.
`spotfinder/crashbars.py`, after `roads` and `ramps`, puts a crash barrier (`bar` of kind `crash`, 80 cm) midway between two fast roads that run
opposite ways 9 to 22 m apart. That there is a barrier is a guess, the map doesn't say; it opens where another road or path comes through.

## Wind turbines

`spotfinder/windfarm.py` (after pitches, before the water at the borders). `index.json` gets `wind`: `[[easting, northing, ground, hub, blade], ...]`, metres,
ground above sea level: every turbine in the region and up to 9 km beyond it, because you can see them from there. The page draws them as far as you
can see (`web/src/sim/turbines.js`), whether or not their square is loaded. A turbine two regions list is drawn once.

- Where: the map (OSM). How big: the laser points (the survey calls many of these hits noise). Turbines of a farm share the farm's usual size.
- Not seen by the laser: the farm's size within 600 m of one that was; published sizes at sea (`KNOWN`); some read off satellite pictures by the
  width of the tower (`LOOKED`); any other is drawn as a small farm machine (17 m). A big one built since the laser flew and far from a farm
  is therefore too small: look at a new region's unseen ones on satellite pictures (`sim-check/satsheet.py`).
- Shape, colour and speed are typical. They face the wind of the day and turn with it.
- Masts, thin "trees" and blocks that stood in for towers and blades are taken out of squares and spots.
- Measurements are kept in `$SPOTFINDER_DATA/cache/wind.json`: delete an entry there to have it measured again.
- Only the simulator draws them. The video link doesn't know about them.

## Tanks (`tn`)

`python -m spotfinder.tanks <region> <squares> --scenes <spots> --web <web data> --write` (after plant; safe to run again).
Round tanks, treatment basins and cooling towers, in squares and in spots. A row is
`[kind, x, z, r, base, eave, top, roundness, paint, r1, h1, r2, h2, ...]`, all in cm from the middle of the square.

| kind | what | eave | top |
|---|---|---|---|
| 0 | tank with a roof | top of the wall | top of the roof |
| 1 | open tank, roof floats inside | top of the wall | the floating roof |
| 2 | cooling tower, hollow | its floor inside | its rim; then a radius and height for each ring |
| 3 | basin with water (paint 0) or a bed of stones (paint 1) | rim | water or stones |

`roundness`: how much of the roof's rise is left half way out, in percent (50 a cone, 75 a dome).
`paint`: the lowest two bits are the colour, the rest (0-63) which way the stairs or the arm point.
A tank is in every square within 15 m of it, so that nobody parks beside it over there either; the page
(`web/src/tanks.js`) cuts it at the border.

Measured from the laser points: middle, radius, wall, roof, rings. Typical or guessed: stairs, rails, legs, plates, paint,
and whether a basin holds water or stones. A sunk basin is drawn with its water just over the lawn round it, because the
3D ground has no hole there. Tanks that were gone when the laser flew are left out, and so is the house drawn for them.
The buildings, trees and low lumps that stood in for a tank are taken out. No cars are drawn within 14 m of one.

## Woodland floor (page only, no data)

Under a closed canopy the ground is dead leaves, moss and bare earth instead of a lawn. `canopy()` in
`web/src/sim/shadeground.js` works out how much of the 18 m round a place lies under measured crowns: nothing below 40%,
all of it from 62% (woods looked at had 48-98%, parks and streets 0-4%). It travels as the third channel of the yard
picture (`uYard`, now four bytes a dot). `web/src/sim/woodfloor.js` puts ferns, seedlings and fallen sticks there.
Where the canopy is closed is measured; what grows under it is made up. None of it is solid.

## Further away

`python -m spotfinder.away <region> <world dir>`, the very last step (after the water at the borders; about 1-2 minutes a region, can be run
again; `patch.sh` STEPS=away). The squares reach 1.1 km; past them there was only a photo on the hills. This writes one small file for four by
four squares, `d<I>_<J>.bin` (I = floor(tx / 4), about 40 KB), and `"away": 5` (the version of its layout) in `index.json`; the layout is at the top of `spotfinder/away.py`.
Without the key the page leaves it out. Run it again whenever squares change, or the distance shows the old ones.

- Buildings over 28 m2: a box with a ridge, L and U shapes cut into several. Big ones (90 m2, or 11 m high) come first: only those are drawn past 1.9 km.
- Trees: one clump per 10 m, past 1.9 km one per 22 m.
- Rivers, lakes and harbours in strips of 10 m; the open sea has its own.
- Bridges and other `br` parts longer than 22 m, made coarser (corners within 3 m fall together); landmarks as they are; tanks from 5 m radius and
  cooling towers with ten sides; pylons from 14 m and the high-voltage lines as lines one dot wide. These carry heights above the sea, not above the
  ground, and the number of their square, which decides when they make way for the proper ones.
- Left out: footbridges, quays, platforms, wooden poles and their wires, piers, boats.

The page (`web/src/sim/away.js`) draws a block in three or four goes, out to 3.4 km, once everything near you stands. The colours come from the
satellite picture of the hills, streamed as ever, and the heights are put on the hills as the page has them. Whatever a proper square stands on is
left out by the shader. It is the first thing a slow machine gives up (`pace.js`), and phones do without.
