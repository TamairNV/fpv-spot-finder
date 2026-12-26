"""Roads go up onto bridges without a step (docs/world-contract.md, "Ramps"). A deck's height is measured, the ground beside it comes from a
coarser model, so nearly every deck began with a kerb of 25 cm to 2 m across the road. In life there's an embankment: here it's one more
piece of deck (kind `deck`, `ramp: 1`), as wide as the bridge, from the height of the deck down to the ground. And where a bridge was built
from two pieces with a crack between them, it is closed: one could look down past the sides of both.

`python -m spotfinder.ramps <region> <squares> [--scenes <spots' files> --web <web data dir>] [--write]`; without --write it only counts.
All of a region at once, from its finished squares. The very last step that touches bridges; safe to run again."""

from __future__ import annotations

import argparse
import json
import os
from collections import Counter
from pathlib import Path

import numpy as np
import shapely

from .borders import faces_in

TILE = 320
LEAST, MOST = 0.12, 3.0          # metres: smaller steps don't show, higher ones aren't the end of a bridge
SLOPE, STEEPEST = 0.06, 0.2
SHORT, LONG = 3.0, 30.0          # metres
INTO = 4.0                       # it begins this far under the deck, whose end is rarely square to the road
UNDER = 0.03                     # ... and this much below its top
SIDE = 12.0                      # a bridge is looked for this far to each side of the road
NEXT = 13.0                      # a hole in a deck shorter than this is only in the model (CRACK in sim/deckroads.js)
CRACK = 1.0                      # half as wide as the widest one that is closed
LEVEL = 0.6                      # two pieces of one bridge meet within this
SUNK = 0.25                      # its foot ends in the ground, whichever ground the page has there


