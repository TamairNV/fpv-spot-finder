"""Buildings that reach over their square's border are shared out: every square gets the piece that stands in it.

`world.py` builds a building whole, in the square its middle is in. This is the LAST step (after nottrees, roads and
rooftops): it reads the squares as built and writes the ones to publish, `python -m spotfinder.borders <built> <out>`.
Keep <built>: a square rebuilt later goes in there, and this runs again. Squares it doesn't change are hard links.

Pieces carry `s`: [x, z, height], the seed the whole building's walls are coloured by, so that they all match."""

from __future__ import annotations

import argparse
import json
import math
import os
from collections import defaultdict
from pathlib import Path

import numpy as np
import shapely

HALF = 16000            # cm
SLIVER_CM2 = 5000       # 0.5 m2: a building that reaches out by less than this isn't cut
CRUMB_CM2 = 100


def anchors(b: list[dict]) -> list[list[int]]:
    """What the page seeds each part's colours with (buildingAnchors in scene3d.js): parts that touch share one."""
    out, box, last, at = [], None, None, None
    for p in b:
        if p.get("s"):          # named already (nothouses.extensions)
            box = None
            out.append(p["s"])
            continue
        v = np.asarray(p["v"], dtype="int64").reshape(-1, 3)[:, [0, 2]]
        lo, hi = v.min(0), v.max(0)
        same = box is not None and p.get("m") == last.get("m") and p.get("k") == last.get("k") and (lo < box[1] + 30).all() and (hi > box[0] - 30).all()
        if same:
            box = [np.minimum(lo, box[0]), np.maximum(hi, box[1])]
        else:
            box = [lo, hi]
            r = np.asarray(p["w"][0] if p.get("w") and len(p["w"][0]) >= 9 else [], dtype="float64").reshape(-1, 3)
            at = [*(round(float(q)) for q in (r[:, :2].mean(0) if len(r) else v.mean(0))), 0]
        at[2] = max(at[2], p["eave"] - p["base"])
        last = p
        out.append(at)
    return [p.get("s") or a for p, a in zip(b, towers(b, [list(a) for a in out]))]          # a given name stays, next to a tower too


TOWER_CM, CORNER_CM2 = 2000, 600000


def towers(b: list[dict], out: list[list[int]]) -> list[list[int]]:
    """towers() in scene3d.js, rule for rule: tall parts that touch are one building, whatever their order, with the small ones on them"""
    tall = [k for k, p in enumerate(b) if p["eave"] - p["base"] > TOWER_CM]
    if len(tall) < 2:
        return out
    xz = [np.asarray(p["v"], dtype="int64").reshape(-1, 3)[:, [0, 2]] for p in b]
    lo, hi = np.array([v.min(0) for v in xz]), np.array([v.max(0) for v in xz])
    area = (hi - lo).prod(1)
    kind = np.array([hash((p.get("m"), p.get("k") or "")) for p in b])
    near = lambda k, q: (kind[q] == kind[k]) & (lo[q] < hi[k] + 30).all(1) & (hi[q] > lo[k] - 30).all(1)  # noqa: E731
    top = {k: k for k in tall}

    def root(k):
        while top[k] != k:
            k = top[k]
        return k
    t = np.array(tall)
    for i, p in enumerate(tall):
        for q in t[:i][near(p, t[:i])] if i else ():
            r, s = root(p), root(int(q))
            if r != s:
                if area[r] > area[s] or (area[r] == area[s] and r < s):
                    top[s] = r
                else:
                    top[r] = s
    groups = {}
    for k in tall:
        groups.setdefault(root(k), []).append(k)
    at, one = {}, {}
    for r, ks in groups.items():
        if len(ks) < 2:
            continue
        w = np.asarray(b[r]["w"][0] if b[r].get("w") and len(b[r]["w"][0]) >= 9 else [], dtype="float64").reshape(-1, 3)
        at[r] = [*(round(float(q)) for q in (w[:, :2].mean(0) if len(w) else xz[r].mean(0))), max(b[k]["eave"] - b[k]["base"] for k in ks)]
        one.update({k: r for k in ks})
    big = np.array([k for k in tall if k in one], dtype=int)
    for k in range(len(b)):
        if k in one:
            out[k] = list(at[one[k]])
        elif k not in top and area[k] <= CORNER_CM2 and len(big):
            on = big[near(k, big)]
            if len(on):
                out[k] = list(at[one[int(on[0])]])
    return out


