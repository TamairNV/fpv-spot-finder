"""Things the survey calls vegetation that are no trees: the edges of tall buildings, cranes and masts.

Works on a finished scene (a spot or a square of the open world), so files already built can be put right
without the point cloud: `python -m spotfinder.nottrees <dir of scene files> [--write <dir>]`."""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path

import numpy as np
import shapely
import shapely.affinity

WALL_M = 10.0        # buildings lower than this keep what stands at them: hedges and small conifers do
TOWER_M = 18.0
TOUCH_M = 1.5
BESIDE_M = 6.0       # cranes, gantries and the tops of big sheds stand a little off the mapped wall...
BESIDE_THIN = 0.13   # ...and are poles: a street tree of 24 m has a crown over 4 m in radius
BESIDE_TALL = 24.0
SLIM_M = 14.0        # and the edge of a facade: this tall and this thin they're ten times as common at walls as anywhere else
SLIM = 0.10
SLIM_NEAR_M = 4.0
LONE_M = 32.0        # a real tree this tall in England stands among others nearly as tall
LONE_THIN = 0.15     # crown radius over height: a parkland giant is broader
LONE_NEAR_M = 50.0
LONE_CELLS = 9       # 10 m cells with a tree over half as tall, within 50 m, that make it a wood
MERGE_M = 15.0       # hits this close together are one mast


def outlines(b: list[dict]) -> tuple[list, np.ndarray]:
    """What each tall part covers, seen from above (courtyards stay open), and how tall it is."""
    shapes, tall = [], []
    for part in b:
        v = np.asarray(part.get("v") or [], dtype="float64")
        if part.get("m") == "ruin" or len(v) < 9:      # trees do grow in ruins
            continue
        v = v.reshape(-1, 3) / 100
        up = v[:, 1].max() - part["base"] / 100
        if up > WALL_M:
            tri = v[np.asarray(part["f"], dtype=int).reshape(-1, 3)][:, :, [0, 2]]
            shapes.append(shapely.union_all(shapely.make_valid(shapely.polygons(tri))))
            tall.append(up)
    return shapes, np.asarray(tall, dtype="float64")


def at_walls(trees: np.ndarray, shapes: list, tall: np.ndarray) -> np.ndarray:
    """Thin "trees" that touch a tall building and end about where it does, and tall poles right beside one. trees: x, z, height, radius, underside, metres."""
    bad = np.zeros(len(trees), bool)
    if not len(shapes) or not len(trees):
        return bad
    i, j = shapely.STRtree(shapes).query(shapely.points(trees[:, 0], trees[:, 1]), predicate="dwithin", distance=BESIDE_M)
    touch = shapely.dwithin(shapely.points(trees[i, 0], trees[i, 1]), np.asarray(shapes, dtype=object)[j], TOUCH_M)
    h, thin, top = trees[i, 2], trees[i, 3] / np.maximum(trees[i, 2], 0.1), np.asarray(tall)[j]
    tower = top > TOWER_M
    hit = (h > 0.5 * top) & (h < np.where(tower, 1.3, 1.1) * top) & (thin < np.where(tower, 0.2, 0.12))
    beside = tower & (h > np.maximum(BESIDE_TALL, 0.8 * top)) & (h < 1.7 * top) & (thin < BESIDE_THIN)
    slim = (h > SLIM_M) & (thin < SLIM) & shapely.dwithin(shapely.points(trees[i, 0], trees[i, 1]), np.asarray(shapes, dtype=object)[j], SLIM_NEAR_M)
    bad[i[(hit & touch) | beside | slim]] = True
    return bad


def alone(trees: np.ndarray, others: np.ndarray, known) -> np.ndarray:
    """Very tall, thin "trees" with no wood around them: cranes, wind turbines, masts, ships.
    others: the trees of the squares around; known: the ground we know, a tree near its edge is left alone."""
    bad = np.zeros(len(trees), bool)
    every = np.vstack([trees, others])
    for q in np.flatnonzero((trees[:, 2] > LONE_M) & (trees[:, 3] < LONE_THIN * trees[:, 2])):
        x, z, h = trees[q, :3]
        if not known.contains(shapely.Point(x, z).buffer(LONE_NEAR_M)):
            continue
        near = every[(np.hypot(every[:, 0] - x, every[:, 1] - z) < LONE_NEAR_M) & (every[:, 2] > 0.5 * h)]
        bad[q] = len(np.unique(np.floor(near[:, :2] / 10), axis=0)) < LONE_CELLS
    return bad


