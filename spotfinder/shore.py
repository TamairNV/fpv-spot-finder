"""Which way the open sea is: a small map in a world folder's index.json, so the page can put surf on beaches and none on rivers.

`sea`: { x0, y0: the first square's numbers (metres / 320), w, h, v: h rows of w digits, south row first }. A digit is how much of the
480 m round the square's middle is open sea, 0 none to 9 all of it. Left out where a region has no coast.

Squares by the sea also get `sb`: [row, column, ...] of the shore cells within 24 m outside them, so the page's distance from the
shore, and with it the surf, carries on across a border.

python -m spotfinder.shore <region> <world dir>      (writes index.json there; run it after borders, before installing)"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
import shapely
from scipy.ndimage import binary_opening

SQUARE, STEP, ROUND_M, NARROW_M = 320, 40, 480, 520


def exposure(sea, x0: int, y0: int, w: int, h: int) -> np.ndarray:
    """h x w shares, 0..1, of open sea round the middle of each square"""
    pad, per = ROUND_M // STEP, SQUARE // STEP
    x = (np.arange(-pad, w * per + pad) + 0.5) * STEP + x0 * SQUARE
    y = (np.arange(-pad, h * per + pad) + 0.5) * STEP + y0 * SQUARE
    shapely.prepare(sea)
    wet = shapely.contains_xy(sea, *(a.ravel() for a in np.meshgrid(x, y))).reshape(len(y), len(x))
    # an estuary or a harbour is mapped as sea too, but no waves come in there
    k = NARROW_M // 2 // STEP
    q = np.arange(-k, k + 1)
    edge = np.pad(wet, k, mode="edge")
    wet = binary_opening(edge, q[:, None] ** 2 + q**2 <= k * k + k)[k:-k, k:-k].astype(float)
    # a disc a row at a time
    run = np.concatenate([np.zeros((len(y), 1)), np.cumsum(wet, axis=1)], axis=1)
    out, cells = np.zeros((h, w)), 0
    cx, cy = pad + per // 2 + np.arange(w) * per, pad + per // 2 + np.arange(h) * per
    for d in range(-pad, pad):
        half = int(np.sqrt(max(0, pad**2 - (d + 0.5) ** 2)))
        cells += 2 * half
        out += (run[:, cx + half] - run[:, cx - half])[cy + d]
    return out / cells


def sea_map(sea, tiles) -> dict | None:
    t = np.array([[int(v) for v in k.split("_")] for k in tiles])
    (x0, y0), (x1, y1) = t.min(0) - 1, t.max(0) + 1
    w, h = int(x1 - x0 + 1), int(y1 - y0 + 1)
    v = np.minimum(9, np.round(exposure(sea, x0, y0, w, h) * 9)).astype(int)
    return {"x0": int(x0), "y0": int(y0), "w": w, "h": h, "v": "".join(map(str, v.ravel()))} if v.any() else None


def wet_cells(tile: dict, n: int) -> np.ndarray:
    wet = np.zeros((n, n), bool)
    r = np.reshape(tile.get("water") or [], (-1, 3)).astype(int)
    for row, first, count in r:
        wet[row, first : first + count] = True
    return wet


def beyond(wet: np.ndarray, reach: int, n: int) -> list[int]:
    """wet: 3n x 3n, the square in the middle. The dry cells outside it, within reach, that touch water"""
    w = np.pad(wet, 1, constant_values=False)
    touch = w[:-2, 1:-1] | w[2:, 1:-1] | w[1:-1, :-2] | w[1:-1, 2:]
    shore = ~wet & touch
    shore[n : 2 * n, n : 2 * n] = False
    r, c = np.nonzero(shore[n - reach : 2 * n + reach, n - reach : 2 * n + reach])
    return np.column_stack([r - reach, c - reach]).ravel().tolist()


def put(f: Path, o: dict):
    new = f.with_name(f".{f.name}.new")          # never in place: folders share their files
    new.write_text(json.dumps(o, separators=(",", ":")))
    new.replace(f)


def borders(folder: Path, sea: dict, n: int = 160, reach: int = 12) -> int:
    import functools

    @functools.lru_cache(400)
    def at(x, y):
        f = folder / f"{x}_{y}.json"
        return wet_cells(json.loads(f.read_text()), n) if f.exists() else None

    done = 0
    for q, digit in enumerate(sea["v"]):
        if digit < "1":
            continue
        x, y = sea["x0"] + q % sea["w"], sea["y0"] + q // sea["w"]
        here = at(x, y)
        if here is None or not here.any():
            continue
        # a neighbour that isn't there is more of the same, not a shore
        rows = [[at(x + i, y + j) for i in (-1, 0, 1)] for j in (1, 0, -1)]
        wet = np.block([[np.ones((n, n), bool) if t is None else t for t in r] for r in rows])
        sb, f = beyond(wet, reach, n), folder / f"{x}_{y}.json"
        tile = json.loads(f.read_text())
        if tile.get("sb", []) == sb:
            continue
        tile.pop("sb", None)
        if sb:
            tile["sb"] = sb
        put(f, tile)
        done += 1
    return done


def main(argv=None):
    from .config import load_region
    from .sources import overture

    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    a = ap.parse_args(argv)
    w = overture.load_layer(load_region(a.region), "water")
    sea = shapely.union_all(w.geometry[w["subtype"].isin(["ocean"]) & w.geometry.geom_type.isin(["Polygon", "MultiPolygon"])].values)
    f = a.dir / "index.json"
    index = json.loads(f.read_text())
    got = sea_map(sea, index["tiles"])
    index.pop("sea", None)
    if got:
        index["sea"] = got
    put(f, index)
    if got:
        print("borders:", borders(a.dir, got))
    print("squares by the sea:", sum(c > "1" for c in got["v"]) if got else 0)


if __name__ == "__main__":
    main(sys.argv[1:])
