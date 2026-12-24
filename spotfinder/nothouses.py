"""Trees the survey calls buildings.

A dense crown gives the laser one solid surface, so some stand in our scenes as little brick towers in a wood. They are told apart by
three things together: no map knows a building there or close by, the Environment Agency's tree-height map (which leaves buildings out) has
trees where the "building" stands, and trees beside it too. Each becomes the tree it is. Back extensions, which the maps leave out as well,
have no trees in that map and touch or nearly touch a mapped house. Of 48 looked at on satellite pictures 44 were trees.

And towers nobody measured. A building the laser never met (`est`) is as tall as the map says. For whole estates built since that's right, but sheds,
solar panels and bare grass stood there as slim towers too: what stands free and is taller than its footprint makes likely becomes a low hut.

And extensions: what the laser saw against a house and no map has (kitchens, porches, garages) is part of the house. It takes the house's material, and
both get `s`, the name wall colours come from (buildingAnchors in scene3d.js, anchors in borders.py). Its kind stays empty: it isn't mapped.

On finished scenes, after waterside and before borders (whole buildings): python -m spotfinder.nothouses <region> <dir> [--web ..] [--write]"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from .borders import anchors

HIGH_M = 5.0           # lower ones are often what they seem: garages, sheds and vans under a tree
AWAY_M = 4.0           # from any building the maps know
TOUCH_M = 0.5
INSIDE = 0.7           # share of where it stands that is trees in the tree-height map
AROUND, AROUND_M = 0.1, 6.0          # and of the ring round it: a lorry or a tank can have some on it, but stands in the open
ONE_TREE_M2 = 45.0     # more than this is several trees
APART_M = 5.0
THERE_M, THERE = 2.5, 0.6          # a tree this close and this much of its height is there already


HUT_M, SLIM = 3.0, 1.25          # height of a hut; taller than this many times the side of its footprint is unlikely
HOMES, HOME_M2 = ("house", "residential", "detached", "semidetached_house", "terrace", "apartments", "dormitory", "hotel"), 25.0          # narrow ones are real from this size
TALL = ("tank", "silo", "tower", "chimney", "church", "chapel", "cathedral", "lighthouse", "monument", "mast", "windmill", "cooling", "stadium")

EXTRA_M2, BESIDE_M, OVER_M = 60.0, 1.0, 0.7          # an extension: up to this big, this near its house, no higher than this over it
WALLS, NOT_HOMES = ("brick", "render", "stone"), ("pier", "rock", "stadium", "ship")
HOUSE_CM = 1500         # taller ones are named by borders.towers()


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
    return shapely.union_all(shapely.make_valid(shapely.polygons(v[np.asarray(p["f"], dtype=int).reshape(-1, 3)])))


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


class Footprints:
    """The maps' own buildings, whole: a spot can hold a strip of one, and a square may not have its neighbour"""

    def __init__(self, polygons):
        self.g, self.tree = np.asarray(polygons, dtype=object), shapely.STRtree(polygons)

    def __call__(self, e: float, n: float) -> float | None:
        """Footprint, m2, of the building there if it stands free"""
        at = self.tree.query(shapely.Point(e, n), predicate="intersects")
        if not len(at):
            return None
        whole = self.g[at[0]]
        return None if len(self.tree.query(whole, predicate="dwithin", distance=TOUCH_M)) > 1 else float(whole.area)


def huts(scene: dict, to_bng, footprint, ground) -> int:
    """Slim towers nobody measured become huts. ground(x, z), all in cm. Running it again changes nothing"""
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
        area = footprint(float(e[0]), float(n[0]))
        if area is None or (area >= HOME_M2 and kind in HOMES):
            continue
        under = ground(np.array(p["v"][0::3]), np.array(p["v"][2::3]))
        if y[0] - float(np.median(under)) <= max(HUT_M + 0.5, SLIM * area ** 0.5) * 100:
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


def extensions(scene: dict) -> int:
    """Small unmapped parts against a building become part of it. Running it again changes nothing"""
    b = scene.get("b") or []
    loose = [k for k, p in enumerate(b) if p["m"] == "concrete" and not p.get("k") and not p.get("est")]
    if not loose or len(loose) == len(b):
        return 0
    g = np.array([plan(p) for p in b], dtype=object)
    area, top = shapely.area(g), np.array([max(p["v"][1::3]) for p in b]) / 100
    homes = {k for k, p in enumerate(b) if p["m"] in WALLS and (p.get("k") or "") not in NOT_HOMES and p["eave"] - p["base"] <= HOUSE_CM}
    small = {k for k in loose if 0 < area[k] <= EXTRA_M2}
    tree, joins = shapely.STRtree(g), {}
    while True:          # a porch on an extension on a house
        new = {}
        for k in sorted(small - joins.keys()):
            near = [int(j) for j in tree.query(g[k], predicate="dwithin", distance=BESIDE_M) if int(j) in homes and top[k] <= top[j] + OVER_M]
            if near:
                beside = g[k].buffer(BESIDE_M)
                j = max(near, key=lambda j: (beside.intersection(g[j]).area, -j))          # the one it leans on most
                new[k] = joins.get(j, j)
        if not new:
            break
        joins.update(new)
        homes |= new.keys()
    if joins:
        seeds = anchors(b)
        name = {j: tuple(seeds[j]) for j in set(joins.values())}
        named = set(name.values())
        for k, p in enumerate(b):
            if k in joins:
                p["m"], p["s"] = b[joins[k]]["m"], list(name[joins[k]])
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
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    region = load_region(a.region)
    footprint = Footprints(overture.load_layer(region, "buildings").geometry.values)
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
    files = gone = came = low = more = 0
    for k, frame in sorted(frames.items()):
        f = a.dir / f"{k}.json"
        if not f.exists():
            continue
        s = json.loads(f.read_text())
        x, y = clear(s, frame.to_bng, known, trees)
        z = huts(s, frame.to_bng, footprint, _ground(s, frame.ground if a.web else None))
        n = extensions(s)          # last: what has a kind counts as mapped above
        more += n
        if not x and not z and not n:
            continue
        low += z
        files, gone, came = files + 1, gone + x, came + y
        if a.write:
            tmp = f.with_name(f".{f.name}.tmp")
            tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
            tmp.replace(f)
    print(f"{gone} false buildings in {files} files, {came} trees in their place, {low} towers nobody measured are huts, {more} extensions belong to their house")


if __name__ == "__main__":
    main()
