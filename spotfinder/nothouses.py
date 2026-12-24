"""Trees the survey calls buildings.

A dense crown gives the laser one solid surface, so some stand in our scenes as little brick towers in a wood. They are told apart by
three things together: no map knows a building there or close by, the Environment Agency's tree-height map (which leaves buildings out) has
trees where the "building" stands, and trees beside it too. Each becomes the tree it is. Back extensions, which the maps leave out as well,
have no trees in that map and touch or nearly touch a mapped house. Of 48 looked at on satellite pictures 44 were trees.

And towers nobody measured. A building the laser never met (`est`) is as tall as the map says. For whole estates built since that's right, but sheds,
solar panels and bare grass stood there as slim towers too: what stands free and is taller than its footprint makes likely becomes a low hut.
So does what the maps give no sort or height, away from new homes: mostly allotment sheds, greenhouses, parked caravans.

And sheds: of a big building the maps often only know the outline, and it was drawn as a block of flats. On satellite pictures nearly all that are low,
wide and not flat-roofed (or very large) are warehouses, factories and shops of the retail-park sort: those are clad in metal.

And extensions: what the laser saw against a house and no map has (kitchens, porches, garages) is part of the house. It takes the house's material, and
both get `s`, the name wall colours come from (buildingAnchors in scene3d.js, anchors in borders.py). Its kind stays empty: it isn't mapped.
The same against a metal shed, of any size up to the shed's own: of 40 on satellite pictures 36 were bays, canopies or edges of it that the map's outline leaves out.

On finished scenes, after waterside and before borders (whole buildings): python -m spotfinder.nothouses <region> <dir> [--web ..] [--write]"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from .borders import anchors
from .rooftops import CHIMNEY

HIGH_M = 5.0           # lower ones are often what they seem: garages, sheds and vans under a tree
AWAY_M = 4.0           # from any building the maps know
TOUCH_M = 0.5
INSIDE = 0.7           # share of where it stands that is trees in the tree-height map
AROUND, AROUND_M = 0.1, 6.0          # and of the ring round it: a lorry or a tank can have some on it, but stands in the open
ONE_TREE_M2 = 45.0     # more than this is several trees
APART_M = 5.0
THERE_M, THERE = 2.5, 0.6          # a tree this close and this much of its height is there already


DEFAULT_CM, ESTATE_M, ESTATE_N = 700, 40.0, 2          # roofs.py's height for what has none; of 40 on satellite pictures 8 were houses, all on new estates
HUT_M, SLIM = 3.0, 1.25          # height of a hut; taller than this many times the side of its footprint is unlikely
HOMES, HOME_M2 = ("house", "residential", "detached", "semidetached_house", "terrace", "apartments", "dormitory", "hotel"), 25.0          # narrow ones are real from this size
TALL = ("tank", "silo", "tower", "chimney", "church", "chapel", "cathedral", "lighthouse", "monument", "mast", "windmill", "cooling", "stadium")

EXTRA_M2, BESIDE_M, OVER_M = 60.0, 1.0, 0.7          # an extension: up to this big, this near its house, no higher than this over it
OVER_SHED_M = 1.5
WALLS, NOT_HOMES = ("brick", "render", "stone"), ("pier", "rock", "stadium", "ship")
HOUSE_CM = 1500         # taller ones are named by borders.towers()

SHED_KINDS, SHED_LOW_M, SHOP_LOW_M = ("", "commercial", "retail", "supermarket", "warehouse"), 13.0, 10.0
SHED_M2, SHED_FLAT_M2 = 800.0, 2000.0          # flat roofs of a middling size are offices as often
SHED_DEEP_M, HALL_DEEP_M, SHED_STACKS, HALL_STACKS = 12.0, 20.0, 0.06, 0.5          # chimneys per 100 m2. A terrace mapped as one outline is 8-10 m deep and has 0.7-2,
# flats and care homes up to 16 m deep have 0.1-0.4; what stands out of a big hall's roof is often taken for one


class Trees:
    """The tree-height map: which share of a disc and of the ring round it is trees"""

    def __init__(self, veg: np.ndarray, transform, nodata=None):
        self.veg, self.t = (veg > 0) if nodata is None else (veg > 0) & (veg != nodata), transform

    def __call__(self, e: float, n: float, area: float) -> tuple[float, float]:
        r = max(1.0, (area / np.pi) ** 0.5)
        k = int(r + AROUND_M) + 1
        i, j = int((n - self.t.f) / self.t.e), int((e - self.t.c) / self.t.a)
        if i < k or j < k or i + k >= self.veg.shape[0] or j + k >= self.veg.shape[1]:
            return 0.0, 0.0
        y, x = np.mgrid[-k:k + 1, -k:k + 1]
        d, w = np.hypot(y, x), self.veg[i - k:i + k + 1, j - k:j + k + 1]
        return float(w[d <= r].mean()), float(w[(d > r + 0.7) & (d <= r + AROUND_M)].mean())


def plan(p: dict):
    """What a part covers, metres in the scene"""
    v = np.asarray(p["v"], dtype="float64").reshape(-1, 3)[:, [0, 2]] / 100
    t = shapely.polygons(v[np.asarray(p["f"], dtype=int).reshape(-1, 3)])
    return shapely.union_all(t[shapely.area(t) > 0])          # walls seen from above are lines, and lines among areas trip GEOS up


def spread(g) -> list[tuple[float, float]]:
    """Where trees go in what a false building covered"""
    c = g.centroid if g.contains(g.centroid) else g.point_on_surface()          # not in a courtyard
    if g.area <= ONE_TREE_M2:
        return [(c.x, c.y)]
    x0, y0, x1, y1 = g.bounds
    x, y = np.meshgrid(np.arange(x0 + APART_M / 2, x1, APART_M), np.arange(y0 + APART_M / 2, y1, APART_M))
    ok = shapely.contains_xy(g, x.ravel(), y.ravel())
    return list(zip(x.ravel()[ok].tolist(), y.ravel()[ok].tolist())) or [(c.x, c.y)]


def clear(scene: dict, to_bng, known, trees) -> tuple[int, int]:
    """known(polygons in BNG) -> which are within AWAY_M of a mapped building. Returns how many went and how many trees came"""
    b = scene.get("b") or []
    if not b:
        return 0, 0
    g = np.array([plan(p) for p in b], dtype=object)
    i, j = shapely.STRtree(g).query(g, predicate="dwithin", distance=TOUCH_M)
    n, group = connected_components(coo_matrix((np.ones(len(i)), (i, j)), shape=(len(g), len(g))), directed=False)
    named = np.bincount(group, [bool(p.get("k")) for p in b], n) > 0
    bng = shapely.transform(g, lambda q: np.column_stack(to_bng(q[:, 0], q[:, 1])))
    named |= np.bincount(group, known(bng), n) > 0
    out, new, kinds = set(), [], []
    edge = scene["size"] / 200 - 0.3
    square = shapely.box(-edge, -edge, edge, edge)
    old = np.asarray(scene.get("trees") or [], dtype="float64").reshape(-1, 5) / 100
    for q in np.flatnonzero(~named):
        ks = np.flatnonzero(group == q)
        whole, top = shapely.union_all(g[ks]), max(max(b[k]["v"][1::3]) - b[k]["base"] for k in ks) / 100
        if whole.area <= 0 or top <= HIGH_M:
            continue
        c = whole.centroid
        e, m = to_bng(np.array([c.x]), np.array([c.y]))
        inside, around = trees(float(e[0]), float(m[0]), whole.area)
        if inside < INSIDE or around < AROUND:
            continue
        ours = shapely.intersection(whole, square)          # a building can reach out over the square's border, a tree stands in it
        if ours.area < 0.01:
            continue
        out.update(ks.tolist())
        at = spread(ours)
        r = float(np.clip((ours.area / len(at) / np.pi) ** 0.5 * 1.25, 1.2, 4.5))
        here = [k for k in ks if shapely.intersection(g[k], square).area > 0]
        tall = max(here, key=lambda k: max(b[k]["v"][1::3]) - b[k]["base"])
        top = (max(b[tall]["v"][1::3]) - b[tall]["base"]) / 100
        peak = shapely.intersection(g[tall], square).point_on_surface()
        put = []
        for x, z in at:
            near = [k for k in here if g[k].distance(shapely.Point(x, z)) < 0.5] or here
            h = max(max(b[k]["v"][1::3]) - b[k]["base"] for k in near) / 100
            put.append((x, z, top if h < HIGH_M / 2 else h))          # a low bit of it: no reason to lose the tree
        if max(q[2] for q in put) < top - 0.5:
            put.insert(0, (peak.x, peak.y, top))          # its highest part fell between them
        for x, z, h in put:
            if (len(old) and ((np.hypot(old[:, 0] - x, old[:, 1] - z) < THERE_M) & (old[:, 2] > THERE * h)).any()):
                continue
            new += [round(x * 100), round(z * 100), round(h * 100), round(min(r, 0.45 * h) * 100), round(h * 22)]
            kinds.append(0)
    if out:
        scene["b"] = [p for k, p in enumerate(b) if k not in out]
        if new:
            if "tk" in scene:
                scene["tk"] = scene["tk"] + kinds
            scene["trees"] = (scene.get("trees") or []) + new
    return len({int(group[k]) for k in out}), len(kinds)


def solid(g):
    """Only the areas: what overlays leave can hold lines and points, which the next one chokes on"""
    parts = shapely.get_parts(g)
    return shapely.union_all(parts[shapely.get_dimensions(parts) == 2])


class Footprints:
    """The maps' own buildings, whole: a spot can hold a strip of one, and a square may not have its neighbour"""

    def __init__(self, polygons, told=None):
        self.g, self.tree = np.asarray(polygons, dtype=object), shapely.STRtree(polygons)
        self.told = np.zeros(len(self.g), bool) if told is None else np.asarray(told, bool)          # the maps give a height or floors

    def at(self, e: float, n: float) -> int | None:
        hit = self.tree.query(shapely.Point(e, n), predicate="intersects")
        return int(hit.min()) if len(hit) else None

    def deep(self, k: int) -> tuple[float, float]:
        """Its area, and how deep it is on average"""
        return float(self.g[k].area), float(2 * self.g[k].area / max(self.g[k].length, 1e-6))

    def __call__(self, e: float, n: float) -> float | None:
        """Footprint, m2, of the building there if it stands free"""
        k = self.at(e, n)
        if k is None:
            return None
        whole = self.g[k]
        return None if len(self.tree.query(whole, predicate="dwithin", distance=TOUCH_M)) > 1 else float(whole.area)


