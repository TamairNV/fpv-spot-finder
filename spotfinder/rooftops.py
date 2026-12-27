"""Chimneys, dormers and other things that stand on roofs, measured from the laser points.

Works on finished scenes (spots or squares of the open world), like nottrees.py and roads.py: for every
building part, points well above its roof are grouped, and a group that is as compact as a chimney or as
square as a dormer is kept. Nothing is guessed: a stack the laser missed isn't there.

A part gets `o`: rows of [kind, x, z, turn, length, width, bottom, top], a dormer's with [front, sill] after
them; centimetres and whole degrees (docs/world-contract.md). `python -m spotfinder.rooftops <region> <dir of squares> [--procs 2]`, or with
`--web <web data dir of the region>` for that region's spots (scene files)."""

from __future__ import annotations

import argparse
import json
import logging
import math
import os
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from .laz_points import PointCloud, iter_spot_points
from .roofs import evaluate_building_roof_y
from .scene_frame import Frame

log = logging.getLogger(__name__)
TILE = 320
PAD_M = 45.0                  # as world.py: a building is drawn whole by the square its middle is in
CHIMNEY, BOX, DORMER = 0, 1, 2
FROM_M, TO_M = 0.45, 6.0      # this far above the roof
JOIN_M = 0.95                 # points sit ~0.6 m apart
SHIFT_M = 2.5                 # survey and map disagree by up to this much
STACK_L, STACK_W, STACK_H = 3.4, 1.35, 3.6
BOX_L, BOX_W = 14.0, 10.0
TALL_STACK, TALL_BOX = 4.0, 4.2          # foot to top


def above(b: list[dict], x, z, y) -> tuple[np.ndarray, np.ndarray]:
    """Height over the topmost roof below each point (nan: none), and which part that roof is."""
    roof, part = np.full(len(x), -np.inf), np.full(len(x), -1)
    order = np.argsort(x)
    xs = x[order]
    for i, p in enumerate(b):
        v = np.asarray(p["v"], dtype="float64").reshape(-1, 3) / 100
        idx = order[np.searchsorted(xs, v[:, 0].min()):np.searchsorted(xs, v[:, 0].max(), side="right")]
        idx = idx[(z[idx] >= v[:, 2].min()) & (z[idx] <= v[:, 2].max())]
        if not len(idx):
            continue
        r = np.nan_to_num(evaluate_building_roof_y(p, x[idx], z[idx]), nan=-np.inf)
        up = r > roof[idx]
        roof[idx[up]], part[idx[up]] = r[up], i
    return np.where(part >= 0, y - np.where(part >= 0, roof, 0), np.nan), part


