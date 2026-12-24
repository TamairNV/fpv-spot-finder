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
HOUSE_M, HOUSE_TOP = 4.0, 13.0        # ...but as high as the house and touching it is its eaves or a corner: of 16 looked at on satellite pictures none was a tree,
HOUSE_THIN, HOUSE_TREE_M, HOUSE_REL = 0.3, 5.0, (0.5, 1.15)      # and in Newcastle there are far more of just that height than there are further off
SLIVER_M, SLIVER_THIN, SLIVER_NEAR_M = 9.0, 0.155, 3.0          # a corner, a mast, or the edge of a tree that is there already
TOUCH_M = 1.5
BESIDE_M = 6.0       # cranes, gantries and the tops of big sheds stand a little off the mapped wall...
BESIDE_THIN = 0.13   # ...and are poles: a street tree of 24 m has a crown over 4 m in radius
BESIDE_TALL = 24.0
SLIM_M = 14.0        # and the edge of a facade: this tall and this thin they're ten times as common at walls as anywhere else
SLIM = 0.10
SLIM_NEAR_M = 4.0
UNSEEN_M, UNSEEN_THIN, UNSEEN_THIN_M, UNSEEN_TALL_M = 4.0, 0.2, 14.0, 5.0          # what the national tree-height map doesn't show at all: half of ours at
# walls (1-3% in the open), and of 16 of those looked at on satellite pictures 13 were eaves, poles and roofs. Further off only the thin ones go
SEEN_M = 2.3
WIRE_M, WIRE_THIN, WIRE_UP_M = 3.0, 0.12, 10.0          # the laser hits power cables too: a pole this close under one is the cable.
# Counted over Newcastle: up to 70 times as many there as further off, but no more than elsewhere under small lines on wooden poles
EDGE_M = 9.0
CROWN_M, CROWN = 10.0, 0.16          # one in twenty trees over 10 m comes out thinner than this; on satellite pictures they're ordinary trees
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
        if up > HOUSE_M:
            tri = v[np.asarray(part["f"], dtype=int).reshape(-1, 3)][:, :, [0, 2]]
            shapes.append(shapely.union_all(shapely.make_valid(shapely.polygons(tri))))
            tall.append(up)
    return shapes, np.asarray(tall, dtype="float64")


def at_walls(trees: np.ndarray, shapes: list, tall: np.ndarray) -> np.ndarray:
    """Thin "trees" that touch a building and end about where it does, and tall poles right beside one. trees: x, z, height, radius, underside, metres."""
    bad = np.zeros(len(trees), bool)
    if not len(shapes) or not len(trees):
        return bad
    i, j = shapely.STRtree(shapes).query(shapely.points(trees[:, 0], trees[:, 1]), predicate="dwithin", distance=BESIDE_M)
    touch = shapely.dwithin(shapely.points(trees[i, 0], trees[i, 1]), np.asarray(shapes, dtype=object)[j], TOUCH_M)
    h, thin, top = trees[i, 2], trees[i, 3] / np.maximum(trees[i, 2], 0.1), np.asarray(tall)[j]
    tower, near = top > TOWER_M, shapely.distance(shapely.points(trees[i, 0], trees[i, 1]), np.asarray(shapes, dtype=object)[j])
    hit = (top > WALL_M) & (h > 0.5 * top) & (h < np.where(tower, 1.3, 1.1) * top) & (thin < np.where(tower, 0.2, 0.12))
    beside = tower & (h > np.maximum(BESIDE_TALL, 0.8 * top)) & (h < 1.7 * top) & (thin < BESIDE_THIN)
    slim = (h > SLIM_M) & (thin < SLIM) & (top > WALL_M) & (near <= SLIM_NEAR_M)
    house = (top < HOUSE_TOP) & (h > HOUSE_TREE_M) & (thin < HOUSE_THIN) & (h > HOUSE_REL[0] * top) & (h < HOUSE_REL[1] * top)
    sliver = (h > SLIVER_M) & (thin < SLIVER_THIN) & (near < SLIVER_NEAR_M)
    bad[i[((hit | house) & touch) | beside | slim | sliver]] = True
    return bad


