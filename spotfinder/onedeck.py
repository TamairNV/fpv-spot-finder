"""One deck where the map has the same bridge several times (its outline, the road over it, its approach). Each was fitted on its own,
so their parapets stood across each other's roadway and equal decks lay in one another. Piers that came out a little too high end
under the deck they carry, and holes where the laser saw an arch instead of the road are closed. Last step, on finished files, again and again
if you like (docs/world-contract.md, "Bridges"): `python -m spotfinder.onedeck <dir of spots or squares> [--write]`."""

from __future__ import annotations

import argparse
import json
import os
from collections import Counter
from pathlib import Path

import numpy as np
import shapely
import shapely.affinity
from scipy.spatial import cKDTree

SAME_CM = 70           # decks this close in height are one
IN_CM = 40             # a parapet this far inside another deck stands on its roadway, not along its edge
MIDST_CM = 100         # ... or this far inside all of them together: the road goes on, on the next one
WALL_CM = (30, 260)    # what sticks up from that deck between these is a parapet; a steel arch isn't in this list at all

THICK_CM, POKE_CM = 60, 250          # a pier ends this far under the deck's top; what is higher than this over it is a tower

HOLE_M2, ROUND = (0.5, 160), 0.3          # a hole in a deck this big and this compact (1 = a circle); the gap between two carriageways is long and thin
UNDER_CM = 90


def _inside(foot, half: float, by: float):
    """Where the deck goes on for `by` in every direction; at the file's border it goes on in the next file."""
    more = [foot]
    for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        x0, x1 = sorted((dx * half, dx * (half - 2 * by))) if dx else (-half, half)
        z0, z1 = sorted((dz * half, dz * (half - 2 * by))) if dz else (-half, half)
        band = shapely.box(x0, z0, x1, z1)
        piece = shapely.intersection(foot, band)
        if not piece.is_empty:
            more.append(shapely.affinity.translate(piece, dx * 2 * by, dz * 2 * by))
    return shapely.union_all(more).buffer(-by) if len(more) > 1 else foot.buffer(-by)


class Deck:
    def __init__(self, part: dict, half: float):
        self.half = half
        self.v = np.asarray(part["v"], float).reshape(-1, 3)
        self.f = np.asarray(part["f"], int).reshape(-1, 3)
        c = self.v[self.f][:, :, [0, 2]]
        self.tri = shapely.polygons(c)
        solid = shapely.area(self.tri) > 1
        self.tree = shapely.STRtree(np.where(solid, self.tri, shapely.Polygon()))
        self.area = float(shapely.area(self.tri).sum())
        foot = shapely.union_all(shapely.make_valid(self.tri[solid]), grid_size=1) if solid.any() else shapely.Polygon()
        self.foot = foot
        self.within = _inside(foot, half, IN_CM) if not foot.is_empty else foot

    def height(self, p: np.ndarray) -> np.ndarray:
        """This deck's height at points x, z; NaN beside it."""
        out = np.full(len(p), np.nan)
        i, t = self.tree.query(shapely.points(p), predicate="intersects")
        if len(i):
            a, b, c = (self.v[self.f[t, k]] for k in range(3))
            u, w, q = b - a, c - a, p[i] - a[:, [0, 2]]
            d = u[:, 0] * w[:, 2] - u[:, 2] * w[:, 0]
            s, r = (q[:, 0] * w[:, 2] - q[:, 1] * w[:, 0]) / d, (u[:, 0] * q[:, 1] - u[:, 2] * q[:, 0]) / d
            out[i] = a[:, 1] + s * u[:, 1] + r * w[:, 1]
        return out


def _keep(part: dict, keep: np.ndarray) -> dict | None:
    if keep.all():
        return part
    f = np.asarray(part["f"], int).reshape(-1, 3)[keep]
    if not len(f):
        return None
    used, at = np.unique(f, return_inverse=True)
    return {**part, "v": np.asarray(part["v"]).reshape(-1, 3)[used].ravel().tolist(), "f": at.ravel().tolist()}


def _same(a: Deck, b: Deck) -> bool:
    """Do the two lie in one another? One that only touches, or runs over it, is another bridge."""
    if a.foot.is_empty or b.foot.is_empty or not a.foot.intersects(b.foot):
        return False
    o = shapely.intersection(a.foot, b.foot)
    if o.area < 1e4:
        return False
    p = np.array([[q.x, q.y] for g in shapely.get_parts(o) if g.area > 100 for q in [g.representative_point()]])
    return len(p) > 0 and bool(np.nanmedian(np.abs(a.height(p) - b.height(p))) < SAME_CM)


