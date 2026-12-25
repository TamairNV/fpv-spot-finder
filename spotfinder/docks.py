"""Harbour water the maps don't have: locked docks and basins (Seaham, Blyth) came out as flat fields.

The survey flattens standing water to one height, so in the laser ground a dock is exactly level, unlike a beach or a quay. Fields,
pitches and big roofs can be as level, but not down at the height of the tide beside the sea or a tidal river. Used by waterside.py
(the water) and quays.py (the walls round it). Fenland below sea level: look there first, dead level fields near the sea would pass."""
from __future__ import annotations

import numpy as np
import rasterio
import shapely
from rasterio.features import rasterize, shapes
from rasterio.transform import from_origin
from rasterio.windows import Window
from rasterio.windows import transform as window_transform
from scipy import ndimage

LOW_M, HIGH_M = 0.7, 3.2           # above sea level: a locked dock is kept at high water. Level ground below half tide is mud
FLAT_M = 0.012                     # over 25 m
SMALLEST_M2 = 3000.0
SEA_M = 600.0                      # from mapped sea, river or dock
SAME_M = 0.25                      # what belongs to it on the 2 m grid: water comes out a little uneven, and a quay stands over a metre above it
ROUND_M = 400.0                    # how far round the level patch to look for the rest of it
HOLE_M2 = 1500.0                   # smaller gaps are ships and noise, not islands
MAPPED = 0.3                       # more of it than this on the map as water: the map's own edge stands


def level_patches(z: np.ndarray, near: np.ndarray, res: float) -> list[tuple[tuple[slice, slice], np.ndarray, float]]:
    """Dead level patches of a height grid at the tide's height: (window, mask in it, height)"""
    ok = near & (z > LOW_M) & (z < HIGH_M)
    span = ndimage.maximum_filter(z, 5) - ndimage.minimum_filter(z, 5)
    flat = ndimage.binary_dilation(ok & (span < FLAT_M), iterations=2) & ok
    flat &= ndimage.maximum_filter(z, 3) - ndimage.minimum_filter(z, 3) < 4 * FLAT_M
    lab, _ = ndimage.label(flat)
    out = []
    for i, w in enumerate(ndimage.find_objects(lab), 1):
        m = lab[w] == i
        if m.sum() * res * res >= SMALLEST_M2:
            out.append((w, m, float(np.median(z[w][m]))))
    return out


def polygon(z: np.ndarray, seed: np.ndarray, level: float, transform):
    """What hangs together with the seed at its level, as an area with calm edges"""
    lab, _ = ndimage.label(np.abs(z - level) < SAME_M)
    ids = np.unique(lab[seed])
    m = np.isin(lab, ids[ids > 0])
    m = ndimage.binary_opening(m, iterations=2)          # not up a gutter or a level path
    m = ndimage.binary_closing(m, iterations=2)
    g = [shapely.geometry.shape(s) for s, v in shapes(m.astype("uint8"), mask=m, transform=transform) if v]
    g = shapely.union_all([shapely.Polygon(p.exterior, [r for r in p.interiors if shapely.Polygon(r).area >= HOLE_M2]) for p in g])
    return g.buffer(2.0, join_style="mitre").buffer(-2.0, join_style="mitre").simplify(1.5)


class Basins:
    """The docks as cells of a frame. found: what docks() gives"""

    def __init__(self, found):
        self.found, self.tree = found, shapely.STRtree([g for g, _ in found])

    def cells(self, frame, n: int) -> list[tuple[np.ndarray, float, shapely.Geometry]]:
        """(mask of n x n cells, height of the water, its area in BNG) of each one in the frame"""
        near = self.tree.query(shapely.box(*frame.bounds)) if self.found else []
        t = from_origin(frame.bounds[0], frame.bounds[3], frame.size_m / n, frame.size_m / n)
        got = [(rasterize([(self.found[i][0], 1)], out_shape=(n, n), transform=t).astype(bool), *self.found[i]) for i in near]
        return [(m, z, g) for m, g, z in got]


def docks(region) -> list[tuple[shapely.Geometry, float]]:
    """-> (area in BNG, height of its water) of each one the maps don't have"""
    from .context import load_dtm
    from .sources import overture
    from .world import Heights
    fine = region.cache_dir / "lidar_dtm_2m.tif"
    if not fine.exists():
        return []
    w = overture.load_layer(region, "water")
    w = w[w.geometry.geom_type.isin(["Polygon", "MultiPolygon"])]
    tidal = w.geometry[w["subtype"].isin(["ocean", "river"]) | (w["class"] == "dock")].values
    if not len(tidal):
        return []
    known = shapely.union_all(w.geometry.values)
    house = overture.load_layer(region, "buildings").geometry.values
    house = shapely.STRtree(house[shapely.area(house) > 300])
    out = []
    z, res = Heights(load_dtm(region)[0], region.bbox).z, 5.0          # as the squares have it
    t = from_origin(region.bbox[0], region.bbox[3], res, res)
    sea = rasterize([(g, 1) for g in tidal], out_shape=z.shape, transform=t).astype(bool)
    if not sea.any():
        return []
    near = ndimage.distance_transform_edt(~sea) * res < SEA_M
    with rasterio.open(fine) as f:
        k = res / f.res[0]
        for (r, c), m, level in level_patches(z, near, res):
            pad = round(ROUND_M / res)
            r0, c0 = max(0, r.start - pad), max(0, c.start - pad)
            win = Window(round(c0 * k), round(r0 * k), round((c.stop - c0 + pad) * k), round((r.stop - r0 + pad) * k))
            a = f.read(1, window=win, boundless=True, fill_value=np.nan)
            wt = window_transform(win, f.transform)
            rr, cc = np.nonzero(m)
            seed = np.zeros(a.shape, bool)
            i, j = ((rr + r.start - r0 + 0.5) * k).astype(int), ((cc + c.start - c0 + 0.5) * k).astype(int)
            in_ = (i < a.shape[0]) & (j < a.shape[1])
            seed[i[in_], j[in_]] = True
            cells = polygon(np.where(np.isfinite(a), a, 1e6), seed, level, wt)
            if cells.is_empty or shapely.area(shapely.intersection(cells, known)) > MAPPED * cells.area:
                continue
            cells = shapely.difference(cells, known.buffer(0.5))
            roofs = house.geometries[house.query(cells, predicate="intersects")]
            if cells.area < SMALLEST_M2 or shapely.area(shapely.intersection(shapely.union_all(roofs), cells)) > 0.3 * cells.area:
                continue
            out.append((cells, level))
    # the same dock from two of its patches
    done = []
    for g, level in sorted(out, key=lambda q: -q[0].area):
        rest = g if not done else shapely.difference(g, shapely.union_all([q for q, _ in done]).buffer(1.0))
        if rest.area >= SMALLEST_M2:
            done.append((rest, level))
    return done