def unseen(trees: np.ndarray, shapes: list, mapped) -> np.ndarray:
    """Near buildings: what the national tree-height map knows nothing of. mapped(x, z) -> is there a tree in it"""
    bad = np.zeros(len(trees), bool)
    if not len(shapes) or not len(trees):
        return bad
    at, tree = shapely.points(trees[:, 0], trees[:, 1]), shapely.STRtree(shapes)
    thin = trees[:, 3] < UNSEEN_THIN * trees[:, 2]
    bad[tree.query(at, predicate="dwithin", distance=UNSEEN_M)[0]] = True
    far = tree.query(at, predicate="dwithin", distance=UNSEEN_THIN_M)[0]
    bad[far[thin[far]]] = True
    bad &= trees[:, 2] > UNSEEN_TALL_M
    q = np.flatnonzero(bad)
    bad[q] = ~mapped(trees[q, 0], trees[q, 1])
    return bad


def tree_map(path):
    """The map of lidar_vom.py -> (east, north) -> is there a tree within SEEN_M; also where the map has no data"""
    import rasterio
    from scipy.ndimage import maximum_filter
    with rasterio.open(path) as v:
        near = maximum_filter(v.read(1), footprint=np.hypot(*np.mgrid[-2:3, -2:3]) <= SEEN_M) > 0          # no data is 255
        back, shape = ~v.transform, v.shape

    def seen(e, n):
        c, r = back * (np.asarray(e), np.asarray(n))
        c, r = np.floor(c).astype(int), np.floor(r).astype(int)
        there = (r >= 0) & (c >= 0) & (r < shape[0]) & (c < shape[1])
        out = np.ones(len(r), bool)
        out[there] = near[r[there], c[there]]
        return out
    return seen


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


def at_wires(trees: np.ndarray, cables: list) -> np.ndarray:
    bad = np.zeros(len(trees), bool)
    lines = [shapely.LineString(np.asarray(c["p"], dtype="float64").reshape(-1, 3)[:, [0, 2]] / 100) for c in cables if c["k"] == "line" and len(c["p"]) >= 6]
    if lines and len(trees):
        bad[shapely.STRtree(lines).query(shapely.points(trees[:, 0], trees[:, 1]), predicate="dwithin", distance=WIRE_M)[0]] = True
        bad &= (trees[:, 2] > WIRE_UP_M) & (trees[:, 3] < WIRE_THIN * trees[:, 2])
    return bad


def footprints(b: list[dict]) -> list[tuple[np.ndarray, np.ndarray]]:
    """Every part's triangles from above, metres"""
    return [(np.asarray(p["v"], dtype="float64").reshape(-1, 3)[:, [0, 2]] / 100, np.asarray(p["f"], dtype=int).reshape(-1, 3)) for p in b if len(p.get("v") or []) >= 9]


def at_edge(parts: list, half: float) -> list:
    """Those a crown on the other side of the border could reach"""
    return [q for q in parts if np.abs(q[0]).max() > half - EDGE_M]


def fuller(scene: dict, around=()) -> int:
    """Gives trees measured far too thin an ordinary crown, as far as the nearest wall allows. around: (dx, dz, footprints) next door. Only as the very last thing: the rules above go by thinness."""
    t = metres(scene)
    thin = np.flatnonzero((t[:, 2] > CROWN_M) & (t[:, 3] < CROWN * t[:, 2]))
    if not len(thin):
        return 0
    parts = footprints(scene.get("b") or []) + [(v + [dx, dz], f) for dx, dz, near in around for v, f in near]
    box = np.array([[*v.min(0), *v.max(0)] for v, _ in parts]).reshape(-1, 4)
    n = 0
    for q in thin:
        x, z, h, r = t[q, :4]
        want, at = CROWN * h, shapely.Point(x, z)
        for k in np.flatnonzero((box[:, 0] < x + want) & (box[:, 2] > x - want) & (box[:, 1] < z + want) & (box[:, 3] > z - want)):
            v, f = parts[k]
            want = min(want, shapely.distance(shapely.polygons(v[f]), at).min())
        if want > r + 0.05:
            scene["trees"][5 * q + 3] = int(want * 100)
            n += 1
    return n


def metres(scene: dict) -> np.ndarray:
    return np.asarray(scene.get("trees") or [], dtype="float64").reshape(-1, 5) / 100


