"""Rock faces the laser saw that came out as buildings, posts and thin trees.

The ground model is a 5 m one and rounds a cliff off, so hits on the face and its edge read as things standing metres above the
ground. What gives them away: nobody mapped them, the ground beside them climbs steeply, and they end where the cliff top does.

On finished files, squares or spots, after stands, before waterside and borders:
`python -m spotfinder.cliffs <region> <dir> [--web <web data dir>, for the spots' files] [--write]`; without --write it only counts."""
from __future__ import annotations

import argparse
import json
import logging
import re
from pathlib import Path

import numpy as np
import shapely
from scipy import ndimage
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

log = logging.getLogger("spotfinder.cliffs")
NEAR_M = 15.0          # the cliff top is at most this far off
RISE_M = 5.0           # and at least this much higher
OVER_M, OVER = 2.0, 0.6     # the thing reaches no further above it than this, plus this share of the climb: the model has cliff tops too low as well
THIN = 0.25            # crown radius for its height: among removed rubble (within BY_M) such a tree is rock too; woods on a slope stay
BY_M = 12.0
POST_M = 12.0          # a lump is one 2 m cell: this high on steep ground it's rock, however high the cliff is in the model
# What's left by the open sea and nobody mapped: a crag or a stack. It keeps its measured shape and is drawn as rock (kind "rock").
# Looked at on satellite pictures, 32 of the 33 groups this finds in the spots were cliffs or stacks, one the ramp of a railway bridge.
CRAG_SHARE, CRAG_PIECES, CRAG_FEW = 0.2, 4, 0.5     # share of it on steep ground, in this many pieces or more; fewer pieces need the last, and a shape no shed has
LUMP_M = 6.0           # a lump this high that ends where the cliff does is rock wherever it stands
PIECE_M2 = 25.0        # rubble comes in small pieces, a roof nobody mapped in a few big ones
SMALL_M2 = 60.0        # one or two pieces no bigger than this don't have to prove it
TOUCH_M = 0.7
STEEP_SHARE, ROCK_SHARE = 0.75, 0.6
KEYS = ("b", "blk", "trees", "poles", "rock")
# By the open sea: how far off, and how much the ground climbs there. Looked at on satellite pictures, 72 of 76 such lumps and trees
# outside a mapped wood were cliff edges, sea walls, promenades or boulders; all 12 in a mapped wood were trees.
COAST = ((70.0, 1.5), (150.0, 3.0))
SEA_WIDE_M = 250.0     # narrower water (harbours, estuaries) has gardens and parks beside it
WOOD_M = 6.0


class Ground:
    def __init__(self, dtm: np.ndarray, bbox, res: float = 5.0):
        bad = ~np.isfinite(dtm)
        self.low = ndimage.uniform_filter(np.where(bad, 0, dtm).astype("float32"), size=3, mode="nearest")
        k = int(np.ceil(NEAR_M / res))
        i, j = np.mgrid[-k:k + 1, -k:k + 1]
        self.top = ndimage.maximum_filter(np.where(bad, -99, dtm).astype("float32"), footprint=np.hypot(i, j) * res <= NEAR_M, mode="nearest")
        self.x0, self.y1, self.res = bbox[0], bbox[3], res

    def rise(self, x, y) -> np.ndarray:
        """How far the highest ground nearby lies above the (smoothed) ground here."""
        c, r = (np.asarray(x, dtype="float64") - self.x0) / self.res - 0.5, (self.y1 - np.asarray(y, dtype="float64")) / self.res - 0.5
        return (ndimage.map_coordinates(self.top, [r, c], order=0, mode="nearest") - ndimage.map_coordinates(self.low, [r, c], order=1, mode="nearest"))


class Either:
    """Two ground models, the steeper answer. The newer laser surveys leave sea stacks out of the ground (Marsden Rock: 1 m, 28 m in the older
    one), so on them alone a stack stands on a flat beach like a house. Only for what lies by the open sea."""

    def __init__(self, *models):
        self.models = models

    def rise(self, x, y) -> np.ndarray:
        return np.maximum.reduce([m.rise(x, y) for m in self.models])


def rock(h, rise) -> np.ndarray:
    return (np.asarray(rise) >= RISE_M) & (np.asarray(h) <= np.asarray(rise) * (1 + OVER) + OVER_M)