class Tops:
    """Loose triangles seen from above: how high the highest one is at a place."""

    def __init__(self, tri: np.ndarray):          # n x 3 x (x, y, height)
        u, w = tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]
        n = np.cross(u, w)
        self.t = tri[np.abs(n[:, 2]) > 0.6 * np.maximum(np.linalg.norm(n, axis=1), 1e-9)] if len(tri) else tri
        self.tree = shapely.STRtree(shapely.polygons(self.t[:, :, :2])) if len(self.t) else None

    def at(self, xy: np.ndarray) -> np.ndarray:
        out = np.full(len(xy), np.nan)
        if self.tree is None or not len(xy):
            return out
        i, k = self.tree.query(shapely.points(xy), predicate="intersects")
        a, b, c, p = self.t[k, 0], self.t[k, 1], self.t[k, 2], xy[i]
        d = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])
        ok = np.abs(d) > 1e-9
        i, a, b, c, p, d = i[ok], a[ok], b[ok], c[ok], p[ok], d[ok]
        u = ((p[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (p[:, 1] - a[:, 1])) / d
        w = ((b[:, 0] - a[:, 0]) * (p[:, 1] - a[:, 1]) - (p[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])) / d
        np.fmax.at(out, i, a[:, 2] + u * (b[:, 2] - a[:, 2]) + w * (c[:, 2] - a[:, 2]))
        return out


class Ground:
    """The squares' own ground, in metres above the sea; NaN where there's no square."""

    def __init__(self):
        self.g: dict[tuple[int, int], np.ndarray] = {}

    def add(self, tx: int, ty: int, g) -> None:
        n = round(len(g) ** 0.5)
        self.g[tx, ty] = np.asarray(g, "float32").reshape(n, n) / 100

    def at(self, xy: np.ndarray) -> np.ndarray:
        out = np.full(len(xy), np.nan)
        key = np.floor(xy / TILE).astype(int)
        for k in {tuple(q) for q in key}:
            if k not in self.g:
                continue
            on = (key == k).all(1)
            g, n = self.g[k], len(self.g[k]) - 1
            u, v = (xy[on, 0] / TILE - k[0]) * n, (1 - (xy[on, 1] / TILE - k[1])) * n          # rows from the north
            j, i = np.clip(np.floor(u).astype(int), 0, n - 1), np.clip(np.floor(v).astype(int), 0, n - 1)
            u, v = u - j, v - i
            out[on] = (g[i, j] * (1 - u) + g[i, j + 1] * u) * (1 - v) + (g[i + 1, j] * (1 - u) + g[i + 1, j + 1] * u) * v
        return out


def triangles(part: dict, cx: float, cy: float, zero: float = 0.0) -> np.ndarray:
    v = np.asarray(part["v"], float).reshape(-1, 3) / 100
    return np.column_stack([v[:, 0] + cx, cy - v[:, 2], v[:, 1] + zero])[np.asarray(part["f"], int).reshape(-1, 3)]


def onwards(line, ends: dict, seen=()) -> np.ndarray:
    """A road's corners, and those of the ones that carry straight on from its end, for as far as a ramp may reach."""
    c, used = shapely.get_coordinates(line), set(seen)
    while shapely.length(shapely.linestrings(c)) - shapely.length(line) < LONG + 5:
        d = c[-1] - c[-2]
        d = d / max(1e-9, np.hypot(*d))
        best = None
        for k, q in ends.get(tuple(np.round(c[-1]).astype(int)), []):
            e = q[1] - q[0]
            cos = float(d @ e) / max(1e-9, np.hypot(*e))
            if k not in used and cos > 0.8 and np.hypot(*(q[0] - c[-1])) < 1.5 and (best is None or cos > best[0]):
                best = (cos, k, q)
        if best is None:
            break
        used.add(best[1])
        c = np.vstack([c, best[2][1:]])
    return c


def along(c: np.ndarray, step: float) -> tuple[np.ndarray, np.ndarray]:
    """Points every step metres, and the way the road runs at each."""
    line = shapely.linestrings(c)
    at = np.arange(0.0, shapely.length(line), step)
    p, q = (shapely.get_coordinates(shapely.line_interpolate_point(line, np.maximum(0, at + d))) for d in (-0.5, 0.5))
    d = q - p
    return shapely.get_coordinates(shapely.line_interpolate_point(line, at)), d / np.maximum(np.hypot(*d.T), 1e-9)[:, None]


def _strip(p: np.ndarray, d: np.ndarray, wide) -> object:
    """The ground a road covers, wide[0] to its left and wide[1] to its right. Piece by piece: in a sharp bend the edges cross."""
    n = np.column_stack([d[:, 1], -d[:, 0]])
    a, b = p - wide[0] * n, p + wide[1] * n
    if len(p) < 2:
        return shapely.Polygon()
    return shapely.union_all(shapely.convex_hull(shapely.multipoints(np.stack([a[:-1], b[:-1], b[1:], a[1:]], 1))))


def ramp(c: np.ndarray, width: float, was: float, decks: Tops, ground: Ground, others, why: Counter) -> list:
    """Ramps where a road (corners c, its own part `was` metres long) comes off a deck, going its way: (strip, corners n x 2 x 3)."""
    STEP = 0.5
    p, d = along(c, STEP)
    top, g, out = decks.at(p), ground.at(p), []
    on = ~np.isnan(top)
    for k in np.flatnonzero(on[:-1] & ~on[1:]):
        if k * STEP > was + 0.5 or on[k + 1:k + 1 + int(NEXT / STEP)].any() or k < 2:
            continue
        rise = top[k] - g[min(len(g) - 1, k + 2)]
        if not LEAST < rise:
            continue
        a = k
        while a > 0 and on[a - 1]:
            a -= 1
        if np.isnan(rise) or rise > MOST or (k - a) * STEP < 3:          # a deck that the road only passes the corner of, or under
            why["too high" if rise > MOST else "beside it"] += 1
            continue
        # how wide the deck is here
        i = max(a, k - 2)
        wide = width_at(decks, p[i], d[k], top[i], width / 2 + 0.3)
        # down to where another road or a railway comes in
        far = min(LONG, max(4.0, rise / SLOPE), (len(p) - 1 - k) * STEP)
        strip = lambda l: _strip(p[k:k + 1 + int(l / STEP)], d[k:k + 1 + int(l / STEP)], wide)
        mine = shapely.linestrings(p[max(0, k - 6):k + 2 + int(far / STEP)]) if far >= 1 else None
        if mine is None:
            why["road ends"] += 1
            continue
        for line, w in others(strip(far)):
            near = shapely.intersection(line, shapely.buffer(mine, max(wide) + w))
            q = shapely.get_coordinates(near)
            if len(q) < 2:
                continue
            e, m = q[-1] - q[0], p[min(len(p) - 1, k + int(far / STEP / 2))] - p[k]
            if abs(e @ m) > 0.9 * np.hypot(*e) * np.hypot(*m):          # runs along: it goes over the same bridge, or beside it
                continue
            hit = shapely.intersection(strip(far), shapely.buffer(line, w / 2 + 0.5))
            if not hit.is_empty:
                x = shapely.get_coordinates(hit)
                far = min(far, float(((x - p[k]) @ d[k]).min()) - 0.3)
                if far < SHORT:
                    break
        if far < SHORT or rise / far > STEEPEST:
            why["no room"] += 1
            continue
        b = k + int(far / STEP)
        while a < k and ((k - a) * STEP > INTO or not top[a] - g[a] < MOST + 0.5):
            a += 1
        rows, end = [], []
        for s, w in ((-1, wide[0]), (1, wide[1])):
            q = p + s * w * np.column_stack([d[:, 1], -d[:, 0]])
            h, f = decks.at(q[a:k + 1]), ground.at(q[k:b + 1])
            h = np.where(np.isnan(h) | (np.abs(h - top[a:k + 1]) > 0.4), top[a:k + 1], h) - UNDER          # not up a parapet
            end.append((q, h, np.where(np.isnan(f), g[k:b + 1], f)))
        for q, h, f in end:
            t = np.arange(1, b - k + 1) / (b - k)
            slope = h[-1] + (f[-1] + 0.02 - h[-1]) * t
            # on ground that lies higher it isn't seen; the last metre goes into the ground
            y = np.concatenate([h, slope, [f[-1] - SUNK]])
            last = q[b] + (q[b] - q[b - 1]) * 2
            rows.append(np.column_stack([np.vstack([q[a:b + 1], last]), y]))
        v = np.stack(rows, 1)
        keep = np.unique(np.r_[0:len(v):4, k - a, len(v) - 2, len(v) - 1])
        out.append((strip(far), v[keep]))
    return out


def width_at(decks: Tops, p, d, top: float, least: float) -> list[float]:
    """How far the deck reaches to the left and the right of a road there."""
    n, wide = np.array([d[1], -d[0]]), []
    for s in (-1, 1):
        t = decks.at(p + s * np.arange(0.5, SIDE + 0.1, 0.5)[:, None] * n)
        far = np.flatnonzero(np.isnan(t) | (np.abs(t - top) > 0.4))
        wide.append(max(least, 0.5 * (far[0] if len(far) else len(t)) - 0.1))
    return wide


def plates(roads, decks: Tops) -> list[tuple[np.ndarray, np.ndarray]]:
    """The cracks in the decks that a road crosses, as flat pieces: what closing them adds, no more, so nothing sticks out past a parapet."""
    if decks.tree is None:
        return []
    out, tris = [], decks.tree.geometries
    lines = shapely.STRtree(roads)
    whole = shapely.union_all(shapely.buffer(tris, 0.01, quad_segs=1))
    parts = shapely.get_parts(whole)
    tree = shapely.STRtree(parts)
    left = set(range(len(parts)))
    while left:
        group, todo = set(), [left.pop()]
        while todo:
            k = todo.pop()
            group.add(k)
            new = {int(q) for q in tree.query(parts[k], predicate="dwithin", distance=2 * CRACK)} & left
            left -= new
            todo += new
        u = shapely.union_all(parts[sorted(group)])
        closed = shapely.buffer(shapely.buffer(u, CRACK, join_style="mitre"), -CRACK, join_style="mitre")
        for c in shapely.get_parts(shapely.difference(closed, u)):
            if c.geom_type != "Polygon" or c.area < 0.02 or not len(lines.query(c, predicate="intersects")):
                continue
            t = shapely.get_parts(shapely.constrained_delaunay_triangles(shapely.make_valid(shapely.simplify(shapely.buffer(c, 0.03, join_style="mitre"), 0.02))))
            if not len(t):
                continue
            v, f = np.unique(np.round(np.concatenate([shapely.get_coordinates(q)[:3] for q in t]), 3), axis=0, return_inverse=True)
            y = beside(decks, v)
            if np.isnan(y).any() or np.ptp(y) > LEVEL + 0.06 * max(np.ptp(v, 0)):
                continue
            out.append((np.column_stack([v, y + 0.01]), f.reshape(-1, 3)))
    return out


def beside(decks: Tops, xy: np.ndarray) -> np.ndarray:
    """How high the deck is right beside a place: the closest piece within half a metre, the higher of two."""
    out = np.full(len(xy), np.nan)
    for i, p in enumerate(shapely.points(xy)):
        k = decks.tree.query(p, predicate="dwithin", distance=0.5)
        if not len(k):
            continue
        d = shapely.distance(decks.tree.geometries[k], p)
        k = k[d < d.min() + 0.05]
        q = shapely.get_coordinates(shapely.line_interpolate_point(shapely.shortest_line(decks.tree.geometries[k], p), 0))
        a, b, c = (decks.t[k, j] for j in range(3))
        det = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])
        ok = np.abs(det) > 1e-6
        if not ok.any():
            continue
        q, a, b, c, det = q[ok], a[ok], b[ok], c[ok], det[ok]
        u = ((q[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (q[:, 1] - a[:, 1])) / det
        w = ((b[:, 0] - a[:, 0]) * (q[:, 1] - a[:, 1]) - (q[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])) / det
        out[i] = (a[:, 2] + u * (b[:, 2] - a[:, 2]) + w * (c[:, 2] - a[:, 2])).max()
    return out


def mesh(v: np.ndarray, ground: Ground) -> tuple[np.ndarray, np.ndarray]:
    """The top, and walls down into the ground at its sides and its foot."""
    n = len(v)
    q = v.reshape(-1, 3)
    low = q.copy()
    g = ground.at(q[:, :2])
    low[:, 2] = np.minimum(q[:, 2] - 0.1, np.where(np.isnan(g), q[:, 2] - 1, g) - 0.4)
    f = []
    for i in range(n - 1):
        a, b, c, d = 2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 3          # left, right, and the next two
        A, B, C, D = (k + 2 * n for k in (a, b, c, d))
        f += [(a, b, d), (a, d, c), (a, C, A), (a, c, C), (b, B, D), (b, D, d)]
    return np.vstack([q, low]), np.array(f)


def put(scene: dict, meshes, cx: float, cy: float, zero: float) -> int:
    """Into one file, in place of those it had. How many pieces it has now, -1 if nothing changed."""
    half = scene["size"] // 2
    was = scene.get("br") or []
    got = []
    for v, f in meshes:
        q = np.round(np.column_stack([v[:, 0] - cx, v[:, 2] - zero, cy - v[:, 1]]) * 100).astype("int64")
        # looked at from above a face goes round the way three.js wants it
        t = q[f]
        up = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])[:, 1]
        f = np.where((up < 0)[:, None], f[:, ::-1], f)
        if part := faces_in({"k": "deck", "ramp": 1, "v": q.ravel().tolist(), "f": f.ravel().tolist()}, (-half, -half, half, half)):
            got.append(part)
    new = [b for b in was if not b.get("ramp")] + got
    if new == was:
        return -1
    if new:
        scene["br"] = new
    else:
        scene.pop("br", None)
    return len(got)