def clear(scene: dict, around=(), mapped=None) -> dict:
    """Takes them out of the scene (in place); the lone ones become masts. Returns how many of each.
    around: (dx, dz, shapes, tall, trees) of the squares next to it, metres, where they are known; mapped: see unseen()."""
    got = {"walls": 0, "unseen": 0, "masts": 0, "lone": 0, "wires": 0}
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
    ghost = unseen(t, shapes, mapped) & ~wall if mapped else np.zeros(len(t), bool)
    wall |= ghost
    wire = at_wires(t, (scene.get("power") or {}).get("cables") or []) & ~wall
    lone = np.zeros(len(t), bool)
    lone[~wire & ~wall] = alone(t[~wire & ~wall], np.vstack(others), shapely.union_all(known).buffer(0.01))
    out = wall | lone | wire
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
    return {"walls": int(wall.sum() - ghost.sum()), "unseen": int(ghost.sum()), "masts": masts, "lone": int(lone.sum()), "wires": int(wire.sum())}


def main(argv=None):
    a = argparse.ArgumentParser()
    a.add_argument("src", type=Path)
    a.add_argument("--write", type=Path, help="changed files go here; without it this only counts")
    a.add_argument("--region", help="with this the national tree-height map has a say (a folder of spots needs --web too, one of squares must not have it)")
    a.add_argument("--web", type=Path)
    a.add_argument("--crowns", action="store_true", help="and give trees measured too thin an ordinary crown: only as the last step of all")
    a = a.parse_args(argv)
    if a.write:
        a.write.mkdir(parents=True, exist_ok=True)
    files = sorted(a.src.glob("[0-9]*[-_]*.json"))
    seen, frames = None, {}
    if a.region:
        from .config import load_region
        from .rooftops import square_frame
        from .scene3d import discover_previews
        from .scene_frame import Frame
        seen = tree_map(load_region(a.region).cache_dir / "lidar_vom_1m.tif")
        if a.web:
            frames = {k: Frame.from_preview(s.png, s.preview, s.cx, s.cy) for k, s in discover_previews(a.web).items()}
        else:
            frames = {f.stem: square_frame(*map(int, f.stem.split("_"))) for f in files if "_" in f.stem}
    edge = {}
    square = {}                                      # squares of the open world lie next to each other; spots don't
    for f in files:
        if "_" in f.stem:
            scene = json.loads(f.read_text())
            t = metres(scene)
            shapes, tall = outlines(scene.get("b") or [])
            if f.stem in frames:
                t = t[~unseen(t, shapes, lambda x, z, to=frames[f.stem].to_bng: seen(*to(x, z)))]
            square[tuple(map(int, f.stem.split("_")))] = (shapes, tall, t[~at_wires(t, (scene.get("power") or {}).get("cables") or []) & ~at_walls(t, shapes, tall)])
            if a.crowns:
                edge[tuple(map(int, f.stem.split("_")))] = at_edge(footprints(scene.get("b") or []), scene["size"] / 200)
    total, changed = {"walls": 0, "unseen": 0, "masts": 0, "lone": 0, "wires": 0, "crowns": 0}, 0
    for f in files:
        scene, around, near = json.loads(f.read_text()), [], []
        if "_" in f.stem:
            x, y = map(int, f.stem.split("_"))
            size = scene["size"] / 100
            around = [(i * size, -j * size, *square[x + i, y + j]) for i in (-1, 0, 1) for j in (-1, 0, 1)
                      if (i or j) and (x + i, y + j) in square]
            near = [(i * size, -j * size, edge[x + i, y + j]) for i in (-1, 0, 1) for j in (-1, 0, 1) if (i or j) and (x + i, y + j) in edge]
        frame = frames.get(f.stem)
        got = clear(scene, around, frame and (lambda x, z, to=frame.to_bng: seen(*to(x, z))))
        got["crowns"] = fuller(scene, near) if a.crowns else 0
        for k in got:
            total[k] += got[k]
        if got["walls"] or got["unseen"] or got["lone"] or got["wires"] or got["crowns"]:
            changed += 1
            if a.write:
                tmp = a.write / f".{f.name}.tmp"
                tmp.write_text(json.dumps(scene, separators=(",", ":"), allow_nan=False))
                os.replace(tmp, a.write / f.name)
    print(changed, "files changed", total)


if __name__ == "__main__":
    main()