def metres(scene: dict) -> np.ndarray:
    return np.asarray(scene.get("trees") or [], dtype="float64").reshape(-1, 5) / 100


def clear(scene: dict, around=()) -> dict:
    """Takes them out of the scene (in place); the lone ones become masts. Returns how many of each.
    around: (dx, dz, shapes, tall, trees) of the squares next to it, metres, where they are known."""
    got = {"walls": 0, "masts": 0, "lone": 0}
    if not scene.get("trees"):
        return got
    whole, t = np.asarray(scene["trees"], dtype="int64").reshape(-1, 5), metres(scene)
    half = scene.get("size", 32000) / 200
    shapes, tall = outlines(scene.get("b") or [])
    others, known = [np.empty((0, 5))], [shapely.box(-half, -half, half, half)]
    for dx, dz, s, up, tr in around:
        shapes = shapes + [shapely.affinity.translate(q, dx, dz) for q in s]
        tall = np.r_[tall, up]
        others.append(tr + [dx, dz, 0, 0, 0])
        known.append(shapely.box(dx - half, dz - half, dx + half, dz + half))
    wall = at_walls(t, shapes, tall)
    lone = alone(t, np.vstack(others), shapely.union_all(known).buffer(0.01)) & ~wall
    out = wall | lone
    if not out.any():
        return got
    poles = [dict(p) for p in scene.get("poles") or []]
    stand = [p for p in poles if p["k"] != "lamp"]
    towers = (scene.get("power") or {}).get("towers", [])
    masts = 0
    for x, z, h, _, _ in sorted(whole[lone].tolist(), key=lambda r: -r[2]):
        def close(p):
            return math.hypot(p["x"] - x, p["z"] - z) < MERGE_M * 100
        there = [p for p in stand if close(p)]
        for p in there:                             # its height may have been a guess, or from a lower hit
            p["h"] = max(p["h"], h)
        if not there and not any(close(p) for p in towers):
            stand.append({"k": "mast", "x": x, "z": z, "h": h})
            poles.append(stand[-1])
            masts += 1
    scene["trees"] = whole[~out].ravel().tolist()
    if scene.get("tk"):
        scene["tk"] = [k for k, gone in zip(scene["tk"], out) if not gone]
    if poles:
        scene["poles"] = poles
    return {"walls": int(wall.sum()), "masts": masts, "lone": int(lone.sum())}


def main(argv=None):
    a = argparse.ArgumentParser()
    a.add_argument("src", type=Path)
    a.add_argument("--write", type=Path, help="changed files go here; without it this only counts")
    a = a.parse_args(argv)
    if a.write:
        a.write.mkdir(parents=True, exist_ok=True)
    files = sorted(a.src.glob("[0-9]*[-_]*.json"))
    square = {}                                      # squares of the open world lie next to each other; spots don't
    for f in files:
        if "_" in f.stem:
            scene = json.loads(f.read_text())
            square[tuple(map(int, f.stem.split("_")))] = (*outlines(scene.get("b") or []), metres(scene))
    total, changed = {"walls": 0, "masts": 0, "lone": 0}, 0
    for f in files:
        scene, around = json.loads(f.read_text()), []
        if "_" in f.stem:
            x, y = map(int, f.stem.split("_"))
            size = scene["size"] / 100
            around = [(i * size, -j * size, *square[x + i, y + j]) for i in (-1, 0, 1) for j in (-1, 0, 1)
                      if (i or j) and (x + i, y + j) in square]
        got = clear(scene, around)
        for k in got:
            total[k] += got[k]
        if got["walls"] or got["lone"]:
            changed += 1
            if a.write:
                tmp = a.write / f".{f.name}.tmp"
                tmp.write_text(json.dumps(scene, separators=(",", ":"), allow_nan=False))
                os.replace(tmp, a.write / f.name)
    print(changed, "files changed", total)


if __name__ == "__main__":
    main()
