"""Big buildings with several roof heights: a roof for each level instead of one sheet pulled up over all of them.

A shopping centre with a tower on it, a works with silos: no roof shape fits the whole, so it got a sheet laid over the laser
points, which hangs from the high parts in spikes. This works on finished files, like rooftops.py: a part with spikes is cut into
its levels, seen in the points as patches that a step runs round, and each level is fitted like a building of its own.
The old roof stays unless the new ones have (nearly) no spikes and lie as close to the points.

    python -m spotfinder.terraces <region> <squares> [--scenes <spots> --web <region's web data>] [--write]

Safe to run again: what has been cut has no spikes left. Run it on squares and spots alike (docs/world-contract.md "Terraces")."""
from __future__ import annotations

import argparse
import json
import logging
import os
from dataclasses import replace
from pathlib import Path

import numpy as np
import shapely
from scipy import ndimage
from scipy.spatial import cKDTree
from shapely.geometry import Polygon

from .laz_points import PointCloud, iter_spot_points
from .pointmesh import _wall_angle
from .roofs import estimate_registration_shift, evaluate_building_roof_y, fit_building

log = logging.getLogger(__name__)
RISE_M, STEEP = 6.0, 2.5      # a triangle this high and this steep is no roof
SPIKES_M2 = 40.0              # less of them than this is left alone
CELL_M = 1.0
STEPS_M = (1.3, 0.7, 0.35)    # from one square metre to the next: more is a step between levels. The finer ones for a level that fits badly
GOOD_M = 0.6                  # the points' usual distance from a roof that fits
LEVEL_M2 = 30.0               # smaller patches (plant, lift houses) go with what's round them
PART_M = 0.012               # every further part has to bring the roofs this much closer to the points, or a busy roof falls to crumbs
KEEP = ("k", "s", "x", "est")
NOT = ("stadium", "rock", "pier", "ship")


def spikes(b: dict) -> float:
    """How many square metres of the roof are spikes"""
    v = np.asarray(b.get("v") or [], float).reshape(-1, 3) / 100
    f = np.asarray(b.get("f") or [], int).reshape(-1, 3)
    if not len(v) or not len(f):
        return 0.0
    p = v[f]
    n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    bad = (np.ptp(p[:, :, 1], axis=1) > RISE_M) & (np.hypot(n[:, 0], n[:, 2]) > STEEP * np.abs(n[:, 1]))
    return float(np.linalg.norm(n[bad], axis=1).sum() / 2)


def outline(b: dict, frame) -> Polygon | None:
    """The part's footprint on the national grid. Rings lie side by side or in one another: what an odd number of them holds is roof"""
    rings = [np.asarray(r, float).reshape(-1, 3)[:, :2] / 100 for r in b.get("w") or [] if len(r) >= 9]
    if not rings:
        return None
    rings = [np.c_[frame.cx + r[:, 0], frame.cy - r[:, 1]] for r in rings]
    whole = Polygon()
    for r in rings:
        whole = whole.symmetric_difference(Polygon(r).buffer(0))
    whole = shapely.union_all([g for g in shapely.get_parts(whole.simplify(0.15)) if g.area > 0.5 and isinstance(g, Polygon)])
    return whole if whole.area > 1 else None


def covered(g, parts: list[dict], frame) -> bool:
    """Is there a roof over all of it, but for slivers along the edges? Each building of an outline with several counts by itself"""
    have = shapely.union_all([o for p in parts if (o := outline(p, frame)) is not None]).buffer(0.1)
    return all(q.buffer(-0.4).difference(have).area < min(max(1.0, 0.004 * q.area), 0.1 * q.area) and q.intersection(have).area > 0.7 * q.area for q in shapely.get_parts(g))