def shift(b: list[dict], x, z, y) -> tuple[float, float]:
    """How far the points lie off the roofs, sideways: the offset with most points right on a roof."""
    pick = slice(None, None, max(1, len(x) // 25000))
    x, z, y = x[pick], z[pick], y[pick]

    def fit(dx, dz):
        return float((np.abs(above(b, x - dx, z - dz, y)[0]) < 0.12).sum())

    none = best = (fit(0, 0), 0.0, 0.0)
    for step, span in ((1.0, 2), (0.5, 1), (0.25, 1)):
        _, cx, cz = best
        for i in range(-span, span + 1):
            for j in range(-span, span + 1):
                dx, dz = cx + i * step, cz + j * step
                if (i or j) and math.hypot(dx, dz) <= SHIFT_M:
                    best = max(best, (fit(dx, dz), dx, dz))
    return best[1:] if best[0] > none[0] * 1.02 else (0.0, 0.0)


def groups(x, z, reach=JOIN_M) -> list[np.ndarray]:
    if not len(x):
        return []
    ij = cKDTree(np.c_[x, z]).query_pairs(reach, output_type="ndarray")
    n, lab = connected_components(coo_matrix((np.ones(len(ij)), (ij[:, 0], ij[:, 1])), shape=(len(x), len(x))), directed=False)
    order = np.argsort(lab, kind="stable")
    return np.split(order, np.cumsum(np.bincount(lab, minlength=n))[:-1])


def turn(part: dict) -> float:
    """The way the building faces: its longest wall, 0-90 degrees."""
    r = np.asarray(max(part["w"], key=len), dtype="float64").reshape(-1, 3)[:, :2]
    d = np.roll(r, -1, axis=0) - r
    e = d[np.argmax((d ** 2).sum(1))]
    return math.degrees(math.atan2(e[1], e[0])) % 90


def slope(part: dict) -> float:
    """Mean steepness (rise over run) of the part's roof."""
    v = np.asarray(part["v"], dtype="float64").reshape(-1, 3)
    t = v[np.asarray(part["f"], dtype=int).reshape(-1, 3)]
    n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    flat = np.abs(n[:, 1]).sum()
    return float(np.hypot(n[:, 0], n[:, 2]).sum() / flat) if flat else 0.0


def shape(part: dict, x, z, y, e, pitched: bool) -> list[int] | None:
    """One group of points as a stack or a box, or nothing."""
    deg = int(round(turn(part))) % 90
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    u, v = x * c + z * s, z * c - x * s
    lu, lv = np.ptp(u) + 0.25, np.ptp(v) + 0.25
    mu, mv = (u.min() + u.max()) / 2, (v.min() + v.max()) / 2
    length, width = lu, lv
    if lv > lu:
        length, width, deg = lv, lu, deg + 90
    n, high = len(x), float(e.max())
    # as long as a stack but broad, and no higher than the ridge: a small dormer
    dormer = pitched and n >= 7 and length > 2.2 and width > 1.0 and y.max() < part["ridge"] / 100 + 0.2
    if not dormer and width <= STACK_W and length <= STACK_L and (n >= 3 or (n == 2 and e.min() > 0.8)):
        if not 0.6 < high < STACK_H:
            return None
        kind = CHIMNEY if pitched and part["m"] in ("brick", "concrete", "render", "stone") else BOX
        length, width, top = max(0.7, length), max(0.6, width), float(y.max())
    elif n >= 7 and 1.0 <= width <= BOX_W and length <= BOX_L and n > 1.15 * length * width:
        if np.median(e) < 0.7 or np.percentile(y, 90) - np.percentile(y, 10) > 0.75:
            return None
        kind, top = BOX, float(np.median(y))
    else:
        return None
    mx, mz = mu * c - mv * s, mu * s + mv * c
    # its foot: under the lowest roof it touches, or a metre down where it stands at the edge
    r = math.radians(deg)
    ex, ez = np.array([1, 1, -1, -1, 0]) * length / 2, np.array([1, -1, 1, -1, 0]) * width / 2
    foot = evaluate_building_roof_y(part, mx + ex * math.cos(r) - ez * math.sin(r), mz + ex * math.sin(r) + ez * math.cos(r))
    mid = float((y - e).min())
    hang = int(np.isnan(foot).sum())
    low = min([mid, *foot[~np.isnan(foot)]]) - (0.9 if hang else 0.2)
    if kind == CHIMNEY:
        low = max(low, top - TALL_STACK)
    elif hang or top - low > TALL_BOX:        # it stands beside this roof, not on it: a wing the map lacks
        return None
    row = [kind, *(int(round(q * 100)) for q in (mx, mz)), deg, *(int(round(q * 100)) for q in (length, width, low, top))]
    if kind == BOX and pitched and length * width > 1.6 and part["m"] != "metal":
        # a dormer looks down the slope: the side where the most of it shows
        q = [(math.cos(r) * length / 2, math.sin(r) * length / 2), (-math.sin(r) * width / 2, math.cos(r) * width / 2)]
        q += [(-a, -b) for a, b in q]
        y0 = evaluate_building_roof_y(part, np.array([mx + a for a, _ in q]), np.array([mz + b for _, b in q]))
        if not np.isnan(y0).any() and np.ptp(y0) > 0.4 and top - y0.min() > 0.9:
            f = int(np.argmin(y0))
            row = [DORMER, *row[1:], (row[3] + 90 * f) % 360, int(round(y0[f] * 100))]
    return row


def find(b: list[dict], x, z, y, cls) -> dict[int, list[list[int]]]:
    """What stands on the roofs: part -> rows. Points in the scene's own metres."""
    if not b or not len(x):
        return {}
    keep = y > min(p["eave"] for p in b) / 100 - 1
    x, z, y, cls = x[keep], z[keep], y[keep], cls[keep]
    dx, dz = shift(b, x, z, y)
    x, z = x - dx, z - dz
    e, part = above(b, x, z, y)
    # stacks on a gable end stick out past the outline a little: measure those from the roof just beside them
    out = np.flatnonzero(np.isnan(e))
    if len(out):
        near = np.concatenate([np.asarray(p["v"], dtype="float64").reshape(-1, 3)[:, [0, 2]] / 100 for p in b])
        out = out[cKDTree(near).query(np.c_[x[out], z[out]], distance_upper_bound=6.0)[0] < 6.0]
        for ox, oz in ((0.6, 0), (-0.6, 0), (0, 0.6), (0, -0.6)):
            if not len(out):
                break
            e2, p2 = above(b, x[out] + ox, z[out] + oz, y[out])
            ok = p2 >= 0
            e[out[ok]], part[out[ok]] = e2[ok], p2[ok]
            out = out[~ok]
    leafy = np.isin(cls, (3, 4, 5))
    up = np.flatnonzero((e > FROM_M) & (e < TO_M))
    tree = cKDTree(np.c_[x[leafy], z[leafy]]) if leafy.any() else None
    off = np.flatnonzero(np.isnan(e))
    beyond = cKDTree(np.c_[x[off], z[off], y[off]]) if len(off) else None
    rows: dict[int, list] = defaultdict(list)
    size = [sum(abs(q) for q in areas(p)) for p in b]
    pitch = [slope(p) > 0.25 for p in b]

    def take(idx, again):
        for g in groups(x[idx], z[idx]):
            g = idx[g]
            if len(g) < 2 or leafy[g].mean() > 0.2:
                continue
            if tree is not None and np.mean(tree.query(np.c_[x[g], z[g]], distance_upper_bound=1.0)[0] < 1.0) > 0.5:
                continue
            p = int(np.bincount(part[g]).argmax())
            if b[p]["m"] == "ruin":
                continue
            if beyond is not None and len(set().union(*beyond.query_ball_point(np.c_[x[g], z[g], y[g]], JOIN_M))) > 2:
                continue        # it goes on past the roof: the edge of a wing the map lacks
            r = shape(b[p], x[g], z[g], y[g], e[g], pitch[p])
            if r and (r[0] == CHIMNEY or r[4] * r[5] / 1e4 < 0.4 * size[p]):
                rows[p].append(r)
            elif r is None and again and len(g) > 5:        # a stack on a dormer, or on a roof that fits badly
                take(g[e[g] > np.median(e[g]) + 0.5], False)

    take(up, True)
    return rows


def areas(part: dict) -> np.ndarray:
    v = np.asarray(part["v"], dtype="float64").reshape(-1, 3) / 100
    t = v[np.asarray(part["f"], dtype=int).reshape(-1, 3)][:, :, [0, 2]]
    a, c = t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]
    return (a[:, 0] * c[:, 1] - a[:, 1] * c[:, 0]) / 2


def add(scene: dict, frame: Frame, pts: PointCloud) -> int:
    """Put `o` on the scene's building parts. Returns how many things were found."""
    b = scene.get("b") or []
    for p in b:
        p.pop("o", None)
    good = [p for p in b if len(p.get("v") or []) >= 9 and p.get("f") and p.get("w") and p["w"][0]]
    x, z = frame.to_local(pts.x, pts.y)
    rows = find(good, x, z, pts.z.astype("float64") - frame.ground_min, pts.cls)
    for i, r in rows.items():
        good[i]["o"] = r
    return sum(map(len, rows.values()))


def square_frame(tx: int, ty: int) -> Frame:
    none = np.zeros((1, 1), "float32")
    return Frame((tx + 0.5) * TILE, (ty + 0.5) * TILE, float(TILE), 2.0, 0.0, none, none, none.astype("uint8"))


def reach(f: Path, frame: Frame) -> tuple[float, float, float, float] | None:
    """The BNG box round the file's buildings: they stand whole in the square their middle is in."""
    v = [np.asarray(p["v"], dtype="float64").reshape(-1, 3)[:, [0, 2]] for p in json.loads(f.read_text()).get("b") or [] if p.get("v")]
    if not v:
        return None
    v = np.concatenate(v) / 100
    (x0, z0), (x1, z1) = v.min(0) - 5, v.max(0) + 5
    return frame.cx + x0, frame.cy - z1, frame.cx + x1, frame.cy - z0


def _job(region_key: str, files: dict[str, str], frames: dict[str, Frame]) -> tuple[int, int, dict]:
    from .config import load_region

    done = found = 0
    failed = {}
    also = {k: r for k, f in frames.items() if (r := reach(Path(files[k]), f))}
    for k, pts in iter_spot_points(load_region(region_key), frames, pad_m=PAD_M, also=also):
        f = Path(files[k])
        if pts.src != "laz":        # nothing to measure with: what's there stays
            continue
        try:
            scene = json.loads(f.read_text())
            found += add(scene, frames[k], pts)
            tmp = f.with_name(f".{f.stem}.{os.getpid()}.top")
            tmp.write_text(json.dumps(scene, separators=(",", ":"), allow_nan=False))
            tmp.replace(f)
            done += 1
        except Exception as e:  # one bad square shouldn't stop the rest
            log.exception("%s", k)
            failed[k] = repr(e)
    return done, found, failed


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path, help="the region's published data: DIR holds the scene files of its spots")
    ap.add_argument("--only", default="")
    ap.add_argument("--procs", type=int, default=2)
    a = ap.parse_args(argv)
    want = set(filter(None, a.only.split(",")))
    files = {f.stem: f for f in sorted(a.dir.glob("*-*.json" if a.web else "[0-9]*_*.json")) if not want or f.stem in want}
    if a.web:
        from .scene3d import discover_previews

        frames = {k: Frame.from_preview(s.png, s.preview, s.cx, s.cy) for k, s in discover_previews(a.web).items() if k in files}
    else:
        frames = {k: square_frame(*map(int, k.split("_"))) for k in files}
    blocks = defaultdict(list)
    for k, f in frames.items():
        blocks[int(f.cx // 5000), int(f.cy // 5000), int(f.cy % 5000 // 1700)].append(k)
    done = found = 0
    failed = {}
    with ProcessPoolExecutor(a.procs) as ex:
        jobs = [ex.submit(_job, a.region, {k: str(files[k]) for k in ks}, {k: frames[k] for k in ks}) for ks in blocks.values()]
        for j in as_completed(jobs):
            d, n, bad = j.result()
            done, found = done + d, found + n
            failed.update(bad)
            print(f"{done}/{len(frames)} files, {found} things on roofs, failed {len(failed)}", flush=True)
    print("DONE", done, "failed:", failed, flush=True)


if __name__ == "__main__":
    main()
