"""Garden fences, hedges and low walls from the raw laser points (docs/world-contract.md, "Gardens"). A fence is a single row of points in the
air with nothing beside it; a hedge is two rows close together; a bush, a car or a shed is as wide as it is long and stays what it was.

`python -m spotfinder.fences <region> <dir> [--web <web data dir>] [--procs 2]`: key `gd` in every file. Safe to run again."""

from __future__ import annotations

import argparse
import json
import logging
import os
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from functools import lru_cache
from pathlib import Path

import numpy as np
import shapely
from scipy.spatial import cKDTree

from .laz_points import iter_spot_points
from .rooftops import square_frame
from .scene_frame import Frame

log = logging.getLogger(__name__)
BOARD, BRICK, HEDGE = 0, 1, 2
LOW, HIGH = 0.55, 2.7            # metres above the ground: what may be a fence
HOMES = ("house", "residential", "detached", "semidetached_house", "terrace", "bungalow")
HOME_M = 26.0                    # only this near a home: elsewhere rows of points are parked cars, boats, stacks of goods and undergrowth
HOME_M2, HOME_EAVE = (35.0, 260.0), (2.2, 8.5)      # a building the map has no type for is a home if it is like this, on housing land
OVER_M, OVER = 3.4, 0.6          # so many points this high over a row, for each of its own: it's in a wood
WALL_M = 0.7                     # points this near a building are its own
THIN = (0.38, 0.75, 1.9)         # beside a fence's line: still on it; what must be empty, from here to here (a car's rows are 0.7-1.2 m apart)
ALONE_M = 7.0                    # a shorter one needs both its sides empty, a longer one may have a flower bed or a shed on one of them
GAP_M = 2.3                      # a fence goes on over a gap in the points this long: they are 0.7-1 m apart
SHORT_M = 3.6
PER_M = 0.62                     # points a metre a row must have, at least
EVEN_M = 0.45                    # how much the height of one fence differs
JOIN_M, BACK_M = 2.6, 13.0       # ends this near a house or each other are joined; a garden is no wider
NEAR_M, REACH_M = 8.0, 45.0
KERB_M = 1.6                     # a row that keeps this near the edge of a road is parked cars
LOOSE_M = (9.0, 6.0)              # a low one or a high one that ends at nothing on either side: at least this long
PAD_M = 6.0