def new_homes(scene: dict, to_bng) -> list[tuple[float, float]]:
    """Where the maps have homes the laser never met: built since"""
    at = [np.asarray(p["v"], float).reshape(-1, 3).mean(0) / 100 for p in scene.get("b") or [] if p.get("est") and p.get("k") in HOMES]
    return [tuple(float(q[0]) for q in to_bng(np.array([c[0]]), np.array([c[2]]))) for c in at]


def huts(scene: dict, to_bng, footprint, ground, estate=lambda e, n: True) -> int:
    """Slim towers nobody measured become huts, and so does what no map has a word for either, unless estate(e, n): it stands among new homes.
    ground(x, z), all in cm. Running it again changes nothing"""
    did = 0
    for p in scene.get("b") or []:
        kind, y = p.get("k") or "", p["v"][1::3]
        if not p.get("est") or p["t"] != "flat" or max(y) != min(y) or any(t in kind for t in TALL):
            continue
        g = plan(p)
        if g.is_empty:
            continue
        c = g.point_on_surface()
        e, n = to_bng(np.array([c.x]), np.array([c.y]))
        at = footprint.at(float(e[0]), float(n[0]))
        unknown = not kind and at is not None and not footprint.told[at] and abs(p["eave"] - p["base"] - DEFAULT_CM) < 150 and not estate(float(e[0]), float(n[0]))
        area = footprint(float(e[0]), float(n[0]))
        if not unknown and (area is None or (area >= HOME_M2 and kind in HOMES)):
            continue
        under = ground(np.array(p["v"][0::3]), np.array(p["v"][2::3]))
        if not unknown and y[0] - float(np.median(under)) <= max(HUT_M + 0.5, SLIM * area ** 0.5) * 100:
            continue
        top = round(max(float(np.median(under)) + HUT_M * 100, float(np.max(under)) + 150))          # as roofs.py puts a roof nobody measured
        if top >= y[0]:
            continue
        p["v"][1::3] = [top] * len(y)
        for ring in p.get("w") or []:
            ring[2::3] = [top] * len(ring[2::3])
        p["eave"] = p["ridge"] = top
        p.pop("o", None)
        did += 1
    return did


