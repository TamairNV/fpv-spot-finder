"""Quay walls along the rivers in town. The ground model is 5 m coarse and dips under the water, so a quay came out as a sandy beach.

Where the 2 m laser heights jump at the mapped edge of a river or dock and are level behind it, and it's in town and not a green bank,
the ground gets an edge of its own: an upright wall down into the water, and a paved strip at the measured height that reaches back to
where the ground is right again. Position from the map, height from the laser; the stone is typical.

They are `br` parts of kind `quay`. After borders, like landmarks, and safe to run again:

    python -m spotfinder.quays <region> <dir of squares>
    python -m spotfinder.quays <region> <dir of scenes> --web <the region's published folder>"""
import argparse
import json
from pathlib import Path

import numpy as np
import rasterio
import shapely
from scipy.ndimage import gaussian_filter1d, maximum_filter1d, median_filter

from .borders import faces_in
from .landmarks import write

KIND = "quay"
STEP = 2.0                                            # metres between the cross-sections
ACROSS = np.array([-1.2, 0.8, 3.0, 5.5, 8.0, 10.5])   # how far behind the edge each row of corners is; the first is the wall
RISE, HIGH, LEVEL = 1.2, 8.0, 0.9                     # a quay stands this much over the water, at most that, and the ground behind it is as level as this
SHORTEST_M, GAP_M, ALONG_M = 30.0, 8.0, 100.0
WOODED = 0.4                                          # a bank with trees on more of it than this is a bank
DEEP = 2.0                                            # the wall goes this far under the water
WATER = ("river", "canal", "water")                   # no lakes: their mapped edges are the bank's
TOWN = ("developed", "residential", "pedestrian", "transportation", "construction")
GREEN = ("agriculture", "managed", "park", "golf", "horticulture", "protected", "cemetery")


class Heights:
    """A raster read once, looked up between its cells"""

    def __init__(self, path: Path):
        with rasterio.open(path) as d:
            self.a, self.t, self.none = d.read(1), d.transform, d.nodata

    def at(self, x, y) -> np.ndarray:
        c, r = (np.asarray(x) - self.t.c) / self.t.a - 0.5, (np.asarray(y) - self.t.f) / self.t.e - 0.5
        i, j = np.floor(r).astype(int), np.floor(c).astype(int)
        ok = (i >= 0) & (j >= 0) & (i < self.a.shape[0] - 1) & (j < self.a.shape[1] - 1)
        i, j, u, v = np.where(ok, i, 0), np.where(ok, j, 0), r - np.floor(r), c - np.floor(c)
        q = [self.a[i + p, j + s].astype(float) for p, s in ((0, 0), (0, 1), (1, 0), (1, 1))]
        q = [np.where((k == self.none) | (k < -50), np.nan, k) for k in q] if self.none is not None else q
        z = (q[0] * (1 - v) + q[1] * v) * (1 - u) + (q[2] * (1 - v) + q[3] * v) * u
        return np.where(ok, z, np.nan)