def rows(p: np.ndarray, h: np.ndarray, per_m: float) -> list[tuple[np.ndarray, np.ndarray, float, np.ndarray]]:
    """Straight rows among points p (n x 2, metres) of height h: (one end, the other, height, which points)."""
    if len(p) < 4:
        return []
    on_m, from_m, to_m = THIN
    n, tree = len(p), cKDTree(p)
    pair = tree.query_pairs(3.4, output_type="ndarray")
    i, j = np.r_[pair[:, 0], pair[:, 1]], np.r_[pair[:, 1], pair[:, 0]]
    d, level = p[j] - p[i], np.abs(h[j] - h[i]) < EVEN_M
    score, best = np.full(n, -99.0), np.zeros((n, 2))
    for turn in np.arange(0, np.pi, np.pi / 36):
        u = np.array([np.cos(turn), np.sin(turn)])
        off = d @ [-u[1], u[0]]
        far = np.abs(off)
        on = np.bincount(i, level & (far < on_m), n) - 0.02 * np.bincount(i, np.where(far < on_m, far, 0), n)
        beside = (far > from_m) & (far < to_m)
        s = on + 1 - np.minimum(np.bincount(i, beside & (off > 0), n), np.bincount(i, beside & (off < 0), n))
        more = s > score
        score[more], best[more] = s[more], u
    free, out = np.ones(n, bool), []
    for i in np.argsort(-score, kind="stable"):
        if score[i] < 3:
            break
        if not free[i]:
            continue
        # most come to nothing within a few metres: only a row that leaves the near circle is followed all the way
        for far in (NEAR_M, REACH_M):
            near = np.array(tree.query_ball_point(p[i], far))
            q, hq, fq, c, u, mine = p[near], h[near], free[near], p[i], best[i], None
            for _ in range(4):          # along it as far as it goes, then the line through what was found, and again
                e = q - c
                t, off = e @ u, np.abs(e @ np.array([-u[1], u[0]]))
                k = np.flatnonzero(fq & (off < on_m) & (np.abs(hq - h[i]) < 2 * EVEN_M))
                if len(k) < 4:
                    break
                k = k[np.argsort(t[k])]
                cut = np.flatnonzero(np.diff(t[k]) > GAP_M)
                at = np.searchsorted(t[k], (p[i] - c) @ u + 1e-6) - 1
                a = cut[cut < at].max() + 1 if (cut < at).any() else 0
                b = cut[cut >= at].min() + 1 if (cut >= at).any() else len(k)
                if b - a < 4:
                    break
                if mine is not None and len(mine) == b - a and (mine == k[a:b]).all():
                    break
                mine = k[a:b]
                c = q[mine].mean(0)
                w = q[mine] - c
                xx, xy, yy = (w[:, 0] ** 2).sum(), (w[:, 0] * w[:, 1]).sum(), (w[:, 1] ** 2).sum()
                turn = 0.5 * np.arctan2(2 * xy, xx - yy)
                u2 = np.array([np.cos(turn), np.sin(turn)])
                u = u2 if u2 @ u > 0 else -u2
            if mine is None or np.abs(q[mine] - p[i]).max() < (NEAR_M - GAP_M) * 0.7:
                break
        if mine is None:
            continue
        e = q - c
        t, off = e @ u, e @ np.array([-u[1], u[0]])
        t0, t1 = t[mine].min(), t[mine].max()
        long, inside = t1 - t0, (t > t0 - 0.2) & (t < t1 + 0.2)
        left, right = int((inside & (off > from_m) & (off < to_m)).sum()), int((inside & (off < -from_m) & (off > -to_m)).sum())
        few = 0.22 * len(mine)
        if long < SHORT_M or len(mine) < long * per_m or min(left, right) > few or (long < ALONE_M and max(left, right) > few):
            continue
        free[near[inside & (np.abs(off) < on_m * 1.3)]] = False
        out.append((c + u * t0, c + u * t1, float(np.percentile(hq[mine], 80)), near[mine]))
    return out


def _way(r):
    d = r[2] - r[1]
    return d / max(1e-9, np.hypot(*d))


def hedges(got: list) -> list:
    """Two rows side by side, closer than a car is wide: the two edges of one hedge."""
    out, gone = [], set()
    for i, r in enumerate(got):
        if i in gone:
            continue
        u, w = _way(r), np.hypot(*(r[2] - r[1]))
        for j in range(i + 1, len(got)):
            q = got[j]
            if j in gone or abs(_way(q) @ u) < 0.98 or abs(q[3] - r[3]) > 0.6:
                continue
            t = np.sort([(e - r[1]) @ u for e in q[1:3]])
            off = np.mean([(e - r[1]) @ [-u[1], u[0]] for e in q[1:3]])
            both = min(w, t[1]) - max(0, t[0])
            if 0.3 < abs(off) < 1.5 and both > 0.6 * min(w, t[1] - t[0]) and both > 3:
                a, b, m = min(0, t[0]), max(w, t[1]), np.array([-u[1], u[0]]) * off / 2
                r = (HEDGE, r[1] + u * a + m, r[1] + u * b + m, max(r[3], q[3]), np.r_[r[4], q[4]])
                gone.add(j)
                break
        out.append(r)
    return out


