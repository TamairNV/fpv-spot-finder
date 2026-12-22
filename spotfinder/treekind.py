"""Broadleaf or conifer, for the look of the trees in the 3D view: only from what OpenStreetMap says.

The winter LiDAR was tried first (evergreens should stop more of the pulse than bare branches). On 58 woods
OSM labels, the best measure ranked conifers over broadleaves only 77% of the time, and flipped in one
survey tile, so it isn't used. No label = broadleaf shape, the common case in lowland England."""

from __future__ import annotations

import ast
from functools import lru_cache

import geopandas as gpd
import numpy as np
import pyarrow.parquet as pq
import shapely

from .config import Region

BROAD, CONIFER = 0, 1
MIXED_SHARE = 0.35    # of a wood tagged "mixed"; which of its trees is a guess, so it only changes the look
NEAR_M = 4.0          # a mapped single tree and the crown measured for it


def _leaf(tags) -> str | None:
    if isinstance(tags, str):
        if "leaf_type" not in tags:
            return None
        tags = ast.literal_eval(tags)
    try:
        return dict(tags or ()).get("leaf_type")
    except (TypeError, ValueError):
        return None


@lru_cache(maxsize=2)
def _labels(cache_dir):
    areas, points = [], []
    for name in ("osm_areas", "overture_land", "osm_nodes"):
        path = cache_dir / f"{name}.parquet"
        if not path.exists() or "tags" not in pq.read_schema(path).names:
            continue
        d = gpd.read_parquet(path, columns=["tags", "geometry"])
        for g, t in zip(d.geometry.values, d["tags"].values):
            leaf = _leaf(t)
            if leaf in ("needleleaved", "mixed", "broadleaved") and g is not None:
                (points if g.geom_type == "Point" else areas).append((g, leaf))
    # smallest first: a small stand's label beats the big wood round it
    areas = sorted((a for a in areas if a[0].geom_type in ("Polygon", "MultiPolygon")), key=lambda a: a[0].area)
    return (shapely.STRtree([a[0] for a in areas]), [a[1] for a in areas],
            shapely.STRtree([p[0] for p in points]), [p[1] for p in points])


def kinds(region: Region, x, y, slender) -> list[int]:
    """One of BROAD / CONIFER per tree at BNG x, y. `slender` = crown length / width: in a mixed wood the
    narrowest crowns are the conifers."""
    x, y, slender = (np.asarray(v, dtype="float64") for v in (x, y, slender))
    out = np.zeros(len(x), dtype=int)
    if not len(x):
        return []
    at, leaf_a, pt, leaf_p = _labels(region.cache_dir)
    pts = shapely.points(x, y)
    wood = np.full(len(x), -1)
    i, a = at.query(pts, predicate="within")
    for q, w in sorted(zip(i.tolist(), a.tolist()), key=lambda v: -v[1]):
        wood[q] = w                       # ends on the smallest
    for w in np.unique(wood[wood >= 0]):
        mine = np.flatnonzero(wood == w)
        if leaf_a[w] == "needleleaved":
            out[mine] = CONIFER
        elif leaf_a[w] == "mixed":
            n = int(round(MIXED_SHARE * len(mine)))
            out[mine[np.argsort(-slender[mine], kind="stable")[:n]]] = CONIFER
    if len(leaf_p):
        i, p = pt.query_nearest(pts, max_distance=NEAR_M, all_matches=False)
        for q, k in zip(i, p):
            out[q] = CONIFER if leaf_p[k] == "needleleaved" else BROAD
    return out.tolist()