def clip(poly: np.ndarray, box) -> np.ndarray:
    """A flat convex polygon (x, y, z rows) cut to box (x0, z0, x1, z1)."""
    for axis, at, sign in ((0, box[0], 1), (0, box[2], -1), (2, box[1], 1), (2, box[3], -1)):
        if not len(poly):
            break
        d = (poly[:, axis] - at) * sign
        out = []
        for i in range(len(poly)):
            j = (i + 1) % len(poly)
            if d[i] >= 0:
                out.append(poly[i])
            if (d[i] > 0 > d[j]) or (d[i] < 0 < d[j]):
                q = poly[i] + (poly[j] - poly[i]) * (d[i] / (d[i] - d[j]))
                q[axis] = at
                out.append(q)
        poly = np.asarray(out, dtype="float64").reshape(-1, 3)
    return poly


def height_on(rings: list[np.ndarray], x: float, z: float) -> float:
    """Top of the wall at a place on the outline."""
    best, y = math.inf, 0.0
    for r in rings:
        a, b = r, np.roll(r, -1, axis=0)
        d = b[:, :2] - a[:, :2]
        t = np.clip(((np.array([x, z]) - a[:, :2]) * d).sum(1) / np.maximum((d * d).sum(1), 1e-9), 0, 1)
        off = np.hypot(*(a[:, :2] + d * t[:, None] - [x, z]).T)
        i = int(off.argmin())
        if off[i] < best:
            best, y = float(off[i]), float(a[i, 2] + (b[i, 2] - a[i, 2]) * t[i])
    return y


def piece(part: dict, box) -> list[dict]:
    """What of a building part stands in the box, in the same axes: a part for each stretch of it."""
    rings = [np.asarray(r, dtype="float64").reshape(-1, 3) for r in part["w"] if len(r) >= 9]
    if not rings:
        return []
    whole = shapely.make_valid(shapely.Polygon(rings[0][:, :2], [r[:, :2] for r in rings[1:]]))
    left = shapely.get_parts(shapely.set_precision(whole.intersection(shapely.box(*box)), 1.0))
    left = [q for q in left if q.geom_type == "Polygon" and q.area >= CRUMB_CM2]
    if not left:
        return []
    ccw = shapely.is_ccw(shapely.LinearRing(rings[0][:, :2]))
    v = np.asarray(part["v"], dtype="float64").reshape(-1, 3)
    faces = [t for t in (clip(v[f], box) for f in np.asarray(part["f"], dtype=int).reshape(-1, 3)) if len(t) >= 3]
    mid = shapely.points([t[:, [0, 2]].mean(0) for t in faces]) if faces else []
    tree, home = shapely.STRtree(left), defaultdict(list)
    for t, i in zip(faces, tree.nearest(mid) if faces else []):
        home[int(i)].append(t)
    tops = defaultdict(list)
    for o in part.get("o") or []:
        if box[0] <= o[1] < box[2] and box[1] <= o[2] < box[3]:
            tops[int(tree.nearest(shapely.Point(o[1], o[2])))].append(o)
    out = []
    for i, q in enumerate(left):
        at, vs, fs = {}, [], []
        for t in home[i]:
            k = []
            for p in np.round(t).astype("int64").tolist():
                if tuple(p) not in at:
                    at[tuple(p)] = len(vs)
                    vs.append(p)
                k.append(at[tuple(p)])
            for a, b in zip(k[1:], k[2:]):
                if len({k[0], a, b}) == 3:
                    fs += [k[0], a, b]
        if not fs:
            continue
        w = []
        for n, r in enumerate((q.exterior, *q.interiors)):
            c = np.asarray(r.coords)[:-1]
            if bool(shapely.is_ccw(r)) != (ccw if n == 0 else not ccw):
                c = c[::-1]
            w.append([int(e) for x, z in c for e in (round(x), round(z), round(height_on(rings, x, z)))])
        new = {**part, "v": [e for p in vs for e in p], "f": fs, "w": w}
        new.pop("o", None)
        if tops[i]:
            new["o"] = tops[i]
        out.append(new)
    return out