def _mine(scene: dict, to_bng, footprint) -> dict[int, dict[int, float]]:
    """The parts that may belong to a shed, with their areas, by the building in the maps. Where extensions() has been, nothing is looked at again"""
    mine: dict[int, dict[int, float]] = {}
    for k, p in enumerate(scene.get("b") or []):
        if (p.get("k") or "") not in SHED_KINDS or (p["m"] not in ("concrete", "render", "brick") and not p.get("s")):
            continue
        g = plan(p)
        if g.is_empty:
            continue
        c = g.point_on_surface()
        e, n = to_bng(np.array([c.x]), np.array([c.y]))
        q = footprint.at(float(e[0]), float(n[0]))
        if q is not None and footprint.g[q].area >= SHED_M2:
            mine.setdefault(q, {})[k] = g.area
    return {q: ks for q, ks in mine.items() if not any(scene["b"][k].get("s") for k in ks)}


def shed_ids(scene: dict, to_bng, footprint) -> set[int]:
    """Which buildings of the maps are sheds. The scene must hold them whole (a square before borders): a spot may see only a strip of one"""
    b, out = scene.get("b") or [], set()
    for q, area in _mine(scene, to_bng, footprint).items():
        m2, deep = footprint.deep(q)
        stacks = sum(o[0] == CHIMNEY for k in area for o in b[k].get("o") or [])
        if deep < SHED_DEEP_M or stacks > (SHED_STACKS if deep < HALL_DEEP_M else HALL_STACKS) / 100 * sum(area.values()):
            continue
        main = b[max(area, key=lambda k: (area[k], -k))]
        low = SHOP_LOW_M if main.get("k") in ("retail", "commercial") else SHED_LOW_M
        if (main["eave"] - main["base"]) / 100 < low and (main["t"] != "flat" or m2 >= SHED_FLAT_M2):
            out.add(q)
    return out