def clear(scene: dict, ground: Ground, to_bng, known=None, shore=None, coast_ground=None) -> dict:
    """Takes them out. known(polygons in BNG) -> which touch a building the maps know. shore(e, n) -> which lie by the open sea. to_bng(x, z) -> easting, northing.
    coast_ground: what a crag or stack is judged by, if not the ground (Either). What it finds is kept as rock, never taken out: the ground may not have it."""
    got = dict.fromkeys(KEYS, 0)

    def at(x, z):
        e, n = to_bng(np.asarray(x, dtype="float64"), np.asarray(z, dtype="float64"))
        return np.asarray(e), np.asarray(n)
    b = scene.get("b") or []
    loose, rubble = [i for i, p in enumerate(b) if p["k"] == "" and p["v"]], None
    if loose:
        # what touches belongs together: a rock face goes as a whole, a building stays as a whole
        v = [np.asarray(b[i]["v"], dtype="float64").reshape(-1, 3)[:, [0, 2]] / 100 for i in loose]
        g = np.array([shapely.convex_hull(shapely.multipoints(q)) for q in v], dtype=object)
        i, j = shapely.STRtree(g).query(g, predicate="dwithin", distance=TOUCH_M)
        n, group = connected_components(coo_matrix((np.ones(len(i)), (i, j)), shape=(len(g), len(g))), directed=False)
        c = shapely.centroid(g)
        rise = ground.rise(*at(shapely.get_x(c), shapely.get_y(c)))
        h = np.array([max(b[i]["eave"], b[i]["ridge"]) - b[i]["base"] for i in loose]) / 100
        w = np.maximum(shapely.area(g), 0.2)
        area, parts = np.bincount(group, w, n), np.bincount(group, minlength=n)
        steep, low = np.bincount(group, w * (rise >= RISE_M), n) / area, np.bincount(group, w * rock(h, rise), n) / area
        out = (steep >= STEEP_SHARE) & (low >= ROCK_SHARE) & ((area < SMALL_M2) | (area / parts < PIECE_M2))
        if known is not None:
            real = np.bincount(group, known(shapely.transform(g, lambda q: np.column_stack(at(q[:, 0], q[:, 1])))), n) > 0
            out &= ~real
        gone = {loose[q] for q in np.flatnonzero(out[group])}
        if shore is not None and known is not None:
            odd = np.bincount(group, w * np.array([b[q].get("t") == "complex" for q in loose]), n) / area
            if coast_ground is not None:
                steep = np.bincount(group, w * (coast_ground.rise(*at(shapely.get_x(c), shapely.get_y(c))) >= RISE_M), n) / area
            crag = ~out & ~real & np.where(parts >= CRAG_PIECES, steep >= CRAG_SHARE, (steep >= CRAG_FEW) & (odd >= 0.5))
            crag &= np.bincount(group, ~shore(*at(shapely.get_x(c), shapely.get_y(c))), n) == 0
            for q in np.flatnonzero(crag[group]):
                b[loose[q]].update(k="rock", m="stone")
                b[loose[q]].pop("o", None)
            got["rock"] = int(crag[group].sum())
        got["b"] = len(gone)
        if gone:
            rubble = shapely.STRtree(g[out[group]])
            scene["b"] = [p for i, p in enumerate(b) if i not in gone]
    for key, n in (("blk", 3), ("trees", 5)):
        r = np.asarray(scene.get(key) or [], dtype="float64").reshape(-1, n)
        if not len(r):
            continue
        rise = ground.rise(*at(r[:, 0] / 100, r[:, 1] / 100))
        out = rock(r[:, 2] / 100, rise)
        if key == "trees":
            out &= r[:, 3] < THIN * r[:, 2]
        by = np.zeros(len(r), bool)
        if rubble is not None:
            by[rubble.query(shapely.points(r[:, 0] / 100, r[:, 1] / 100), predicate="dwithin", distance=BY_M)[0]] = True
        if key == "blk":
            by |= r[:, 2] / 100 > LUMP_M
            out |= (r[:, 2] / 100 > POST_M) & (rise >= RISE_M)
        out &= by
        got[key] = int(out.sum())
        if out.any():
            scene[key] = [q for q, o in zip(scene[key], np.repeat(out, n)) if not o]
            if key == "trees" and scene.get("tk"):
                scene["tk"] = [q for q, o in zip(scene["tk"], out) if not o]
    poles = scene.get("poles") or []
    masts = [p for p in poles if p["k"] == "mast"]          # nottrees.py's: slim trees taken for masts
    if masts and rubble is not None:
        out = rock([p["h"] / 100 for p in masts], ground.rise(*at([p["x"] / 100 for p in masts], [p["z"] / 100 for p in masts])))
        out[~np.isin(np.arange(len(masts)), rubble.query(shapely.points([[p["x"] / 100, p["z"] / 100] for p in masts]), predicate="dwithin", distance=BY_M)[0])] = False       # a real one on a cliff top stays
        gone = {id(p) for p, o in zip(masts, out) if o}
        got["poles"] = len(gone)
        if gone:
            scene["poles"] = [p for p in poles if id(p) not in gone]
    return got