def region_ramps(net, decks: Tops, ground: Ground, why: Counter) -> list:
    geo, own = shapely.get_parts(net.geometry.values, return_index=True)
    line = shapely.get_type_id(geo) == 1
    geo, own = geo[line], own[line]
    kind, width = net["kind"].to_numpy()[own], net["width"].to_numpy(float)[own]
    tree = shapely.STRtree(geo)
    ends: dict = {}
    for k, l in enumerate(geo):
        if kind[k] > 2:
            continue
        c = shapely.get_coordinates(l)
        for q in (c, c[::-1]):
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    ends.setdefault((int(round(q[0][0])) + dx, int(round(q[0][1])) + dy), []).append((k, q))
    near = np.unique(decks.tree.query(geo, predicate="dwithin", distance=1.0)[0]) if decks.tree is not None else []
    made = []
    for k in sorted((k for k in near if kind[k] <= 2), key=lambda k: (kind[k], -width[k])):
        c = shapely.get_coordinates(geo[k])
        for q in (c, c[::-1]):
            l = shapely.linestrings(q)
            others = lambda s, k=k: [(geo[j], width[j]) for j in tree.query(shapely.buffer(s, 6)) if j != k and kind[j] in (0, 1, 2, 5) and shapely.distance(geo[j], s) < width[j] / 2 + 0.5]
            for strip, v in ramp(onwards(l, ends, (k,)), width[k], shapely.length(l), decks, ground, others, why):
                foot = shapely.buffer(shapely.linestrings(v[:, :, :2].mean(1)), 1.5)
                if any(shapely.intersection(foot, s).area > 0.3 * foot.area for s, _ in made if shapely.dwithin(s, foot, 1)):
                    why["another road's"] += 1
                    continue
                made.append((strip, v))
    lids = plates(geo[kind <= 2], decks)
    why["cracks closed"] = len(lids)
    return [mesh(v, ground) for _, v in made] + lids