def sheds(scene: dict, to_bng, footprint, ids) -> int:
    """The parts of those are clad in metal. Running it again changes nothing"""
    b, did = scene.get("b") or [], 0
    for q, area in _mine(scene, to_bng, footprint).items():
        for k in area if q in ids else ():
            if (b[k]["eave"] - b[k]["base"]) / 100 < SHED_LOW_M + 3:
                b[k]["m"] = "metal"
                b[k]["o"] = [o for o in b[k].get("o") or [] if o[0] != CHIMNEY]
                if not b[k]["o"]:
                    del b[k]["o"]
                did += 1
    return did


def one_colour(scene: dict, to_bng, footprint) -> int:
    """A big metal building in several pieces has one name for its colours (`s`), from the middle of its outline in the maps"""
    b, own = scene.get("b") or [], {}
    for k, p in enumerate(b):
        if p["m"] != "metal" or p.get("s"):
            continue
        g = plan(p)
        if g.is_empty:
            continue
        c = g.point_on_surface()
        e, n = to_bng(np.array([c.x]), np.array([c.y]))
        q = footprint.at(float(e[0]), float(n[0]))
        if q is not None and footprint.g[q].area >= SHED_M2:
            own.setdefault(q, []).append(k)
    e0, n0 = (float(q[0]) for q in to_bng(np.zeros(1), np.zeros(1)))
    did = 0
    for q, ks in own.items():
        if len(ks) > 1:
            c, tall = footprint.g[q].centroid, max(b[k]["eave"] - b[k]["base"] for k in ks)
            for k in ks:
                b[k]["s"] = [round((c.x - e0) * 100), round((n0 - c.y) * 100), int(tall)]
                did += 1
    return did