class Coast:
    """Which points stand on a slope by the open sea, outside any wood the maps know."""

    def __init__(self, sea, woods):
        wide = shapely.buffer(shapely.buffer(sea, -SEA_WIDE_M), SEA_WIDE_M)
        self.bands = [(shapely.buffer(wide, d), rise) for d, rise in COAST]
        for g, _ in self.bands:
            shapely.prepare(g)
        self.woods = shapely.STRtree(woods)

    def near(self, bbox) -> bool:
        return bool(shapely.intersects(self.bands[-1][0], shapely.box(*bbox)))

    def beside(self, e, n) -> np.ndarray:
        return shapely.contains_xy(self.bands[-1][0], e, n)

    def __call__(self, e, n, rise) -> np.ndarray:
        out = np.zeros(len(e), bool)
        for g, least in self.bands:
            out |= (rise >= least) & shapely.contains_xy(g, e, n)
        if out.any():
            i = np.flatnonzero(out)
            out[i[self.woods.query(shapely.points(e[i], n[i]), predicate="dwithin", distance=WOOD_M)[0]]] = False
        return out


def by_the_sea(scene: dict, ground: Ground, to_bng, coast: Coast) -> dict:
    """Takes out the lumps and trees that are really the edge of a cliff or a sea wall."""
    got = {}
    for key, n in (("blk", 3), ("trees", 5)):
        r = np.asarray(scene.get(key) or [], dtype="float64").reshape(-1, n)
        if not len(r):
            continue
        e, nn = (np.asarray(v, dtype="float64") for v in to_bng(r[:, 0] / 100, r[:, 1] / 100))
        out = coast(e, nn, ground.rise(e, nn))
        if out.any():
            got[key] = int(out.sum())
            scene[key] = [q for q, o in zip(scene[key], np.repeat(out, n)) if not o]
            if key == "trees" and scene.get("tk"):
                scene["tk"] = [q for q, o in zip(scene["tk"], out) if not o]
    return got


class Known:
    def __init__(self, polygons):
        self.tree = shapely.STRtree(polygons)

    def __call__(self, g) -> np.ndarray:
        hit = np.zeros(len(g), bool)
        hit[self.tree.query(g, predicate="dwithin", distance=1.0)[0]] = True
        return hit


def squares(d: Path) -> list[tuple[str, tuple[int, int]]]:
    return [(f.stem, (int(m[1]), int(m[2]))) for f in d.glob("*.json") if (m := re.fullmatch(r"(\d+)_(\d+)", f.stem))]


def main(argv=None) -> None:
    from .config import load_region
    from .context import load_dtm, load_tile_dtm
    from .scene_frame import Frame
    from .rooftops import square_frame
    from .scene3d import discover_previews
    from .sources import overture
    ap = argparse.ArgumentParser()
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    region = load_region(a.region)
    ground = Ground(load_dtm(region)[0], region.bbox)
    wide = Either(ground, Ground(load_tile_dtm(region)[0], region.bbox))
    known = Known(overture.load_layer(region, "buildings").geometry.values)
    water, land = overture.load_layer(region, "water"), overture.load_layer(region, "land")
    flat = ["Polygon", "MultiPolygon"]
    sea = shapely.union_all(water.geometry[water["subtype"].isin(["ocean"]) & water.geometry.geom_type.isin(flat)].values)
    coast = Coast(sea, land.geometry[land["subtype"].isin(["forest", "shrub"]) & land.geometry.geom_type.isin(flat)].values)
    if a.web:
        frames = {k: Frame.from_preview(s.png, s.preview, s.cx, s.cy) for k, s in discover_previews(a.web).items()}
    else:
        frames = {k: square_frame(*t) for k, t in squares(a.dir)}
    total, most = dict.fromkeys(KEYS, 0), []
    for k, frame in sorted(frames.items()):
        f = a.dir / f"{k}.json"
        if not f.exists():
            continue
        s = json.loads(f.read_text())
        got = clear(s, ground, frame.to_bng, known, coast.beside, wide)
        half = s["size"] / 200
        e, n = frame.to_bng(np.array([-half, half]), np.array([-half, half]))
        if coast.near((min(e), min(n), max(e), max(n))):
            for key, more in by_the_sea(s, wide, frame.to_bng, coast).items():
                got[key] += more
        if not sum(got.values()):
            continue
        most.append((sum(got.values()), k, tuple(got.values())))
        for key in KEYS:
            total[key] += got[key]
        if a.write:
            tmp = f.with_name(f".{f.name}.tmp")
            tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
            tmp.replace(f)
    print(len(most), "files changed", total)
    print(sorted(most, reverse=True)[:12])


if __name__ == "__main__":
    main()