def heights(fp: Polygon, x, y, z, angle: float):
    """Metre by metre, along the walls: how high the roof is, and which cells lie in the footprint"""
    c, s = np.cos(angle), np.sin(angle)
    turn = lambda q: np.c_[q[:, 0] * c + q[:, 1] * s, -q[:, 0] * s + q[:, 1] * c]
    a, b, *_ = shapely.transform(fp, turn).bounds
    p, box = turn(np.c_[x, y]), shapely.transform(fp, turn).bounds
    nx, ny = int(np.ceil((box[2] - a) / CELL_M)), int(np.ceil((box[3] - b) / CELL_M))
    i, j = ((p[:, 0] - a) / CELL_M).astype(int), ((p[:, 1] - b) / CELL_M).astype(int)
    ok = (p[:, 0] >= a) & (p[:, 1] >= b) & (i < nx) & (j < ny)
    i, j, z = i[ok], j[ok], np.asarray(z, float)[ok]
    top = np.full((nx, ny), -np.inf)
    np.maximum.at(top, (i, j), z)
    near = z > top[i, j] - 1.0                          # what lies under the roof's edge or came through a skylight doesn't count
    n, t = np.zeros((nx, ny)), np.zeros((nx, ny))
    np.add.at(n, (i[near], j[near]), 1)
    np.add.at(t, (i[near], j[near]), z[near])
    gx, gy = np.meshgrid(a + (np.arange(nx) + 0.5) * CELL_M, b + (np.arange(ny) + 0.5) * CELL_M, indexing="ij")
    inside = shapely.contains_xy(shapely.transform(fp, turn), gx, gy)
    h = np.where(n > 0, t / np.maximum(n, 1), np.nan)
    if not (inside & (n > 0)).any():
        return None
    at = ndimage.distance_transform_edt(~(inside & (n > 0)), return_distances=False, return_indices=True)
    h = ndimage.median_filter(h[tuple(at)], size=3, mode="nearest")
    back = lambda q: np.c_[q[:, 0] * c - q[:, 1] * s, q[:, 0] * s + q[:, 1] * c]
    return h, inside, (a, b), back


def levels(h: np.ndarray, inside: np.ndarray, step: float = STEPS_M[0]) -> np.ndarray:
    """Patches that no step runs through: 1, 2, ... and 0 outside"""
    lab = np.zeros(h.shape, int)
    parent = np.arange(h.size)

    def root(q):
        while parent[q] != q:
            parent[q] = parent[parent[q]]
            q = parent[q]
        return q

    idx = np.arange(h.size).reshape(h.shape)
    for p, q in ((np.s_[:-1, :], np.s_[1:, :]), (np.s_[:, :-1], np.s_[:, 1:])):
        ok = inside[p] & inside[q] & (np.abs(h[p] - h[q]) < step)
        for u, v in zip(idx[p][ok], idx[q][ok]):
            ru, rv = root(u), root(v)
            if ru != rv:
                parent[max(ru, rv)] = min(ru, rv)
    r = np.array([root(q) for q in idx[inside]])
    _, r = np.unique(r, return_inverse=True)
    lab[inside] = r + 1
    size = np.bincount(lab.ravel())
    big = np.flatnonzero(size * CELL_M**2 >= LEVEL_M2)
    big = big[big > 0]
    if not len(big):
        return inside.astype(int)
    keep = np.isin(lab, big)
    seen = np.indices(h.shape).reshape(2, -1).T[keep.ravel()]
    crumbs = np.indices(h.shape).reshape(2, -1).T[(inside & ~keep).ravel()]
    if len(crumbs):                                     # a crumb goes to the neighbour of the most equal height, or the nearest
        d, k = cKDTree(seen).query(crumbs, k=min(12, len(seen)))
        d, k = np.atleast_2d(d.T).T, np.atleast_2d(k.T).T
        q = seen[k]
        cost = d + 0.5 * np.minimum(np.abs(h[q[..., 0], q[..., 1]] - h[crumbs[:, 0], crumbs[:, 1]][:, None]), 6)
        w = q[np.arange(len(q)), cost.argmin(1)]
        lab[crumbs[:, 0], crumbs[:, 1]] = lab[w[:, 0], w[:, 1]]
    # ragged edges: every cell goes with most of those round it
    ids = np.unique(lab[inside])
    if len(ids) > 1:
        votes = np.stack([ndimage.uniform_filter((lab == i).astype(float), 5, mode="constant") for i in ids])
        lab = np.where(inside, ids[votes.argmax(0)], 0)
    return lab


