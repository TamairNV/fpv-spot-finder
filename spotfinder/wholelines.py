"""Fit power lines once in survey coordinates, then cut them into scenes."""

import argparse
import json
import os
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import shapely

from . import hazards3d as hz
from .cliffs import squares
from .config import load_region
from .laz_points import iter_spot_points
from .rooftops import square_frame
from .scene_frame import Frame
from .world import ground_grid

# Divide 5 km laser tiles exactly so each return belongs to one block.
BLOCK = 250


def blocks(box):
    i, j, u, v = np.floor(np.array(box.bounds) / BLOCK).astype(int)
    for x in range(i, u + 1):
        for y in range(j, v + 1):
            yield x, y


def survey(region, network, folder, workers):
    shapes = [shapely.LineString([a, b]).buffer(13) for *_, a, b, _length in network.spans]
    shapes.extend(shapely.Point(s["xy"]).buffer(5) for s in network.supports.values())
    tree = shapely.STRtree(shapes)
    tiles = {}
    empty = np.zeros((1, 1))
    for key in sorted({key for shape in shapes for key in blocks(shape)}):
        i, j = key
        frame = Frame((i + .5) * BLOCK, (j + .5) * BLOCK, BLOCK, 2, 0, empty, empty, empty)
        if len(tree.query(shapely.box(*frame.bounds), predicate="intersects")):
            tiles.setdefault((i // 20, j // 20), {})[key] = frame

    def read(frames):
        for (i, j), p in iter_spot_points(region, frames, pad_m=0, chunk_size=500_000):
            if p.src != "laz":
                continue
            box = shapely.box(*frames[i, j].bounds)
            near = shapely.union_all(tree.geometries[tree.query(box)])
            shapely.prepare(near)
            keep = ((p.x < (i + 1) * BLOCK) & (p.y > j * BLOCK)
                    & shapely.intersects_xy(near, p.x, p.y))
            np.savez(folder / f"{i}_{j}.npz", x=p.x[keep], y=p.y[keep], z=p.z[keep], cls=p.cls[keep])

    print("Reading", len(tiles), "laser tiles", flush=True)
    with ThreadPoolExecutor(workers) as pool:
        for n, _ in enumerate(pool.map(read, tiles.values()), 1):
            print("Read", n, flush=True)

    @lru_cache(32)
    def load(i, j):
        path = folder / f"{i}_{j}.npz"
        if path.exists():
            with np.load(path) as z:
                return dict(z)

    def points_at(a, b):
        parts = [p for key in blocks(shapely.box(*np.minimum(a, b), *np.maximum(a, b)).buffer(13))
                 if (p := load(*key))]
        if parts:
            return hz._index_points({k: np.concatenate([p[k] for p in parts]) for k in parts[0]})

    return points_at


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--spots", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--workers", type=int, default=1)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    if bool(a.spots) != bool(a.web):
        ap.error("supply --spots and --web together")
    region = load_region(a.region)
    gn = json.loads((a.dir / "index.json").read_text())["gn"]
    todo = {a.dir / f"{k}.json": square_frame(*t) for k, t in squares(a.dir)}
    if a.spots:
        from .scene3d import discover_previews

        for k, p in discover_previews(a.web).items():
            path = a.spots / f"{k}.json"
            if path.exists():
                todo[path] = Frame.from_preview(p.png, p.preview, p.cx, p.cy)

    rc = hz._load_region_cache(region, power_only=True)
    network = hz._power_network(rc, [f.bounds for f in todo.values()])
    if not network.supports:
        ap.error("no power data found")
    print(len(network.supports), "supports,", len(network.spans), "spans", flush=True)
    if "dtm" not in rc.rasters and "dtm5" not in rc.rasters:
        ap.error("missing regional terrain")
    with TemporaryDirectory() as d:
        fitted = hz._fit_power(rc, network, survey(region, network, Path(d), a.workers))

    rc.close()
    changed = 0
    for path, frame in todo.items():
        scene = json.loads(path.read_text())
        ground = ground_grid(scene["g"], gn, frame.size_m) if path.parent == a.dir else None
        power = hz._cut_power(fitted, frame, ground)
        if power == scene.get("power"):
            continue
        changed += 1
        if power:
            scene["power"] = power
        else:
            scene.pop("power", None)
        if a.write:
            tmp = path.with_name(f".{path.stem}.{os.getpid()}.wl")
            tmp.write_text(json.dumps(scene, separators=(",", ":"), allow_nan=False))
            tmp.replace(path)
    print(changed, "files changed" if a.write else "files would change")


if __name__ == "__main__":
    main()