def faces_in(part: dict, box) -> dict | None:
    """The same for a loose mesh (`br`): its faces, cut to the box."""
    v = np.asarray(part["v"], dtype="float64").reshape(-1, 3)
    at, vs, fs = {}, [], []
    tri = np.asarray(part["f"], dtype=int).reshape(-1, 3)
    lo, hi = v[tri].min(1), v[tri].max(1)
    for f in tri[(hi[:, 0] >= box[0]) & (lo[:, 0] <= box[2]) & (hi[:, 2] >= box[1]) & (lo[:, 2] <= box[3])]:
        k = []
        for p in np.round(clip(v[f], box)).astype("int64").tolist():
            if tuple(p) not in at:
                at[tuple(p)] = len(vs)
                vs.append(p)
            k.append(at[tuple(p)])
        for a, b in zip(k[1:], k[2:]):
            if len({k[0], a, b}) == 3:
                fs += [k[0], a, b]
    return {**part, "v": [e for p in vs for e in p], "f": fs} if fs else None


def moved(part: dict, dx: int, dz: int) -> dict:
    v, out = np.asarray(part["v"], dtype="int64").reshape(-1, 3) + [dx, 0, dz], dict(part)
    out["v"] = v.ravel().tolist()
    if "w" in part:
        out["w"] = [(np.asarray(r, dtype="int64").reshape(-1, 3) + [dx, dz, 0]).ravel().tolist() for r in part["w"]]
    if part.get("o"):
        out["o"] = [[o[0], o[1] + dx, o[2] + dz, *o[3:]] for o in part["o"]]
    return out


def beyond(part: dict) -> float:
    """How much of its roof reaches out of the square, cm2."""
    v = np.asarray(part["v"], dtype="float64").reshape(-1, 3)
    out = 0.0
    for t in v[np.asarray(part["f"], dtype=int).reshape(-1, 3)]:
        if (np.abs(t[:, [0, 2]]) > HALF).any():
            for q, sign in ((t, 1), (clip(t, (-HALF, -HALF, HALF, HALF)), -1)):
                x, z = (q[:, 0], q[:, 2]) if len(q) > 2 else (np.zeros(1), np.zeros(1))
                out += sign * abs(np.dot(x, np.roll(z, -1)) - np.dot(z, np.roll(x, -1))) / 2
    return out