def pieces(fp: Polygon, h, inside, origin, back, step: float = STEPS_M[0]) -> list[tuple[Polygon, float]]:
    """The levels' outlines, highest first, without gaps or overlaps, and their usual heights"""
    lab = levels(h, inside, step)
    raw = []
    for i in np.unique(lab[lab > 0]):
        a, b = np.nonzero(lab == i)
        cells = shapely.box(origin[0] + a * CELL_M, origin[1] + b * CELL_M, origin[0] + (a + 1) * CELL_M, origin[1] + (b + 1) * CELL_M)
        g = shapely.union_all(cells).buffer(0.9, join_style=2).buffer(-1.8, join_style=2).buffer(0.9, join_style=2).simplify(1.1)
        raw += [(shapely.transform(q, back), float(np.median(h[lab == i]))) for q in shapely.get_parts(g) if q.area >= LEVEL_M2 / 2]
    raw.sort(key=lambda r: -r[1])
    out, taken = [], Polygon()
    for g, t in raw:
        g = g.intersection(fp).difference(taken)
        for q in shapely.get_parts(g):
            if q.geom_type == "Polygon" and q.area >= 4:
                out.append([q, t])
        taken = shapely.union_all([taken, g])
    if not out:
        return []
    for q in shapely.get_parts(fp.difference(taken)):   # what's left over joins the lowest level it lies against
        if q.geom_type != "Polygon" or q.area < 0.05:
            continue
        side = [o for o in out if o[0].buffer(0.05).intersection(q).area > 0.02] or [min(out, key=lambda o: o[0].distance(q))]
        o = min(side, key=lambda o: o[1])
        o[0] = o[0].union(q.buffer(0.01)).intersection(fp)
    done, taken = [], Polygon()
    for g, t in out:
        for q in shapely.get_parts(g.difference(taken).buffer(0)):
            if q.geom_type == "Polygon" and q.area >= 2:
                done.append((q, t))
        taken = shapely.union_all([taken, g])
    return done


def off(parts: list[dict], x, z, y) -> float:
    """How far the points lie from the roofs: the usual distance, at most 5 m a point"""
    r = np.full(len(x), np.nan)
    for p in parts:
        r = np.fmax(r, evaluate_building_roof_y(p, x, z))
    d = np.abs(r - y)
    return float(np.nanmean(np.minimum(d, 5))) if np.isfinite(d).any() else np.inf


def cut(b: dict, frame, pts: PointCloud) -> list[dict] | None:
    """The part as its levels, or None: it stays as it is"""
    fp = outline(b, frame)
    if fp is None or fp.area < 2 * LEVEL_M2:
        return None
    x0, y0, x1, y1 = fp.bounds
    near = (pts.x > x0 - 4) & (pts.x < x1 + 4) & (pts.y > y0 - 4) & (pts.y < y1 + 4) & (pts.cls != 2)
    near &= pts.z > b["base"] / 100 + frame.ground_min + 1.5
    if near.sum() < 50:
        return None
    p = PointCloud(**{**pts.__dict__, **{k: v[near] for k, v in pts.__dict__.items() if isinstance(v, np.ndarray) and len(v) == len(near)}})
    dx, dy = estimate_registration_shift(list(shapely.get_parts(fp)), p)
    x, y, z = p.x - dx, p.y - dy, np.asarray(p.z, float)
    n = max(1, round(frame.size_m / frame.res))
    ground = np.full((n, n), b["base"] / 100, "float32")          # the fitter asks how high the ground is: the part's own foot
    floor = replace(frame, ground=ground, height=np.zeros_like(ground), cls=np.zeros((n, n), "uint8"))
    lx, lz = frame.to_local(x, y)
    ly, angle = z - frame.ground_min, _wall_angle(max(shapely.get_parts(fp), key=lambda g: g.area))

    def roofs(g: Polygon, deep: int) -> list[dict]:
        """The best roof for a level: a fitted one, its own levels, or a flat one"""
        me = shapely.contains_xy(g.buffer(-0.5), x, y)
        ways = []
        new = fit_building(g, p, floor, cls=b.get("k") or "", shift=(dx, dy)) if deep else []
        if new and not any(q.get("est") for q in new) and sum(map(spikes, new)) <= SPIKES_M2 / 2 and covered(g, new, frame):
            ways.append((off(new, lx[me], lz[me], ly[me]), new))
            if ways[0][0] < GOOD_M:
                return new
        got = heights(g, x, y, z, angle) if me.any() else None
        if got is not None and deep < len(STEPS_M) and g.area > 2 * LEVEL_M2:
            sub = pieces(g, *got, STEPS_M[deep])
            if len(sub) > 1 or not deep:
                new = [q for h, _ in sub for q in roofs(h, deep + 1)]
                if new and covered(g, new, frame):
                    ways.append((off(new, lx[me], lz[me], ly[me]) + PART_M * (len(new) - 1) * min(1.0, 2000 / g.area), new))
        if got is not None and deep and (new := flat(g, frame, float(np.median(got[0][got[1]])), b)):
            ways.append((off([new], lx[me], lz[me], ly[me]) + 0.05, [new]))
        if not ways and deep:          # points at its rim only: as high as those
            me = shapely.contains_xy(g.buffer(0.3), x, y)
            return [q] if me.sum() >= 3 and (q := flat(g, frame, float(np.median(z[me])), b)) else []
        return min(ways, key=lambda w: w[0])[1] if ways else []

    out = [q for g in shapely.get_parts(fp) for q in roofs(g, int(g.area < 2 * LEVEL_M2))]
    if not out or not covered(fp, out, frame):
        return None
    for q in out:
        q.update({k: b[k] for k in KEEP if k in b}, m=b["m"], base=min(b["base"], q["base"]))
    inside = shapely.contains_xy(fp.buffer(-0.5), x, y)
    was, now = spikes(b), sum(map(spikes, out))
    a, c = off([b], lx[inside], lz[inside], ly[inside]), off(out, lx[inside], lz[inside], ly[inside])
    if now > 0.2 * was or c > max(a + 0.15, 1.05 * a, GOOD_M):
        return None
    for r in b.get("o") or []:                          # chimneys and boxes go with the roof they stand on
        at = [_under(q, r) for q in out]          # its foot is sunk into the roof, up to a metre at an edge, and the old roof wasn't quite the new one
        fit = [(max(r[6] / 100 - h, 0) + max(h - r[6] / 100 - 1.0, 0), n) for n, h in enumerate(at) if np.isfinite(h) and r[6] / 100 - 1.2 < h < r[7] / 100 - 0.2]
        if fit:
            out[min(fit)[1]].setdefault("o", []).append(r)
    return out