def closed(got: list, houses, roads) -> list:
    """Fences that end just short of a house or of each other reach it, and where the gardens of a row end one beside the next, the fence along
    their backs is put in: the laser flew along it and saw little of it."""
    if not got:
        return got
    got = [list(r) for r in got]
    ends = np.array([e for r in got for e in r[1:3]])
    out_way = np.array([w for r in got for w in (-_way(r), _way(r))])
    joined = np.zeros(len(ends), bool)
    # to a house
    reach = shapely.linestrings(np.stack([ends, ends + out_way * JOIN_M], 1))
    for k in np.flatnonzero(shapely.intersects(houses, reach)):
        hit = shapely.get_coordinates(shapely.intersection(reach[k], houses))
        got[k // 2][1 + k % 2] = ends[k] = hit[np.argmin(np.hypot(*(hit - ends[k]).T))]
        joined[k] = True
    # to each other: where the two lines meet, or straight across
    for i, j in sorted(cKDTree(ends).query_pairs(JOIN_M), key=lambda q: np.hypot(*(ends[q[0]] - ends[q[1]]))):
        if joined[i] or joined[j] or i // 2 == j // 2:
            continue
        a, b, u, w = ends[i], ends[j], out_way[i], out_way[j]
        det = u[0] * w[1] - u[1] * w[0]
        m = a + u * ((b - a)[0] * w[1] - (b - a)[1] * w[0]) / det if abs(det) > 0.5 else (a + b) / 2
        if max(np.hypot(*(m - a)), np.hypot(*(m - b))) > JOIN_M:
            continue
        got[i // 2][1 + i % 2] = got[j // 2][1 + j % 2] = ends[i] = ends[j] = m
        joined[i] = joined[j] = True
    # a short piece all by itself is more likely a bench, a bin store or the side of a van
    keep = [i for i, r in enumerate(got) if r[0] == HEDGE or joined[2 * i] or joined[2 * i + 1] or np.hypot(*(r[2] - r[1])) > LOOSE_M[r[0] == BOARD]]
    if not keep:
        return []
    got, ends, out_way, joined = [got[i] for i in keep], *(v.reshape(-1, 2, *v.shape[1:])[keep].reshape(-1, *v.shape[1:]) for v in (ends, out_way, joined))
    # the backs of a row of gardens
    new, taken = [], shapely.linestrings(np.array([r[1:3] for r in got]))
    tree = shapely.STRtree(taken)
    for i, j in sorted(cKDTree(ends).query_pairs(BACK_M), key=lambda q: np.hypot(*(ends[q[0]] - ends[q[1]]))):
        d = ends[j] - ends[i]
        long = np.hypot(*d)
        if joined[i] or joined[j] or i // 2 == j // 2 or long < 3 or out_way[i] @ out_way[j] < 0.94 or abs(out_way[i] @ d) > 0.35 * long or got[i // 2][0] == HEDGE or got[j // 2][0] == HEDGE:
            continue
        line = shapely.linestrings([ends[i], ends[j]])
        if shapely.dwithin(line, houses, 0.8) or (roads is not None and shapely.intersects(line, roads)):
            continue
        cross = [k for k in tree.query(line, predicate="dwithin", distance=0.4) if k not in (i // 2, j // 2)]
        if cross:
            continue
        used = sum(1 for a, b in new if i in (a, b)) > 1 or sum(1 for a, b in new if j in (a, b)) > 1
        if not used:
            new.append((i, j))
    return [tuple(r) for r in got] + [(min(got[i // 2][0], got[j // 2][0]), ends[i], ends[j], (got[i // 2][3] + got[j // 2][3]) / 2, np.zeros(0, int)) for i, j in new]


def low_points(pts, houses, homes, away=None):
    """The points that may belong to a fence, how high they are over the ground right there, and the ones high above (branches)."""
    none = np.zeros((0, 2)), np.zeros(0), np.zeros((0, 2))
    ground = pts.cls == 2
    if ground.sum() < 20 or homes is None:
        return none
    xy = np.column_stack([pts.x, pts.y])
    up = ~ground & (pts.cls != 6)
    up[up] = shapely.dwithin(homes, shapely.points(xy[up]), HOME_M)
    if not up.any():
        return none
    d, k = cKDTree(xy[ground]).query(xy[up], k=4)
    w = 1 / np.maximum(d, 0.2) ** 2
    z = pts.z[ground].astype(float)
    h = pts.z[up] - (z[k] * w).sum(1) / w.sum(1)
    p, ok = xy[up], (h > LOW) & (h < HIGH) & (d[:, 0] < 6)
    high = p[h > OVER_M]
    p, h = p[ok], h[ok]
    q = shapely.points(p)
    ok = ~shapely.dwithin(houses, q, WALL_M)
    if away is not None:          # cars and buses
        ok &= ~shapely.intersects(away, q)
    return p[ok], h[ok], high


def maybe_home(b: dict) -> bool:
    """By its type, or like one: then the land it stands on decides"""
    return b.get("k") in HOMES or (not b.get("k") and b.get("m") in ("brick", "render", "stone") and HOME_EAVE[0] < ((b.get("eave") or 0) - (b.get("base") or 0)) / 100 < HOME_EAVE[1])


def outlines(scene: dict, frame: Frame, housing=None):
    """(all buildings, the homes among them)"""
    g, home = [], []
    for b in scene.get("b") or []:
        for w in b.get("w") or []:
            v = np.asarray(w, float).reshape(-1, 3)[:, :2] / 100
            if len(v) < 3:
                continue
            q = shapely.make_valid(shapely.Polygon(np.column_stack(frame.to_bng(v[:, 0], v[:, 1]))))
            g.append(q)
            like = maybe_home(b) and HOME_M2[0] < q.area < HOME_M2[1]
            if b.get("k") in HOMES or (like and housing is not None and housing.intersects(q.centroid)):
                home.append(q)
    out = []
    for some in (g, home):
        u = shapely.union_all(shapely.buffer(some, 0.05)) if some else None
        if u is not None:
            shapely.prepare(u)
        out.append(u)
    return tuple(out)


def find(scene: dict, frame: Frame, pts, roads=None, housing=None, parks=None) -> tuple[list, np.ndarray, np.ndarray, np.ndarray]:
    houses, homes = outlines(scene, frame, housing)
    away = [g for g in (roads, parks) if g is not None]
    p, h, high = low_points(pts, houses, homes, shapely.union_all(away) if len(away) > 1 else away[0] if away else None)
    x0, y0, x1, y1 = frame.bounds
    area = max(1.0, (x1 - x0 + 2 * PAD_M) * (y1 - y0 + 2 * PAD_M))
    apart = (area / max(1, len(pts))) ** 0.5          # sparser surveys have fewer points a metre
    per_m = min(PER_M, 0.62 / max(apart, 0.3))
    used = np.zeros(len(p), bool)
    got = [(BOARD if r[2] > 1.25 else BRICK, *r) for r in rows(p, h, per_m)]
    if len(high) and got:
        over = shapely.STRtree(shapely.points(high))
        got = [r for r in got if len(over.query(shapely.linestrings([r[1], r[2]]), predicate="dwithin", distance=1.2)) < OVER * len(r[4])]
    for r in got:
        used[r[4]] = True
    if roads is not None and got:
        kerb = shapely.buffer(shapely.intersection(roads, shapely.box(*frame.bounds).buffer(PAD_M)), KERB_M)
        got = [r for r in got if shapely.intersection(line := shapely.linestrings([r[1], r[2]]), kerb).length < 0.7 * line.length]
    got = closed(hedges(got), houses, roads) if got else []
    return got, p, h, used


@lru_cache(1)
def network(region_key: str):
    """The region's roads and paths on the ground, as wide as they are, the car parks and the housing land: (tree, shapes, which of the four)."""
    from . import roads
    from .config import load_region
    from .sources import overture

    region = load_region(region_key)
    net = roads.load(region)
    net = net[~net["deck"].astype(bool)]
    park = (net["kind"] == roads.PARK).to_numpy()
    shapes = np.where(park, net.geometry.values, shapely.buffer(net.geometry.values, net["width"].to_numpy(float) / 2 + 0.2))
    sort = np.where(park, 3, np.where(net["kind"].isin((roads.MAJOR, roads.MINOR, roads.SERVICE, roads.RAIL)), 0, 1))
    land = overture.load_layer(region, "land_use")
    land = shapely.make_valid(land.geometry.values[(land["class"] == "residential").to_numpy()])
    shapes, sort = np.concatenate([shapes, land]), np.concatenate([sort, np.full(len(land), 2)])
    return shapely.STRtree(shapes), shapes, sort


def around(region_key: str, frame: Frame):
    """What `add` wants to know: roads, paths, housing land, car parks"""
    tree, shapes, sort = network(region_key)
    k, out = tree.query(shapely.box(*frame.bounds).buffer(PAD_M + 2)), []
    for c in range(4):
        g = shapely.union_all(shapes[k[sort[k] == c]]) if (sort[k] == c).any() else None
        if g is not None:
            shapely.prepare(g)
        out.append(g)
    return out


def add(scene: dict, frame: Frame, pts, roads=None, paths=None, housing=None, parks=None) -> int:
    """Puts the fences into a scene: key `gd`, [kind, height cm, x, z, x, z in dm]. How many."""
    scene.pop("gd", None)
    got = find(scene, frame, pts, roads, housing, parks)[0]
    known = []
    for b in scene.get("bar") or []:
        p = np.asarray(b["p"], float).reshape(-1, 2) / 100
        if len(p) > 1:
            known.append(shapely.buffer(shapely.linestrings(np.column_stack(frame.to_bng(p[:, 0], p[:, 1]))), 1.5))
    # not where the map has a wall, nor across a road or a path, nor past the edge: the next square has the rest
    away = [g for g in (shapely.union_all(known) if known else None, roads, paths) if g is not None]
    box, out = shapely.box(*frame.bounds), []
    for kind, a, b, high, _ in got:
        line = shapely.intersection(shapely.linestrings([a, b]), box)
        for g in away:
            line = shapely.difference(line, g)
        for part in shapely.get_parts(line):
            if part.geom_type != "LineString" or part.length < 1:
                continue
            p = shapely.get_coordinates(part)[[0, -1]]
            x, z = frame.to_local(p[:, 0], p[:, 1])
            out.append([kind, int(round(100 * min(high, 2.6))), *(int(round(10 * float(v))) for v in (x[0], z[0], x[1], z[1]))])
    if out:
        scene["gd"] = out
    return len(out)


def _job(region_key: str, files: dict[str, str], frames: dict[str, Frame], laz: str | None) -> tuple[int, int, dict]:
    from .config import load_region

    done = found = 0
    failed = {}
    for k in list(frames):          # no home, no garden: nothing to read the points for
        f = Path(files[k])
        scene = json.loads(f.read_text())
        if "gd" not in scene and not any(maybe_home(b) for b in scene.get("b") or []):
            frames.pop(k)
            done += 1
    if not frames:
        return done, found, failed
    for k, pts in iter_spot_points(load_region(region_key), frames, pad_m=PAD_M, **({"laz_root": laz} if laz else {})):
        f = Path(files[k])
        if pts.src != "laz":
            continue
        try:
            raw = f.read_text()
            scene = json.loads(raw)
            had = scene.get("gd")
            found += add(scene, frames[k], pts, *around(region_key, frames[k]))
            done += 1
            if had == scene.get("gd"):
                continue
            tmp = f.with_name(f".{f.stem}.{os.getpid()}.gd")
            tmp.write_text(json.dumps(scene, separators=(",", ":"), allow_nan=False))
            os.replace(tmp, f)          # never into the old file: folders share them
        except Exception as e:  # one bad square shouldn't stop the rest
            log.exception("%s", k)
            failed[k] = repr(e)
    return done, found, failed


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path, help="the region's published data: DIR holds the scene files of its spots")
    ap.add_argument("--laz", default=os.environ.get("SPOTFINDER_LAZ"), help="folder with the laser tiles")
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
        jobs = [ex.submit(_job, a.region, {k: str(files[k]) for k in ks}, {k: frames[k] for k in ks}, a.laz) for ks in blocks.values()]
        for j in as_completed(jobs):
            d, n, bad = j.result()
            done, found = done + d, found + n
            failed.update(bad)
            print(f"{done}/{len(frames)} files, {found} fences, failed {len(failed)}", flush=True)
    print("DONE", done, "failed:", failed, flush=True)


if __name__ == "__main__":
    main()
