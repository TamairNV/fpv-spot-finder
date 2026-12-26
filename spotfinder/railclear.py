"""No tree, bush or pole stands on a railway line: the laser finds a tree's top, and by a line that leans out over the track. Nor do parked
trains taken for buildings.

`python -m spotfinder.railclear <region> <dir> [--web <web data dir>, for the spots' files] [--write]`; without --write it only counts."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import numpy as np
import shapely

TRAIN_CM = 650
CLEAR_M, REACH_M, BUSH_M = 2.7, 9.0, 2.3          # from the middle of the track; a tree is moved no further than this
ANGLES = np.linspace(0, 2 * np.pi, 24, endpoint=False)


def places(x, y, tracks: shapely.STRtree, box) -> tuple[np.ndarray, np.ndarray, int]:
    """Where they stand instead (BNG), and how many were moved. box: they stay inside it."""
    x, y = np.array(x, float), np.array(y, float)
    if not len(x) or not len(tracks.geometries):
        return x, y, 0
    on = np.unique(tracks.query(shapely.points(x, y), predicate="dwithin", distance=CLEAR_M)[0])
    x0, y0, x1, y1 = box
    n = 0
    for i in on:
        for r in np.arange(0.5, REACH_M + 0.1, 0.5):
            u, v = x[i] + np.cos(ANGLES) * r, y[i] + np.sin(ANGLES) * r
            free = np.ones(len(u), bool)
            free[tracks.query(shapely.points(u, v), predicate="dwithin", distance=CLEAR_M + 0.02)[0]] = False          # files hold whole centimetres
            free &= (u > x0) & (u < x1) & (v > y0) & (v < y1)
            if free.any():
                k = np.flatnonzero(free)[0]
                x[i], y[i], n = u[k], v[k], n + 1
                break
    return x, y, n


def trains(scene: dict, frame, tracks) -> int:
    """Takes away the "buildings" no map has that stand on a track, low and hardly wider than one: trains and wagons"""
    keep = []
    for b in scene.get("b") or []:
        if not b.get("k") and b.get("f") and b["ridge"] - b["base"] < TRAIN_CM:
            v = np.asarray(b["v"], float).reshape(-1, 3) / 100
            t = shapely.polygons(np.column_stack(frame.to_bng(v[:, 0], v[:, 2]))[np.asarray(b["f"], int).reshape(-1, 3)])
            g = shapely.union_all(shapely.buffer(t[shapely.area(t) > 0.01], 0.02))
            on = tracks.geometries[tracks.query(g, predicate="intersects")]
            if len(on) and shapely.intersection(g, shapely.union_all(shapely.buffer(on, BUSH_M, cap_style="flat"))).area > 0.7 * g.area:
                continue
        keep.append(b)
    n = len(scene.get("b") or []) - len(keep)
    if n:
        scene["b"] = keep
    return n


def clear(scene: dict, frame, tracks) -> int:
    n, (x0, y0, x1, y1) = 0, frame.bounds
    t = np.asarray(scene.get("trees") or [], float).reshape(-1, 5)
    if len(t):
        x, y, n = places(*frame.to_bng(t[:, 0] / 100, t[:, 1] / 100), tracks, (x0 + 0.05, y0 + 0.05, x1 - 0.05, y1 - 0.05))
        if n:
            a, b = frame.to_local(x, y)
            t[:, 0], t[:, 1] = np.round(a * 100), np.round(b * 100)
        # in a yard full of tracks there's nowhere to go: rows of low "trees" there are wagons
        stay = np.ones(len(t), bool)
        if len(tracks.geometries):
            stay[tracks.query(shapely.points(x, y), predicate="dwithin", distance=CLEAR_M - 0.02)[0]] = False
        n += int((~stay).sum())
        if n:
            scene["trees"] = t[stay].astype(int).ravel().tolist()
            if len(scene.get("tk") or []) == len(t):          # which of them are firs, in the same order
                scene["tk"] = [k for k, s in zip(scene["tk"], stay) if s]
    b = np.asarray(scene.get("bush") or [], int).reshape(-1, 3)          # cells of 2 m, counted from the north-west corner; lumps on a track are trains and boxes
    if len(b) and len(tracks.geometries):
        half = scene["size"] / 200
        on = np.zeros(len(b), bool)
        on[tracks.query(shapely.points(*frame.to_bng(b[:, 0] * 2 + 1 - half, b[:, 1] * 2 + 1 - half)), predicate="dwithin", distance=BUSH_M)[0]] = True
        if on.any():
            scene["bush"] = b[~on].ravel().tolist()
            n += int(on.sum())
    n += trains(scene, frame, tracks)
    p = scene.get("poles") or []
    if p:
        x, y, m = places(*frame.to_bng(np.array([q["x"] for q in p]) / 100, np.array([q["z"] for q in p]) / 100), tracks, (x0 + 0.05, y0 + 0.05, x1 - 0.05, y1 - 0.05))
        if m:
            for q, a, b in zip(p, *frame.to_local(x, y)):
                q["x"], q["z"] = int(round(a * 100)), int(round(b * 100))
            n += m
    return n


def main(argv=None) -> None:
    from . import roads
    from .config import load_region
    from .rooftops import square_frame
    from .scene3d import discover_previews
    from .scene_frame import Frame

    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    net = roads.load(load_region(a.region))
    tracks = shapely.STRtree(np.array([g for g in net.geometry.values[((net["kind"] == roads.RAIL) & ~net["deck"].astype(bool)).to_numpy()]], dtype=object))
    if a.web:
        todo = {a.dir / f"{k}.json": Frame.from_preview(p.png, p.preview, p.cx, p.cy) for k, p in discover_previews(a.web).items() if (a.dir / f"{k}.json").exists()}
    else:
        todo = {f: square_frame(*map(int, f.stem.split("_"))) for f in sorted(a.dir.glob("[0-9]*_*.json"))}
    files = moved = 0
    for f, frame in todo.items():
        if not len(tracks.query(shapely.box(*frame.bounds).buffer(CLEAR_M))):
            continue
        scene = json.loads(f.read_text())
        n = clear(scene, frame, tracks)
        if not n:
            continue
        files, moved = files + 1, moved + n
        if a.write:
            tmp = f.with_name(f".{f.stem}.{os.getpid()}.rc")
            tmp.write_text(json.dumps(scene, separators=(",", ":"), allow_nan=False))
            os.replace(tmp, f)
    print("moved off the track:", moved, "in", files, "files")


if __name__ == "__main__":
    main()