def edges(water) -> list[np.ndarray]:
    """The banks of a union of water polygons as points STEP apart, land on the left"""
    out = []
    for p in shapely.get_parts(water):
        p = shapely.orient_polygons(p.simplify(0.6), exterior_cw=True)          # clockwise: outside, the land, is on the left
        for ring in (p.exterior, *p.interiors):
            n = int(ring.length // STEP)
            if n >= 8:
                q = shapely.get_coordinates(shapely.line_interpolate_point(ring, np.arange(n) * ring.length / n))
                out.append(q)
    return out


def inland(q: np.ndarray) -> np.ndarray:
    """Unit vectors towards the land, turned gently round corners"""
    t = np.roll(q, -1, 0) - np.roll(q, 1, 0)
    t = gaussian_filter1d(t, 1.0, axis=0, mode="wrap")
    t /= np.maximum(np.linalg.norm(t, axis=1), 1e-9)[:, None]
    return np.column_stack([-t[:, 1], t[:, 0]])


def runs(ok: np.ndarray) -> list[np.ndarray]:
    """Round a ring: the stretches where ok holds, short breaks closed, short stretches dropped"""
    n = len(ok)
    if ok.all():
        return [np.arange(n + 1) % n]
    # begin with the longest break, so that no stretch and no other break is cut in two
    starts = np.flatnonzero(~ok & np.roll(ok, 1))
    if not len(starts):
        return []
    longest = [int(np.argmax(np.roll(ok, -a))) for a in starts]
    first = int(starts[np.argmax(longest)])
    if max(longest) * STEP < GAP_M:
        return [np.arange(n + 1) % n]
    at = np.roll(np.arange(n), -first)
    o = ok[at].copy()
    for want, least in ((False, GAP_M), (True, SHORTEST_M)):
        e = np.flatnonzero(np.diff(np.concatenate([[not o[0]], o, [not o[-1]]])))
        for a, b in zip(e[:-1], e[1:]):
            if o[a] == want and (b - a) * STEP < least and (want or (a > 0 and b < n)):
                o[a:b] = not want
    e = np.flatnonzero(np.diff(np.concatenate([[False], o, [False]]).astype(int)))
    return [at[a:b] for a, b in zip(e[::2], e[1::2])]


def quay(q: np.ndarray, fine, coarse, town, green, tree=lambda x, y: np.zeros(len(x), bool)) -> list[tuple[np.ndarray, np.ndarray]]:
    """Meshes (corners in BNG + height, faces) for the quays on one bank"""
    n = inland(q)
    out = lambda d: (q[:, 0] + n[:, 0] * d, q[:, 1] + n[:, 1] * d)  # noqa: E731
    h = {d: fine.at(*out(d)) for d in (-9, -6, 2.5, 4, 5, 6, 8, 10.5, 14)}
    with np.errstate(invalid="ignore"):
        water = np.nanmin([h[-9], h[-6]], axis=0)
        top = np.nanmedian([h[4], h[5], h[6]], axis=0)
        rise = top - water
        ok = (rise > RISE) & (rise < HIGH) & (h[2.5] - water > 0.6 * rise) & (np.abs(h[10.5] - top) < LEVEL) & (np.abs(h[14] - top) < 1.6 * LEVEL)
    # the map leaves holes in what it calls town: a wall that carries on for a while is still the same quay
    ok &= maximum_filter1d(town(*out(12)).astype(np.uint8), 2 * int(ALONG_M / STEP) + 1, mode="wrap").astype(bool) & ~(green(*out(5)) & green(*out(12)))
    meshes = []
    wood = np.mean([tree(*out(d)) for d in (1.5, 4, 6.5, 9)], axis=0)
    for r in runs(ok):
        if wood[r].mean() > WOODED:
            continue
        good = np.isfinite(top[r]) & np.isfinite(water[r])
        if good.sum() < 5:
            continue
        k, whole = np.arange(len(r)), r[0] == r[-1]          # whole: all the way round, and back at its first point

        def smooth(a):
            a = np.interp(k, k[good], a[r][good])
            a = a[:-1] if whole else a
            a = gaussian_filter1d(median_filter(a, 7, mode="wrap" if whole else "nearest"), 1.5, mode="wrap" if whole else "nearest")
            return np.append(a, a[0]) if whole else a

        edge, low = smooth(top), smooth(water)
        rows = []
        for d in ACROSS:
            x, y = q[r, 0] + n[r, 0] * d, q[r, 1] + n[r, 1] * d
            if d < 4:
                z = edge
            else:
                a = np.fmax(fine.at(x, y), coarse.at(x, y))
                z = np.clip(np.where(np.isfinite(a), a, edge), edge - LEVEL, edge + LEVEL) + 0.05
                if d == ACROSS[-1]:
                    a = np.fmin(fine.at(x, y), coarse.at(x, y))          # its back dives into the ground that is drawn, the coarse one
                    z = np.where(np.isfinite(a), a, edge) - 0.25
            rows.append(np.column_stack([x, y, z]))
        foot = np.column_stack([rows[0][:, :2], low - DEEP])
        rows = [foot, rows[0], *rows]          # wall and top share no corners: a sharp edge
        back = np.column_stack([rows[-1][:, :2], rows[-1][:, 2] - 1.5])
        m, w = len(r), len(rows)
        v = np.concatenate([np.concatenate(rows), back])
        f = []
        for s in range(w - 1):
            if s == 1:
                continue
            a = s * m + np.arange(m - 1)
            f += [np.column_stack([a, a + 1, a + m]), np.column_stack([a + 1, a + m + 1, a + m])]
        if whole:          # no ends
            meshes.append((v, np.concatenate(f)))
            continue
        ends = [rows[j][e] for e in (0, -1) for j in (0, *range(2, w))] + [back[0], back[-1]]
        c = len(v)
        v = np.concatenate([v, np.array(ends)])
        e = w - 1
        for s, b, flip in ((c, c + 2 * e, False), (c + e, c + 2 * e + 1, True)):
            t = np.array([[s, s + j, s + j + 1] for j in range(1, e - 1)] + [[s, s + e - 1, b]])
            f.append(t[:, ::-1] if flip else t)
        meshes.append((v, np.concatenate(f)))
    return meshes


def region_quays(region) -> list[tuple[np.ndarray, np.ndarray]]:
    from .docks import docks
    from .sources import overture
    w = overture.load_layer(region, "water")
    flat = w.geometry.geom_type.isin(["Polygon", "MultiPolygon"])
    big = w["subtype"].isin(["river", "canal"]) | (w["class"] == "dock") | (w["subtype"].isin(WATER) & (w.geometry.area > 4000))
    water = shapely.union_all([*shapely.buffer(w.geometry[flat & big].values, 0.3), *(g for g, _ in docks(region))])
    u = overture.load_layer(region, "land_use")
    u = u[u.geometry.geom_type.isin(["Polygon", "MultiPolygon"])]
    b = overture.load_layer(region, "buildings").geometry.values
    land = lambda kinds: shapely.STRtree(u.geometry[u["subtype"].isin(kinds)].values)  # noqa: E731
    town_, green_, house = land(TOWN), land(GREEN), shapely.STRtree(b[shapely.area(b) > 60])

    def near(tree, x, y, r):
        ok = np.zeros(len(x), bool)
        p = shapely.points(x, y)
        ok[tree.query(p, predicate="dwithin", distance=r)[0] if r else tree.query(p, predicate="intersects")[0]] = True
        return ok

    town = lambda x, y: near(town_, x, y, 12.0) | near(house, x, y, 18.0)  # noqa: E731
    green = lambda x, y: near(green_, x, y, 0)  # noqa: E731
    fine, coarse = Heights(region.cache_dir / "lidar_dtm_2m.tif"), Heights(region.cache_dir / "dtm_5m.tif")
    vom = rasterio.open(region.cache_dir / "lidar_vom_1m.tif")
    veg = vom.read(1)

    def tree(x, y):
        r, c = ((y - vom.transform.f) / vom.transform.e).astype(int), ((x - vom.transform.c) / vom.transform.a).astype(int)
        ok = (r >= 0) & (c >= 0) & (r < veg.shape[0]) & (c < veg.shape[1])
        return ok & (veg[np.where(ok, r, 0), np.where(ok, c, 0)] > 0)

    return [m for q in edges(water) for m in quay(q, fine, coarse, town, green, tree)]


def put(scene: dict, meshes, cx: float, cy: float, zero: float) -> bool:
    """Into one scene: centre in BNG, y = 0 at `zero` m above sea level. Whether anything changed"""
    half = scene["size"] // 2
    was = [p for p in scene.get("br") or [] if p["k"] == KIND]
    br = [p for p in scene.get("br") or [] if p["k"] != KIND]
    got = []
    for v, f in meshes:
        q = np.round(np.column_stack([v[:, 0] - cx, v[:, 2] - zero, cy - v[:, 1]]) * 100).astype("int64")
        p = faces_in({"k": KIND, "v": q.ravel().tolist(), "f": f.ravel().tolist()}, (-half, -half, half, half))
        if p:
            got.append(p)
    if br or got:
        scene["br"] = br + got
    else:
        scene.pop("br", None)
    return got != was


IN_RIVER_CM, OUT_M = 1000, 4.0


def rivers(region):
    """The rivers as one area, and that area without the strip under the trees on its banks"""
    from .sources import overture
    w = overture.load_layer(region, "water")
    g = shapely.union_all(w.geometry[w.geometry.geom_type.isin(["Polygon", "MultiPolygon"]) & (w["subtype"] == "river")].values)
    return g, g.buffer(-OUT_M)


def main(argv=None) -> None:
    from .config import load_region
    from .landmarks import _pier
    from .scene3d import discover_previews
    from .scene_frame import Frame
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path)
    a = ap.parse_args(argv)
    if not (a.dir / "index.json").exists() and not a.web:
        ap.error("spots need --web: their centres and ground are there")
    region = load_region(a.region)
    meshes = region_quays(region)
    river, open_ = rivers(region)
    shapely.prepare(river)
    boxes = shapely.STRtree([shapely.box(*v[:, :2].min(0), *v[:, :2].max(0)) for v, _ in meshes])
    if a.web:
        frames = {k: Frame.from_preview(s.png, s.preview, s.cx, s.cy) for k, s in discover_previews(a.web).items()}
        places = [(k, f.cx, f.cy, f.ground_min, f.half) for k, f in frames.items()]
    else:
        places = [(k, *(int(t) * 320 + 160.0 for t in k.split("_")), 0.0, 160.0) for k in json.loads((a.dir / "index.json").read_text())["tiles"]]
    done = cleared = 0
    for k, cx, cy, zero, half in sorted(places):
        f = a.dir / f"{k}.json"
        near = boxes.query(shapely.box(cx - half, cy - half, cx + half, cy + half))
        box = shapely.box(cx - half, cy - half, cx + half, cy + half)
        wet = river.intersects(box)
        if not f.exists():
            continue
        text = f.read_text()
        if not wet and not len(near) and f'"{KIND}"' not in text:
            continue
        s = json.loads(text)
        new = put(s, [meshes[i] for i in sorted(near)], cx, cy, zero)
        # what stands out in the river is a dolphin, a dock or a pier, and no wood
        out = wet and _pier(s, river.intersection(box.buffer(30)), cx, cy, IN_RIVER_CM, open_.intersection(box.buffer(30)))
        done += new
        cleared += out
        if new or out:
            write(f, s)
    long = sum(len(v) // (len(ACROSS) + 3) * STEP for v, _ in meshes)
    print(f"{len(meshes)} quays, {long / 1000:.1f} km, in {done} files; {cleared} files with something out in a river")


if __name__ == "__main__":
    main()
