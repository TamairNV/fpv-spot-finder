"""What stands under a bridge or in the water isn't a house or a tree.

The laser's "building" points under a deck are piers and towers, those in the river jetties and the feet of piers; they came out
with windows. Thin "trees" there are the same piers, masts and cables. Kind `pier` makes a part plain masonry.
And the grid keeps one class per cell, so decks, crowns and piers left strips of dry land across the river: `water` is the map's whole.

On finished files, squares or spots, after rooftops and before borders:
`python -m spotfinder.waterside <region> <dir> [--web <web data dir>, for the spots' files] [--write]`; without --write it only counts."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import rasterio
import shapely
from rasterio.windows import Window

BESIDE_M = 3.0         # a pier is a little wider than its deck
SHARE = 0.6            # this much of a part is under the deck, or in the water
REACH_M = 4.0          # a mapped "building" is a pier when it ends this near the deck: shops under a viaduct stay shops
FOOT_M = 4.0           # and starts at least this far below it
THIN = 0.14            # crown radius for its height: on land beside a deck only a pole this slim that reaches up to it goes
THIN_WET = 0.28        # with its foot in the water
LUMP_M2 = 40.0         # nobody's mapped it, it's under a deck and smaller than this: not a workshop
KEYS = ("piers", "in water", "trees")


class Decks:
    """The drawn decks of a file, in its own metres: x east, z south, y above the sea."""
    def __init__(self, br):
        poly, y = [], []
        for r in br or []:
            if r["k"] != "deck" or not r["f"]:
                continue
            v = np.asarray(r["v"], dtype="float64").reshape(-1, 3) / 100
            t = v[np.asarray(r["f"], dtype=int).reshape(-1, 3)]
            p = shapely.polygons(np.concatenate([t[:, :, [0, 2]], t[:, :1, [0, 2]]], axis=1))
            ok = shapely.area(p) > 0.05
            poly += list(p[ok])
            y += list(t[ok, :, 1].max(axis=1))
        self.tree, self.y = shapely.STRtree(poly), np.array(y)
        self.over = shapely.union_all(shapely.buffer(np.array(poly, dtype=object), 0.05, quad_segs=1)) if poly else shapely.Polygon()
        shapely.prepare(self.over)
        self.near = shapely.union_all(shapely.buffer(np.array(poly, dtype=object), BESIDE_M, quad_segs=2)) if poly else shapely.Polygon()
        shapely.prepare(self.near)

    def level(self, g) -> float:
        """The highest deck within reach of g."""
        i = self.tree.query(g, predicate="dwithin", distance=BESIDE_M + 0.5)
        return float(self.y[i].max()) if len(i) else np.nan


def outline(p: dict):
    """The part from above, roofs and all, however many pieces it has."""
    v = np.asarray(p["v"], dtype="float64").reshape(-1, 3)[:, [0, 2]] / 100
    return shapely.convex_hull(shapely.multipoints(v))


def clear(scene: dict, wet, ground, known=None) -> dict:
    """wet(x, z) -> which points lie in water by the map; ground(x, z) -> height in the scene's own metres;
    known(polygons in the scene's metres) -> which touch a building the maps know: one without a kind has k == "" as well."""
    got, decks = dict.fromkeys(KEYS, 0), Decks(scene.get("br"))
    b = scene.get("b") or []
    plain = [i for i, p in enumerate(b) if p["k"] == "" and p["v"]]
    named = {i for i, q in zip(plain, known(np.array([outline(b[i]) for i in plain], dtype=object))) if q} if known is not None and plain else set()
    for i, p in enumerate(b):
        if not p["v"] or p["k"] in ("stadium", "pier"):
            continue
        v = np.asarray(p["v"], dtype="float64").reshape(-1, 3) / 100
        mapped = p["k"] != "" or i in named
        if wet(v[:, 0], v[:, 2]).mean() > SHARE and not mapped:
            key = "in water"
        else:
            g = outline(p)
            if g.area < 0.5 or not decks.near.intersects(g) or g.intersection(decks.near).area < SHARE * g.area:
                continue
            level, top, foot = decks.level(g), max(p["eave"], p["ridge"]) / 100, p["base"] / 100
            if abs(top - level) > REACH_M and not decks.over.intersects(g):      # beside the deck only towers that end where it does
                continue
            if not foot < level - FOOT_M or top > level + REACH_M or (top < level - REACH_M and (mapped or g.area > LUMP_M2)):
                continue
            key = "piers"
        p["k"], p["m"] = "pier", "stone"
        p.pop("o", None)
        got[key] += 1
    t = np.asarray(scene.get("trees") or [], dtype="float64").reshape(-1, 5) / 100
    if len(t):
        slim, x, z = t[:, 3] / t[:, 2], t[:, 0], t[:, 1]
        level = np.full(len(t), np.inf)
        for i in np.flatnonzero((slim < THIN) & shapely.contains_xy(decks.near, x, z)):
            level[i] = decks.level(shapely.Point(x[i], z[i]))
        deep = np.all([wet(x + a, z + b) for a, b in ((0, 0), (3, 0), (-3, 0), (0, 3), (0, -3))], axis=0)
        out = deep | ((slim < THIN_WET) & wet(x, z)) | (ground(x, z) + t[:, 2] > level - 2 * REACH_M)
        got["trees"] = int(out.sum())
        if out.any():
            scene["trees"] = [q for q, o in zip(scene["trees"], np.repeat(out, 5)) if not o]
            if scene.get("tk"):
                scene["tk"] = [k for k, o in zip(scene["tk"], out) if not o]
    return got


def water_grid(ds, frame) -> np.ndarray:
    """Which cells of the frame are water, whatever stands in it or over it. ds: water_1m.tif, open."""
    m, step = int(round(frame.size_m)), max(1, int(round(frame.res)))
    r, c = ds.index(frame.bounds[0] + 0.5, frame.bounds[3] - 0.5)
    a = ds.read(1, window=Window(c, r, m, m), boundless=True, fill_value=0) > 0
    return a.reshape(m // step, step, m // step, step).mean(axis=(1, 3)) > 0.5


def ground_in(frame, g: list | None):
    """From a square's `g` (65 x 65 heights in cm), or a spot's own preview."""
    a = np.asarray(g, dtype="float64").reshape(65, 65) / 100 if g else frame.ground          # a spot's heights start at its lowest ground
    n = len(a) - 1 if g else len(a)

    def ground(x, z):
        i, j = (np.clip(np.floor((np.asarray(v) + frame.half) / frame.size_m * n).astype(int), 0, len(a) - 1) for v in (z, x))
        return a[i, j]
    return ground


def wet_in(frame, grid: np.ndarray):
    n = len(grid)

    def wet(x, z):
        i, j = np.floor((np.asarray(z) + frame.half) / frame.size_m * n).astype(int), np.floor((np.asarray(x) + frame.half) / frame.size_m * n).astype(int)
        ok = (i >= 0) & (j >= 0) & (i < n) & (j < n)
        return ok & grid[np.clip(i, 0, n - 1), np.clip(j, 0, n - 1)]
    return wet


def main(argv=None) -> None:
    from .cliffs import Known, squares
    from .config import load_region
    from .sources import overture
    from .scene_frame import Frame
    from .world import runs
    from .rooftops import square_frame
    from .scene3d import discover_previews
    ap = argparse.ArgumentParser()
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    if a.web:
        frames = {k: Frame.from_preview(s.png, s.preview, s.cx, s.cy) for k, s in discover_previews(a.web).items()}
    else:
        frames = {k: square_frame(*t) for k, t in squares(a.dir)}
    total, files = {**dict.fromkeys(KEYS, 0), "water cells": 0}, 0
    region = load_region(a.region)
    ds, known = rasterio.open(region.cache_dir / "water_1m.tif"), Known(overture.load_layer(region, "buildings").geometry.values)
    for k, frame in sorted(frames.items()):
        f = a.dir / f"{k}.json"
        if not f.exists():
            continue
        s = json.loads(f.read_text())
        grid = water_grid(ds, frame)
        if not grid.any() and not s.get("br") and not s.get("water"):
            continue
        got, had = clear(s, wet_in(frame, grid), ground_in(frame, None if a.web else s["g"]),
                         lambda g: known(shapely.transform(g, lambda q: np.column_stack(frame.to_bng(q[:, 0], q[:, 1]))))), s.get("water") or []
        got["water cells"] = int(grid.sum() - (sum(had[2::3]) if had or not a.web else (frame.cls == 1).sum()))
        now = [] if a.web and np.array_equal(grid, frame.cls == 1) else runs(grid)          # a spot's preview may have it all
        if now != had:
            s["water"] = now
            if not now:
                del s["water"]
        elif not any(got.values()):
            continue
        files += 1
        for key in total:
            total[key] += got[key]
        if a.write:
            tmp = f.with_name(f".{f.name}.tmp")
            tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
            tmp.replace(f)
    print(files, "files changed", total)


if __name__ == "__main__":
    main()
