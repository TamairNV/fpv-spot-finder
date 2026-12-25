"""What the streets of a square are called, for the simulator's caption (docs/world-contract.md "Street names").

`python -m spotfinder.streetnames <region> <dir of squares> --web <the region's web data>`, safe to run again.
"""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path

import numpy as np
import shapely
from pyproj import Transformer

from .config import load_region
from .roads import ROADS, on_ground
from .sources import overture

REACH_M = 30.0         # a street this far outside a square is still its: you may be flying along the border
COARSE_M = 3.0         # nobody sees these lines
PLACE_M = {1: 6000.0, 2: 2500.0, 3: 1200.0}     # a town, a suburb or village, a hamlet: known this far round


def load(region) -> tuple[list[str], np.ndarray]:
    """Every named street on the ground: (names, lines)."""
    seg = overture.load_layer(region, "segments")
    seg = seg[(seg["subtype"] == "road") & seg["class"].isin(list(ROADS)) & seg["name"].notna()]
    lines, names = np.array(on_ground(seg, overture.load_off_ground(region)), dtype=object), [str(n).strip()[:48] for n in seg["name"]]
    keep = [i for i, g in enumerate(lines) if names[i] and not g.is_empty]
    return [names[i] for i in keep], lines[keep]


def places(web: Path) -> list[tuple[str, float, float, int]]:
    """The names on the map, in metres: [(name, x, y, rank)]."""
    f = web / "places.json"
    if not f.exists():
        return []
    to = Transformer.from_crs(4326, 27700, always_xy=True)
    return [(str(n), *to.transform(lon, lat), int(rank)) for n, lon, lat, rank in json.loads(f.read_text())]


def district(at: list, x: float, y: float) -> str | None:
    """The place you'd say you were in: the nearest, but a hamlet has to be nearer than a suburb, and a suburb than a town."""
    best, d = None, 1.0
    for name, px, py, rank in at:
        q = math.hypot(px - x, py - y) / PLACE_M.get(rank, 1200.0)
        if q < d:
            best, d = name, q
    return best


def square(names: list[str], lines: np.ndarray, tree: shapely.STRtree, x0: float, y0: float, size: float) -> list:
    """[[name, [x, z, x, z, ...], ...], ...]: whole metres from the square's middle, z south."""
    box = shapely.box(x0 - REACH_M, y0 - REACH_M, x0 + size + REACH_M, y0 + size + REACH_M)
    cx, cy, out = x0 + size / 2, y0 + size / 2, {}
    for k in np.sort(tree.query(box, predicate="intersects")):
        for part in shapely.get_parts(shapely.simplify(shapely.intersection(lines[k], box), COARSE_M)):
            if part.geom_type == "LineString" and part.length > 2:
                p = np.round((shapely.get_coordinates(part) - [cx, cy]) * [1, -1]).astype(int)
                out.setdefault(names[k], []).append(p.ravel().tolist())
    return [[n, *out[n]] for n in sorted(out)]


def main(argv=None):
    a = argparse.ArgumentParser()
    a.add_argument("region")
    a.add_argument("dir", type=Path)
    a.add_argument("--web", type=Path, required=True)
    a = a.parse_args(argv)
    names, lines = load(load_region(a.region))
    tree, at = shapely.STRtree(lines), places(a.web)
    print(len(names), "named stretches,", len(at), "places", flush=True)
    n = more = 0
    for f in sorted(a.dir.glob("[0-9]*_*.json")):
        s = json.loads(f.read_text())
        size = s["size"] / 100
        x0, y0 = (int(q) * size for q in f.stem.split("_"))
        st, where = square(names, lines, tree, x0, y0, size), district(at, x0 + size / 2, y0 + size / 2)
        nm = {**({"in": where} if where else {}), **({"st": st} if st else {})}
        if s.get("nm", {}) == nm:
            continue
        s.pop("nm", None)
        if nm:
            s["nm"] = nm
        tmp = f.with_name(f".{f.name}.tmp")
        tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
        os.replace(tmp, f)
        n, more = n + 1, more + len(json.dumps(nm, separators=(",", ":")))
    print(n, "squares changed,", round(more / 1e6, 1), "MB more")


if __name__ == "__main__":
    main()
