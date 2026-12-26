"""Heaps of gravel, scrap and spoil: the laser sees them, no map does, and they had house walls and tiled roofs.

    python -m spotfinder.heaps <region> <dir> --world <finished squares> [--web <region's web data>] [--write]

What gives a heap away: no map outline, no building beside it, no straight sides, edges far lower than its top, and it lies in a quarry or
on industrial or waste ground. On satellite pictures of 48 groups the land was what told heaps from houses the maps lack. Building sites
don't count: by now they are mostly new houses. Heaps keep their measured shape and become kind "rock" (docs/world-contract.md "Heaps").
They are found once for the whole region, in the squares, so that a spot and the squares round it agree. Safe to run again.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import scipy.sparse as sp
import shapely
from scipy.sparse.csgraph import connected_components

LAND = ("quarry", "landfill", "industrial", "brownfield", "port", "dock")
NOT_ON = "construction"
TOUCH_M = 1.2          # pieces this close are one heap; a building this close makes it an extension
AREA_M2, TOP_M, PIECES = 40.0, 2.5, 3
STRAIGHT = 0.45        # 1 = every side at right angles, 0 = sides every way
EDGE = 0.55            # the usual height of its edge over its highest point. In a quarry one of the two will do: there is little else
COVER = 0.6


def outline(b: dict, frame):
    """(BNG polygon, heights of its corners above the foot) of one piece."""
    if not b.get("w") or len(b["w"][0]) < 9:
        return None
    w = np.asarray(b["w"][0], float).reshape(-1, 3) / 100          # x, z, height
    p = shapely.Polygon(np.column_stack(frame.to_bng(w[:, 0], w[:, 1])))
    return p if p.is_valid and p.area > 0 else None, w[:, 2] - b["base"] / 100


def loose(b: dict) -> bool:
    return b.get("k") in (None, "", "rock")


def find(pieces, known, land, building) -> np.ndarray:
    """pieces: [(outline, corner heights, top, complex?, may be a heap?)]. known(outlines) -> on a mapped building. land, building: STRtrees
    of quarries and the like, and of building sites, land with .quarry (bool per area). -> which pieces are heaps."""
    g = np.array([p[0] for p in pieces], dtype=object)
    free = np.array([p[4] for p in pieces], bool)
    free[free] = ~known(g[free])
    at = np.flatnonzero(free)
    out = np.zeros(len(g), bool)
    if not len(at):
        return out
    i, j = shapely.STRtree(g).query(g[at], predicate="dwithin", distance=TOUCH_M)
    i, both = at[i], free[j]
    n, group = connected_components(sp.coo_matrix((np.ones(both.sum()), (i[both], j[both])), shape=(len(g), len(g))), directed=False)
    area = shapely.area(g)
    size = np.bincount(group, np.where(free, area, 0), n)
    odd = np.bincount(group, np.where(free, area * np.array([p[3] for p in pieces]), 0), n)
    beside = np.bincount(group[i], ~both, n) > 0
    may = (size >= AREA_M2) & ~beside & (np.bincount(group, free, n) >= PIECES) & (odd > size / 2)
    order = np.argsort(group, kind="stable")
    first = np.searchsorted(group[order], np.arange(n + 1))
    for q in np.flatnonzero(may):
        member = order[first[q]:first[q + 1]]
        whole = shapely.union_all(shapely.buffer(g[member], 0.3))
        where = land.tree.query(whole.centroid, predicate="intersects")
        if not len(where) or len(building.query(whole.centroid, predicate="intersects")):
            continue
        inner, h, length, way = shapely.buffer(whole, -0.6), [], [], []
        for k in member:
            c, y = np.asarray(g[k].exterior.coords), pieces[k][1]
            if len(c) != len(y) + 1:
                continue
            mid, d = (c[1:] + c[:-1]) / 2, c[1:] - c[:-1]
            rim = ~shapely.contains_xy(inner, mid[:, 0], mid[:, 1])          # not where two pieces meet
            h += list(((y + np.roll(y, -1)) / 2)[rim])
            length += list(np.hypot(*d.T)[rim])
            way += list(np.arctan2(*d.T)[rim])
        if not length or sum(length) <= 0:
            continue
        h, length, way = map(np.array, (h, length, way))
        up = np.argsort(h)
        edge = h[up][np.searchsorted(np.cumsum(length[up]), length.sum() / 2)]
        top = max(pieces[k][2] for k in member)
        signs = int(edge / top < EDGE) + int(abs((length * np.exp(4j * way)).sum()) / length.sum() < STRAIGHT)
        if top >= TOP_M and signs >= (1 if land.quarry[where].any() else 2):
            out[member] = True
    return out


class Land:
    def __init__(self, polygons, quarry):
        self.tree, self.quarry = shapely.STRtree(polygons), np.asarray(quarry, bool)


def mark(scene: dict, frame, heaps: shapely.STRtree) -> int:
    n = 0
    for b in scene.get("b") or []:
        if not loose(b) or b.get("k") == "rock" or not (got := outline(b, frame)) or got[0] is None:
            continue
        on = heaps.geometries[heaps.query(got[0], predicate="intersects")]
        if len(on) and shapely.intersection(got[0], shapely.union_all(on)).area >= COVER * got[0].area:
            b.update(k="rock", m="stone")
            b.pop("o", None)          # no chimneys on it
            n += 1
    return n


def main(argv=None) -> None:
    from .cliffs import Known, squares
    from .config import load_region
    from .rooftops import square_frame
    from .scene3d import discover_previews
    from .scene_frame import Frame
    from .sources import overture

    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--world", type=Path, required=True)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    region = load_region(a.region)
    use = overture.load_layer(region, "land_use")
    use = use[use.geometry.geom_type.isin(["Polygon", "MultiPolygon"])]
    ground = use[use["class"].isin(LAND)]
    pieces = []
    for k, t in squares(a.world):
        frame = square_frame(*t)
        for b in json.loads((a.world / f"{k}.json").read_text()).get("b") or []:
            if (got := outline(b, frame)) and got[0] is not None:
                pieces.append((*got, (b["ridge"] - b["base"]) / 100, b.get("t") == "complex", loose(b)))
    is_heap = find(pieces, Known(overture.load_layer(region, "buildings").geometry.values), Land(ground.geometry.values, ground["class"] == "quarry"),
                   shapely.STRtree(use.geometry[use["class"] == NOT_ON].values))
    found = np.array([p[0] for p, q in zip(pieces, is_heap) if q], dtype=object)
    heaps = shapely.STRtree(shapely.buffer(found, 0.2) if len(found) else found)
    if a.web:
        frames = {k: Frame.from_preview(p.png, p.preview, p.cx, p.cy) for k, p in discover_previews(a.web).items()}
    else:
        frames = {k: square_frame(*t) for k, t in squares(a.dir)}
    files = total = 0
    for k, frame in sorted(frames.items()):
        f = a.dir / f"{k}.json"
        if not f.exists() or not len(found) or not len(heaps.query(shapely.box(*frame.bounds))):
            continue
        s = json.loads(f.read_text())
        if n := mark(s, frame, heaps):
            files, total = files + 1, total + n
            if a.write:
                tmp = f.with_name(f".{f.name}.tmp")
                tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
                tmp.replace(f)
    print(a.region, "pieces of heaps in the squares", len(found), "marked", total, "in files", files)


if __name__ == "__main__":
    main()