def main(argv=None) -> None:
    from . import roads
    from .config import load_region
    from .scene3d import discover_previews

    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--scenes", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    if a.scenes and not a.web:
        ap.error("--scenes needs --web: the spots' centres and ground are there")
    ground, tris, has = Ground(), [], set()
    files = {f: tuple(map(int, f.stem.split("_"))) for f in sorted(a.dir.glob("[0-9]*_*.json"))}
    for f, (tx, ty) in files.items():
        s = json.loads(f.read_text())
        ground.add(tx, ty, s["g"])
        for b in s.get("br") or []:
            if b.get("ramp"):
                has.add(f)
            elif b["k"] == "deck":
                tris.append(triangles(b, (tx + 0.5) * TILE, (ty + 0.5) * TILE))
    why: Counter = Counter()
    meshes = region_ramps(roads.load(load_region(a.region)), Tops(np.concatenate(tris) if tris else np.zeros((0, 3, 3))), ground, why)
    boxes = shapely.STRtree([shapely.box(*v[:, :2].min(0), *v[:, :2].max(0)) for v, _ in meshes])
    print(f"{a.region}: {len(meshes)} pieces; {dict(why)}")
    places = [(f, (tx + 0.5) * TILE, (ty + 0.5) * TILE, 0.0, TILE / 2) for f, (tx, ty) in files.items()]
    if a.scenes:
        from .scene_frame import Frame
        for k, p in discover_previews(a.web).items():
            if (a.scenes / f"{k}.json").exists():
                fr = Frame.from_preview(p.png, p.preview, p.cx, p.cy)
                places.append((a.scenes / f"{k}.json", fr.cx, fr.cy, fr.ground_min, fr.half))
    changed = 0
    for f, cx, cy, zero, half in places:
        near = sorted(boxes.query(shapely.box(cx - half, cy - half, cx + half, cy + half)))
        if not near and f not in has and f in files:
            continue
        raw = f.read_text()
        if not near and '"ramp"' not in raw:
            continue
        s = json.loads(raw)
        if put(s, [meshes[i] for i in near], cx, cy, zero) < 0:
            continue
        changed += 1
        if a.write:
            tmp = f.with_name(f".{f.stem}.{os.getpid()}.rp")
            tmp.write_text(json.dumps(s, separators=(",", ":")))
            os.replace(tmp, f)
    print(f"{changed} files{'' if a.write else ' would change'}")


if __name__ == "__main__":
    main()
