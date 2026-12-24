"""Which way the open sea is: a small map in a world folder's index.json, so the page can put surf on beaches and none on rivers.

`sea`: { x0, y0: the first square's numbers (metres / 320), w, h, v: h rows of w digits, south row first }. A digit is how much of the
480 m round the square's middle is open sea, 0 none to 9 all of it. Left out where a region has no coast.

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
    new = f.with_name(".index.new")
    new.write_text(json.dumps(index, separators=(",", ":")))
    new.replace(f)
    print("squares by the sea:", sum(c > "1" for c in got["v"]) if got else 0)


if __name__ == "__main__":
    main(sys.argv[1:])
