"""Tall lumps: what the laser saw and nobody could name comes as 2 m columns ("blk"), drawn as bare slabs. Over 3 m high hardly anything real has that shape.
Looked at on satellite pictures (48): among trees they're trees, near a wall they're bits of the building, under a high-voltage line the cable, and one
that stands by itself in the open, one or two columns, is a post of some sort. Lower ones (cars, garden walls, sheds) and bigger heaps in the open stay as they are.

On finished scenes, after borders: python -m spotfinder.lumps <region> <dir> [--web ..] [--write]"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

TALL_M = 3.0
JOIN_M = 3.0           # columns this close (corner to corner) are one thing
WOOD, WOOD_M = 0.2, 6.0
WALL_M, FEW = 5.0, 2   # scene3d.py leaves none within 3 m of a wall; at 3 to 5 m there are still five times as many as chance would have. A bigger heap may be an extension
LEAST_M = 0.8          # a smaller crown isn't worth a tree
EDGE_M = 10.0
WIRE_M, WIRE_UP_M = 3.0, 10.0
TOWER_M = 8.0
THERE_M, THERE = 3.0, 0.6
POST_NEAR_M = 4.0
KEYS = ("wood", "walls", "wires", "posts", "trees")


def columns(scene: dict) -> np.ndarray:
    return np.asarray(scene.get("blk") or [], dtype="float64").reshape(-1, 3) / 100


def outlines(b: list[dict]) -> list[tuple]:
    """(what it covers, height) of every part, metres"""
    from .nottrees import footprints
    b = [p for p in b if len(p.get("v") or []) >= 9]
    return [(shapely.MultiPolygon(list(shapely.polygons(v[f]))), (max(p["v"][1::3]) - p["base"]) / 100) for (v, f), p in zip(footprints(b), b)]


def clear(scene: dict, share, around=()) -> dict:
    """share(x, z) -> what part of the ground within WOOD_M is trees. around: (dx, dz, outlines, columns) near the border next door.
    Changes the scene, returns how many of each. What touches is judged, and goes or stays, as one."""
    got = dict.fromkeys(KEYS, 0)
    b = columns(scene)
    tall = np.flatnonzero(b[:, 2] >= TALL_M)
    if not len(tall):
        return got
    x, z, h = b[tall].T
    p = shapely.points(x, z)
    power = scene.get("power") or {}
    wire = np.zeros(len(p), bool)
    lines = [shapely.LineString(np.asarray(c["p"], dtype="float64").reshape(-1, 3)[:, [0, 2]] / 100) for c in power.get("cables") or [] if c["k"] == "line" and len(c["p"]) >= 6]
    if lines:
        wire[shapely.STRtree(lines).query(p, predicate="dwithin", distance=WIRE_M)[0]] = True
        wire &= h > WIRE_UP_M
    for t in power.get("towers") or []:
        if t["k"] == "tower":
            wire |= np.hypot(x - t["x"] / 100, z - t["z"] / 100) < TOWER_M

    parts, more = outlines(scene.get("b") or []), [np.empty((0, 3))]
    for dx, dz, near, c in around:
        parts += [(shapely.affinity.translate(g, dx, dz), up) for g, up in near]
        more.append(c[c[:, 2] >= TALL_M] + [dx, dz, 0])
    more = np.vstack(more)
    every = np.r_[p[~wire], shapely.points(more[:, 0], more[:, 1])]
    every_h = np.r_[h[~wire], more[:, 2]]
    group = np.full(len(p), -1)
    n = 0
    if len(every):
        i, j = shapely.STRtree(every).query(every, predicate="dwithin", distance=JOIN_M)
        n, whole = connected_components(coo_matrix((np.ones(len(i)), (i, j)), shape=(len(every), len(every))), directed=False)
        group[~wire] = whole[:(~wire).sum()]
        size, top = np.bincount(whole, minlength=n), np.zeros(n)
        np.maximum.at(top, whole, every_h)
    beside, trees = np.zeros(n, bool), np.zeros(n, bool)
    walls = shapely.STRtree(np.array([q[0] for q in parts], dtype=object)) if parts else None
    if walls is not None and n:
        up = np.array([q[1] for q in parts])
        a, k = walls.query(every, predicate="dwithin", distance=WALL_M)
        beside[whole[a[top[whole[a]] <= up[k] + 1.0]]] = True
        beside &= size <= FEW
    for g in range(n):
        q = np.flatnonzero(whole == g)
        trees[g] = np.mean([share(*shapely.get_coordinates(every[e])[0]) for e in q]) >= WOOD if (group == g).any() else False
    ok = group >= 0
    wood = ok & trees[group] if n else np.zeros(len(p), bool)
    wall = ok & ~wood & beside[group] if n else np.zeros(len(p), bool)
    post = ok & ~wood & ~wall & (size[group] <= FEW) if n else np.zeros(len(p), bool)

    old = np.asarray(scene.get("trees") or [], dtype="float64").reshape(-1, 5) / 100
    new = []
    for q in sorted(np.flatnonzero(wood).tolist(), key=lambda q: -h[q]):
        if len(old) and ((np.hypot(old[:, 0] - x[q], old[:, 1] - z[q]) < THERE_M) & (old[:, 2] > THERE * h[q])).any():
            continue
        r = max(1.2, 0.2 * h[q])
        if walls is not None:          # the crown ends where a wall starts
            r = min(r, float(walls.query_nearest(p[q], return_distance=True, all_matches=False)[1][0]))
        if r < LEAST_M:
            continue
        new.append([x[q], z[q], h[q], r, 0.22 * h[q]])
        old = np.vstack([old, new[-1]])
    poles = [dict(o) for o in scene.get("poles") or []]
    mine, at = np.flatnonzero(~wire), shapely.get_coordinates(every)
    first = np.zeros(len(p), bool)          # two columns are one post: where the higher one is, on whichever side of the border
    for g in np.unique(group[post]):
        q = np.flatnonzero(whole == g)
        q = q[np.lexsort((at[q, 0], at[q, 1], every_h[q]))[-1]]
        if q < len(mine):
            first[mine[q]] = True
    for q in np.flatnonzero(post & first).tolist():
        near = [o for o in poles if np.hypot(o["x"] / 100 - x[q], o["z"] / 100 - z[q]) < POST_NEAR_M]
        for o in near[:1]:
            o["h"] = max(o["h"], round(h[q] * 100))
        if not near:
            poles.append({"k": "mast", "x": round(x[q] * 100), "z": round(z[q] * 100), "h": round(h[q] * 100)})
    out = wall | wire | wood | post
    if not out.any():
        return got
    stay = np.ones(len(b), bool)
    stay[tall[out]] = False
    scene["blk"] = np.asarray(scene["blk"]).reshape(-1, 3)[stay].ravel().tolist()
    if new:
        scene["trees"] = (scene.get("trees") or []) + [int(v * 100 + 1e-6) for t in new for v in t]
        if "tk" in scene:
            scene["tk"] = scene["tk"] + [0] * len(new)
    if poles:
        scene["poles"] = poles
    return {"wood": int(wood.sum()), "walls": int(wall.sum()), "wires": int(wire.sum()), "posts": int(post.sum()), "trees": len(new)}


def main(argv=None) -> None:
    import rasterio

    from .cliffs import squares
    from .config import load_region
    from .nothouses import Trees
    from .rooftops import square_frame
    from .scene3d import discover_previews
    from .scene_frame import Frame
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    with rasterio.open(load_region(a.region).cache_dir / "lidar_vom_1m.tif") as v:
        trees = Trees(v.read(1), v.transform, v.nodata)
    if a.web:
        frames = {k: Frame.from_preview(s.png, s.preview, s.cx, s.cy) for k, s in discover_previews(a.web).items()}
    else:
        frames = {k: square_frame(*t) for k, t in squares(a.dir)}
    near, half = {}, 160.0
    for k in frames if not a.web else ():          # squares of the open world lie next to each other; spots don't
        s = json.loads((a.dir / f"{k}.json").read_text())
        c = columns(s)
        near[tuple(map(int, k.split("_")))] = ([q for q in outlines(s.get("b") or []) if np.abs(q[0].bounds).max() > half - EDGE_M], c[np.abs(c[:, :2]).max(axis=1, initial=0) > half - EDGE_M])
    files, total = 0, dict.fromkeys(KEYS, 0)
    for k, frame in sorted(frames.items()):
        f = a.dir / f"{k}.json"
        if not f.exists():
            continue
        s = json.loads(f.read_text())

        def share(x, z):
            e, n = frame.to_bng(np.array([x]), np.array([z]))
            return trees(float(e[0]), float(n[0]), np.pi * WOOD_M ** 2)[0]
        around = []
        if near:
            i, j = map(int, k.split("_"))
            around = [(u * 2 * half, -v * 2 * half, *near[i + u, j + v]) for u in (-1, 0, 1) for v in (-1, 0, 1) if (u or v) and (i + u, j + v) in near]
        got = clear(s, share, around)
        if not any(got.values()):
            continue
        files += 1
        for q in KEYS:
            total[q] += got[q]
        if a.write:
            tmp = f.with_name(f".{f.name}.tmp")
            tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
            tmp.replace(f)
    print(files, "files changed", total)


if __name__ == "__main__":
    main()