def _midst(decks: list, half: float):
    """Well inside these decks together; None for one alone."""
    if len(decks) < 2:
        return None
    return _inside(shapely.union_all([d.foot for d in decks]).buffer(5, join_style="mitre"), half, MIDST_CM + 5)


def _close(br: list, decks: dict) -> int:
    """Closes the holes the copies of one bridge leave between them, on the biggest of them."""
    n, left = 0, sorted((i for i in decks if not decks[i].foot.is_empty), key=lambda i: -decks[i].area)
    while left:
        i = left.pop(0)
        one = [i, *(j for j in left if _same(decks[i], decks[j]))]
        left = [j for j in left if j not in one]
        rest = [d for j, d in decks.items() if j not in one and not d.foot.is_empty]
        v = np.concatenate([decks[j].v for j in one])
        every = shapely.union_all([decks[j].foot for j in one])
        if len(one) > 1:                                # cracks between two copies are no holes
            every = shapely.buffer(every, 5, join_style="mitre")
        for g in shapely.get_parts(every):
            for ring in g.interiors if g.geom_type == "Polygon" else ():
                hole = shapely.Polygon(ring)
                if not HOLE_M2[0] * 1e4 < hole.area < HOLE_M2[1] * 1e4 or 4 * np.pi * hole.area / hole.length**2 < ROUND:
                    continue
                if any(shapely.intersection(e.foot, hole).area > 0.02 * hole.area for e in rest):
                    continue                            # another bridge comes through there
                c = np.round(shapely.get_coordinates(hole.buffer(12, join_style="mitre").exterior)[:-1])          # a little over the edge: no cracks
                c = c[np.sort(np.unique(c, axis=0, return_index=True)[1])]
                flat = shapely.Polygon(c) if len(c) > 2 else hole
                if not flat.is_valid:
                    continue
                y = v[cKDTree(v[:, [0, 2]]).query(c)[1], 1]
                y = np.where(np.abs(y - np.median(y)) > 100, np.median(y), y)          # a torn corner
                at = {tuple(q): k for k, q in enumerate(c)}
                f = np.array([[at[tuple(q)] for q in shapely.get_coordinates(t)[:3]] for t in shapely.get_parts(shapely.constrained_delaunay_triangles(flat)) if t.area > 1])
                u, w = c[f[:, 1]] - c[f[:, 0]], c[f[:, 2]] - c[f[:, 0]]
                f = np.where((u[:, 0] * w[:, 1] - u[:, 1] * w[:, 0] > 0)[:, None], f[:, ::-1], f)          # facing up
                own = br[i + 1:next((k for k in range(i + 1, len(br)) if br[k]["k"] == "deck"), len(br))]
                side = next((p for p in own if p["k"] in ("side", "stone")), None)
                for part, drop, face in ((br[i], 1, f), (side, UNDER_CM, f[:, ::-1])):
                    if part is not None:
                        m = len(part["v"]) // 3
                        part["v"] = [*part["v"], *np.c_[c[:, 0], y - drop, c[:, 1]].astype(int).ravel().tolist()]
                        part["f"] = [*part["f"], *(face + m).ravel().tolist()]
                n += 1
        decks[i] = Deck(br[i], decks[i].half)
    return n


def _under(b: dict, decks) -> dict | None:
    """The pier cut off below the deck over it, if it comes up through that."""
    v = np.asarray(b["v"], float).reshape(-1, 3)
    each = [d.height(v[:, [0, 2]]) for d in decks]
    if not any(np.isfinite(y).any() for y in each):
        return None
    through = []                                       # the lowest deck it comes up through; all together where each has a corner of it
    for y in [*each, np.fmax.reduce(each)]:
        on = np.isfinite(y)
        if on.mean() >= 0.3 and -THICK_CM < np.median(v[on, 1] - y[on]) < POKE_CM:
            through.append((float(np.median(y[on])), len(through), y))
        if y is each[-1] and through:
            break
    if not through:
        return None
    level, _, y = min(through, key=lambda t: t[:2])
    on = np.isfinite(y)
    y = np.fmax(y, np.median(y[on]) - 100)          # a deck's torn corner is no measure
    top = np.where(on, y, y[on].min()) - THICK_CM
    if (v[:, 1] <= top + 1).all() or top.min() < b["base"] + 50:
        return None
    v[:, 1] = np.minimum(v[:, 1], np.floor(top))
    rings = []                                         # its walls have tops of their own: x, z, y
    for ring in b.get("w") or []:
        w = np.asarray(ring, float).reshape(-1, 3)
        h = np.array([d.height(w[:, :2]) for d in decks])
        h = np.fmax.reduce(np.where(np.abs(h - level) < 100, h, np.nan))
        h = np.where(np.isfinite(h), np.fmax(h, np.median(y[on]) - 100), y[on].min()) - THICK_CM
        w[:, 2] = np.minimum(w[:, 2], np.floor(h))
        rings.append(w.astype(int).ravel().tolist())
    return {**({"w": rings} if rings else {}), "v": v.astype(int).ravel().tolist(), "eave": int(v[:, 1].min()), "ridge": int(v[:, 1].max())}