def _under(q: dict, r: list) -> float:
    """How high a roof is at a chimney's foot, or right beside it: they may stand on the very edge"""
    x, z = r[1] / 100 + np.array([0, 0.6, -0.6, 0, 0, 0.4, 0.4, -0.4, -0.4]), r[2] / 100 + np.array([0, 0, 0, 0.6, -0.6, 0.4, -0.4, 0.4, -0.4])
    h = evaluate_building_roof_y(q, x, z)
    return float(h[0] if np.isfinite(h[0]) else np.nanmin(h) if np.isfinite(h).any() else np.nan)


def walled(s: dict, seeds: set) -> int:
    """A building cut at the square's border has no walls there, as both halves are equally high. Not after one half got a new roof: \"x\": 2 = draw them"""
    n = 0
    for b in s.get("b") or []:
        if b.get("x") == 1 and tuple(b.get("s") or ()) in seeds:
            b["x"], n = 2, n + 1
    return n


def flat(g: Polygon, frame, top: float, b: dict) -> dict | None:
    """A plain flat roof at a height"""
    g = shapely.geometry.polygon.orient(g.simplify(0.1))
    try:
        t = list(shapely.get_parts(shapely.constrained_delaunay_triangles(g)))
    except shapely.GEOSException:          # now and then it gives up on a hair-thin neck
        return None
    if not t:
        return None
    h = round((top - frame.ground_min) * 100)
    q = np.concatenate([np.asarray(s.exterior.coords)[:3] for s in t])
    u, f = np.unique(np.round(np.c_[(q[:, 0] - frame.cx) * 100, (frame.cy - q[:, 1]) * 100]).astype(int), axis=0, return_inverse=True)
    f = f.reshape(-1, 3)
    e, k = u[f[:, 1]] - u[f[:, 0]], u[f[:, 2]] - u[f[:, 0]]
    turn = e[:, 0] * k[:, 1] - e[:, 1] * k[:, 0]
    f = f[turn != 0]
    f[turn[turn != 0] > 0] = f[turn[turn != 0] > 0][:, [0, 2, 1]]
    ring = lambda r: [int(v) for x, y in np.asarray(r.coords)[:-1] for v in (round((x - frame.cx) * 100), round((frame.cy - y) * 100), h)]
    return {"t": "flat", "k": b.get("k") or "", "m": b["m"], "base": b["base"], "eave": h, "ridge": h, "err": 0,
            "v": [int(v) for x, z in u for v in (x, h, z)], "f": f.ravel().tolist(), "w": [ring(g.exterior), *map(ring, g.interiors)]}