def lean(p: dict, house, others) -> bool:
    """The laser leaves up to a metre between a house and what's built on to it: pull the wall that faces the house up to it,
    unless that would fold it, part its walls from its roof or push it into one of the others"""
    v = np.asarray(p["v"], dtype="float64").reshape(-1, 3)
    before = plan(p)
    gap = before.distance(house)
    if not 0.05 < gap <= BESIDE_M:
        return False

    def to(x, z):
        """New places for corners, in the scene's units"""
        at = shapely.points(np.column_stack([x, z]) / 100)
        far = shapely.distance(at, house)
        near = shapely.get_coordinates(shapely.get_point(shapely.shortest_line(at, house), 1)) * 100
        move = (far > 0) & (far <= gap + 0.35)
        return np.where(move, near[:, 0], x).round(), np.where(move, near[:, 1], z).round()
    q = {**p, "v": list(p["v"])}
    x, z = to(v[:, 0], v[:, 2])
    q["v"][0::3], q["v"][2::3] = x.astype(int).tolist(), z.astype(int).tolist()
    f = np.asarray(p["f"], int).reshape(-1, 3)

    def turn(a, b):
        t = np.column_stack([a, b])[f]
        d, e = t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]
        return d[:, 0] * e[:, 1] - d[:, 1] * e[:, 0]
    was, now = turn(v[:, 0], v[:, 2]), turn(x, z)
    if ((np.abs(was) > 20) & (now * np.sign(was) < 0.1 * np.abs(was))).any():          # turned over, or squashed flat
        return False
    after = plan(q)
    new = solid(after.difference(before))
    if not before.area * 0.98 <= after.area <= before.area * 1.8 or any(new.intersection(o).area > 0.02 for o in (house, *others)):
        return False
    for ring in p.get("w") or []:
        a, b = np.array(ring[0::3], float), np.array(ring[1::3], float)
        off, off2 = (shapely.distance(shapely.points(np.column_stack(c) / 100), shapely.boundary(o)) for c, o in (((a, b), before), (to(a, b), after)))
        if (off2 > off + 0.04).any():
            return False
    p["v"] = q["v"]
    for ring in p.get("w") or []:
        x, z = to(np.array(ring[0::3], float), np.array(ring[1::3], float))
        ring[0::3], ring[1::3] = x.astype(int).tolist(), z.astype(int).tolist()
    return True


def extensions(scene: dict) -> int:
    """Unmapped parts against a building become part of it. Running it again changes nothing, but for a rare one about as big as its shed"""
    b = scene.get("b") or []
    loose = [k for k, p in enumerate(b) if p["m"] == "concrete" and not p.get("k") and not p.get("est")]
    if not loose or len(loose) == len(b):
        return 0
    g = np.array([plan(p) for p in b], dtype=object)
    area, top = shapely.area(g), np.array([max(p["v"][1::3]) for p in b]) / 100
    homes = {k for k, p in enumerate(b) if p["m"] in WALLS and (p.get("k") or "") not in NOT_HOMES and p["eave"] - p["base"] <= HOUSE_CM}
    halls = {k for k, p in enumerate(b) if p["m"] == "metal" and (p.get("k") or "") not in NOT_HOMES}
    some = {k for k in loose if area[k] > 0}
    tree, joins = shapely.STRtree(g), {}

    def takes(j, k):
        if j in halls:
            return area[k] <= area[joins.get(j, j)] and top[k] <= top[j] + OVER_SHED_M
        return j in homes and area[k] <= EXTRA_M2 and top[k] <= top[j] + OVER_M
    while True:          # a porch on an extension on a house
        new = {}
        for k in sorted(some - joins.keys()):
            near = [int(j) for j in tree.query(g[k], predicate="dwithin", distance=BESIDE_M) if takes(int(j), k)]
            if near:
                beside = g[k].buffer(BESIDE_M)
                new[k] = max(near, key=lambda j: (beside.intersection(g[j]).area, -j))          # the one it leans on most
        if not new:
            break
        for k, j in new.items():
            joins[k] = joins.get(j, j)
            if lean(b[k], g[j], [g[int(o)] for o in tree.query(g[k], predicate="dwithin", distance=BESIDE_M * 3) if int(o) not in (j, k)]):
                g[k] = plan(b[k])
        for k, j in new.items():
            (halls if j in halls else homes).add(k)
        tree = shapely.STRtree(g)          # what stands against these goes by their new places
    if joins:
        seeds = anchors(b)
        name = {j: tuple(seeds[j]) for j in set(joins.values())}
        named = set(name.values())
        for k, p in enumerate(b):
            if k in joins:
                p["m"], p["s"] = b[joins[k]]["m"], list(name[joins[k]])
                if p["m"] == "metal" and p.get("o"):          # no chimneys on a shed
                    p["o"] = [o for o in p["o"] if o[0] != CHIMNEY]
                    if not p["o"]:
                        del p["o"]
            elif tuple(seeds[k]) in named:
                p["s"] = list(seeds[k])          # rounded here: the page would work it out a hair differently
    return len(joins)