def one(scene: dict, half: float) -> Counter:
    """Takes out what stands or lies double; half: of the file's square, cm."""
    br, did = scene.get("br") or [], Counter()
    at = [i for i, p in enumerate(br) if p["k"] == "deck"]
    if not at:
        return did
    decks = {i: Deck(br[i], half) for i in at}
    for b in scene.get("b") or []:
        if b.get("k") == "pier" and (cut := _under(b, decks.values())):
            b.update(cut)
            did["pier"] += 1
    if closed := _close(br, decks):
        did["hole"] = closed
    if len(at) < 2:
        return did
    copies = {i: {j for j in at if i != j and _same(decks[i], decks[j])} for i in at}
    midst = {i: _midst([decks[j] for j in (i, *copies[i])], half) for i in at}
    out = {}
    for i, p in enumerate(br):
        if p["k"] not in ("side", "stone", "deck"):
            continue
        v, f = np.asarray(p["v"], float).reshape(-1, 3), np.asarray(p["f"], int).reshape(-1, 3)
        if not len(f):
            continue
        own = i if p["k"] == "deck" else max((j for j in at if j < i), default=None)          # a deck, then its sides
        c, keep = v[f], np.ones(len(f), bool)
        mid, low, high = c.mean(1)[:, [0, 2]], c[:, :, 1].min(1), c[:, :, 1].max(1)
        for j, d in decks.items():
            if own is None or j not in copies[own]:
                continue
            if p["k"] == "deck":                       # the first stays: they come in the same order in every file
                if j > i:
                    continue
                same = np.abs(np.column_stack([d.height(c[:, k][:, [0, 2]] * 0.98 + mid * 0.02) for k in range(3)]) - c[:, :, 1]) < SAME_CM
                gone = same.all(1) & shapely.covers(d.foot.buffer(2), shapely.polygons(c[:, :, [0, 2]]))
            else:
                y = np.where(shapely.contains_xy(d.within, mid[:, 0], mid[:, 1]), d.height(mid), np.nan)
                gone = (high > y + WALL_CM[0]) & (high < y + WALL_CM[1]) & (low > y - WALL_CM[1])
            did[p["k"]] += int((gone & keep).sum())
            keep &= ~gone
        if p["k"] != "deck" and own is not None:
            for j in (own, *copies[own]):
                d = decks[j]
                m = np.flatnonzero(shapely.contains_xy(midst[j], mid[:, 0], mid[:, 1])) if midst[j] is not None else ()
                if not len(m):
                    continue
                y = d.height(mid[m])
                gone = np.zeros(len(f), bool)
                gone[m] = (high[m] > y + WALL_CM[0]) & (high[m] < y + WALL_CM[1]) & (low[m] > y - WALL_CM[1])
                did[p["k"]] += int((gone & keep).sum())
                keep &= ~gone
        out[i] = _keep(p, keep)
    scene["br"] = [q for i, p in enumerate(br) if (q := out.get(i, p))]
    return did


def main(argv=None):
    a = argparse.ArgumentParser()
    a.add_argument("dir", type=Path)
    a.add_argument("--write", action="store_true")
    a = a.parse_args(argv)
    total, files = Counter(), 0
    for f in sorted(a.dir.glob("[0-9]*.json")):
        raw = f.read_text()
        if '"deck"' not in raw:
            continue
        s = json.loads(raw)
        did = one(s, s.get("size", 32000) / 2)
        if not any(did.values()):
            continue
        total, files = total + did, files + 1
        if a.write:
            tmp = f.with_name(f".{f.name}.tmp")
            tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
            os.replace(tmp, f)
    print(files, "files,", dict(total), "(triangles that were double, piers cut off, holes closed)")


if __name__ == "__main__":
    main()