def add(scene: dict, frame, pts: PointCloud) -> tuple[int, int]:
    """Cut the scene's sheets into levels. Returns how many were cut and how many had to stay"""
    out, done, left = [], 0, 0
    for b in scene.get("b") or []:
        new = None
        if b.get("t") == "complex" and b.get("k") not in NOT and spikes(b) > SPIKES_M2:
            new = cut(b, frame, pts)
            done, left = done + bool(new), left + (not new)
        out += new or [b]
    scene["b"] = out
    return done, left


def tell(d: Path, at: tuple[int, int], seeds: set) -> int:
    """Marks the other pieces of these buildings, from square to square as far as they reach"""
    todo, seen, n = [at], {at}, 0
    while todo:
        i, j = todo.pop()
        for q in ((i + u, j + v) for u in (-1, 0, 1) for v in (-1, 0, 1)):
            f = d / f"{q[0]}_{q[1]}.json"
            if q in seen or not f.exists():
                continue
            seen.add(q)
            if walled(s := json.loads(f.read_text()), seeds):
                _write(f, s)
                todo.append(q)
                n += 1
    return n


def _write(f: Path, s: dict) -> None:
    tmp = f.with_name(f".{f.stem}.{os.getpid()}.ter")
    tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
    tmp.replace(f)


def _wanted(f: Path) -> bool:
    return any(b.get("t") == "complex" and b.get("k") not in NOT and spikes(b) > SPIKES_M2 for b in json.loads(f.read_text()).get("b") or [])


def main(argv=None) -> None:
    from .cliffs import squares
    from .config import load_region
    from .context import load_dtm
    from .rooftops import PAD_M, TILE, reach, square_frame
    from .scene3d import discover_previews
    from .scene_frame import Frame
    from .world import Heights

    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--scenes", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--only", default="")
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    only = set(filter(None, a.only.split(",")))
    files = {k: (a.dir / f"{k}.json", square_frame(*t)) for k, t in squares(a.dir) if not only or k in only}
    at_square = {k: tuple(map(int, k.split("_"))) for k in files}
    if a.scenes:
        files |= {k: (a.scenes / f"{k}.json", Frame.from_preview(p.png, p.preview, p.cx, p.cy)) for k, p in discover_previews(a.web).items() if not only or k in only}
    files = {k: v for k, v in files.items() if v[0].exists() and _wanted(v[0])}
    print("files with spikes", len(files), flush=True)
    region = load_region(a.region)
    ground = Heights(load_dtm(region)[0], region.bbox)          # where there are no laser points, the height map counts from the ground
    at = (np.arange(TILE // 2) + 0.5) * 2 - TILE / 2
    for k, (f, frame) in files.items():
        if not frame.ground.any():
            g = ground.at(*np.meshgrid(frame.cx + at, frame.cy - at)).astype("float32")
            files[k] = f, replace(frame, ground=g, height=np.zeros_like(g), cls=np.zeros(g.shape, "uint8"))
    frames = {k: v[1] for k, v in files.items()}
    also = {k: r for k, (f, frame) in files.items() if (r := reach(f, frame))}
    done = left = 0
    for k, pts in iter_spot_points(region, frames, pad_m=PAD_M, also=also):
        f, frame = files[k]
        s = json.loads(f.read_text())
        cuts = {tuple(b["s"]) for b in s.get("b") or [] if b.get("x") and b.get("s")}
        was = [id(b) for b in s.get("b") or []]
        d, l = add(s, frame, pts)
        cuts = {tuple(b["s"]) for b in s["b"] if id(b) not in was and b.get("x") and b.get("s")} & cuts
        walled(s, cuts)
        done, left = done + d, left + l
        print(k, "cut", d, "left", l, flush=True)
        if d and a.write:
            _write(f, s)
            if cuts and k in at_square:
                tell(a.dir, at_square[k], cuts)
    print("roofs cut into levels", done, "left as they were", left)


if __name__ == "__main__":
    main()