def main(argv=None) -> None:
    import rasterio

    from .cliffs import squares
    from .landmarks import _ground
    from .config import load_region
    from .rooftops import square_frame
    from .scene3d import discover_previews
    from .scene_frame import Frame
    from .sources import overture
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--whole", type=Path, help="with --web: the squares as they were BEFORE this step, which decide what is a shed")
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    region = load_region(a.region)
    maps = overture.load_layer(region, "buildings")
    footprint = Footprints(maps.geometry.values, maps[["height", "num_floors"]].gt(0).any(axis=1).to_numpy())
    tree = footprint.tree

    def known(p):
        hit = np.zeros(len(p), bool)
        hit[tree.query(p, predicate="dwithin", distance=AWAY_M)[0]] = True
        return hit
    with rasterio.open(region.cache_dir / "lidar_vom_1m.tif") as v:
        trees = Trees(v.read(1), v.transform, v.nodata)
    if a.web:
        frames = {k: Frame.from_preview(s.png, s.preview, s.cx, s.cy) for k, s in discover_previews(a.web).items()}
    else:
        frames = {k: square_frame(*t) for k, t in squares(a.dir)}
    whole = a.whole or (None if a.web else a.dir)
    ids, fresh = set(), []
    for k, t in squares(whole) if whole else ():
        s, frame = json.loads((whole / f"{k}.json").read_text()), square_frame(*t)
        ids |= shed_ids(s, frame.to_bng, footprint)
        fresh += new_homes(s, frame.to_bng)
    near = cKDTree(np.array(fresh or [(0.0, 0.0)]))

    def estate(e, n):
        return not whole or len(near.query_ball_point((e, n), ESTATE_M)) >= ESTATE_N
    files = gone = came = low = more = clad = 0
    for k, frame in sorted(frames.items()):
        f = a.dir / f"{k}.json"
        if not f.exists():
            continue
        s = json.loads(f.read_text())
        x, y = clear(s, frame.to_bng, known, trees)
        z = huts(s, frame.to_bng, footprint, _ground(s, frame.ground if a.web else None), estate)
        c = sheds(s, frame.to_bng, footprint, ids)          # before the extensions: theirs aren't of brick either
        clad += c
        c += one_colour(s, frame.to_bng, footprint)
        n = extensions(s)          # last: what has a kind counts as mapped above
        more += n
        if not x and not z and not n and not c:
            continue
        low += z
        files, gone, came = files + 1, gone + x, came + y
        if a.write:
            tmp = f.with_name(f".{f.name}.tmp")
            tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
            tmp.replace(f)
    print(f"{gone} false buildings in {files} files, {came} trees in their place, {low} towers nobody measured are huts, {more} extensions belong to their house, {clad} parts of big sheds clad in metal")


if __name__ == "__main__":
    main()