def share_loose(br: list[dict]) -> tuple[list[dict], dict[tuple[int, int], list[dict]]]:
    """A stadium's roof and seats, jetties and boats, likewise. (Bridges are cut to their square already.)"""
    stay, go = [], defaultdict(list)
    for p in br:
        v = np.asarray(p["v"], dtype="int64").reshape(-1, 3)[:, [0, 2]]
        if p["k"] not in ("canopy", "seats", "jetty", "hull", "cabin") or (np.abs(v) <= HALF).all():
            stay.append(p)
            continue
        i0, j0 = ((v.min(0) + HALF) // (2 * HALF)).tolist()
        i1, j1 = ((v.max(0) + HALF - 1) // (2 * HALF)).tolist()
        for i in range(i0, i1 + 1):
            for j in range(j0, j1 + 1):
                x, z = i * 2 * HALF, j * 2 * HALF
                q = faces_in(p, (x - HALF, z - HALF, x + HALF, z + HALF))
                if q and (i or j):
                    go[i, -j].append(moved(q, -x, -z))
                elif q:
                    stay.append(q)
    return stay, go


def share(b: list[dict]) -> tuple[list[dict], dict[tuple[int, int], list[dict]]]:
    """A square's buildings -> what stays, and what goes to the squares (east, north) of it."""
    seeds, stay, go = None, [], defaultdict(list)
    for n, p in enumerate(b):
        v = np.asarray(p["v"], dtype="int64").reshape(-1, 3)[:, [0, 2]]
        lo, hi = v.min(0), v.max(0)
        if (np.abs(v) <= HALF).all() or beyond(p) < SLIVER_CM2:
            stay.append(p)
            continue
        seeds = seeds or anchors(b)
        p = {**p, "s": seeds[n], "x": 1}
        i0, j0 = ((lo + HALF) // (2 * HALF)).tolist()
        i1, j1 = ((hi + HALF - 1) // (2 * HALF)).tolist()
        for i in range(i0, i1 + 1):
            for j in range(j0, j1 + 1):
                x, z = i * 2 * HALF, j * 2 * HALF
                got = piece(p, (x - HALF, z - HALF, x + HALF, z + HALF))
                if i or j:
                    go[i, -j] += [moved(q, -x, -z) for q in got]
                else:
                    stay += got
    # the untouched parts of a building that was cut keep its colours too
    if seeds:
        cut = {tuple(p["s"]) for p in (*stay, *(q for g in go.values() for q in g)) if "s" in p}
        same = {id(p): s for p, s in zip(b, seeds)}
        stay = [p if "s" in p or tuple(same[id(p)]) not in cut else {**p, "s": same[id(p)]} for p in stay]
    return stay, go


def main(argv=None) -> None:
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("src", type=Path)
    a.add_argument("out", type=Path)
    a = a.parse_args(argv)
    if a.src.resolve() == a.out.resolve():
        raise SystemExit("the squares as built are needed again: write somewhere else")
    a.out.mkdir(parents=True, exist_ok=True)
    files = {tuple(map(int, f.stem.split("_"))): f for f in sorted(a.src.glob("[0-9]*_*.json"))}
    extra, kept, pieces, lost = defaultdict(list), {}, 0, 0
    extra_br, kept_br = defaultdict(list), {}
    for (x, y), f in files.items():
        scene = json.loads(f.read_text())
        b = scene.get("b") or []
        loose, away = share_loose(scene.get("br") or [])
        if away:
            kept_br[x, y] = loose
            for (i, j), g in away.items():
                extra_br[x + i, y + j] += g
        stay, go = share(b)
        if len(stay) != len(b) or go or any(p is not q for p, q in zip(stay, b)):
            kept[x, y] = stay
        for (i, j), g in go.items():
            if (x + i, y + j) in files:
                extra[x + i, y + j] += g
                pieces += len(g)
            else:
                lost += len(g)
    for k, f in files.items():
        to, tmp = a.out / f.name, a.out / f".{f.name}.tmp"
        tmp.unlink(missing_ok=True)
        if k in kept or k in extra or k in kept_br or k in extra_br:
            scene = json.loads(f.read_text())
            scene["b"] = kept.get(k, scene.get("b") or []) + extra.get(k, [])
            if k in kept_br or k in extra_br:
                scene["br"] = kept_br.get(k, scene.get("br") or []) + extra_br.get(k, [])
            tmp.write_text(json.dumps(scene, separators=(",", ":"), allow_nan=False))
        else:
            os.link(f, tmp)
        os.replace(tmp, to)
    for f in a.src.iterdir():
        if f.name in ("index.json", "far.png"):
            tmp = a.out / f".{f.name}.tmp"
            tmp.write_bytes(f.read_bytes())
            os.replace(tmp, a.out / f.name)
    print("DONE", len(files), "squares,", len(set(kept) | set(extra)), "changed,", pieces, "pieces handed on,", lost, "beyond the last square")


if __name__ == "__main__":
    main()
