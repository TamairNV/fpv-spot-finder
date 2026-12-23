"""Bridges and viaducts as real shapes: a smooth deck in the air with sides and parapets, the arch ribs above it, the
second deck and the piers below it. Where one is comes from OSM, everything else is measured from the laser points; a
pier the laser didn't see isn't drawn. The survey files bridges under "building", so without this they were blocks of
flats down to the water (docs/scene3d-contract.md, key "br")."""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import shapely
import shapely.ops
from scipy import sparse
from scipy.sparse.linalg import spsolve
from scipy.spatial import Delaunay, cKDTree

from .config import Region
from .scene_frame import Frame, cm
from .sources import osm, overture

AIR_M = 2.5          # a deck this far off the ground is a bridge; less and it's a road on a bank
AIR_M2 = 25.0        # at least this much of it
THICK = {"rail": 1.9, "road": 1.6, "foot": 0.6}
STEEP = 0.14
PARAPET_M = 1.1      # when the points don't show how high
RIB_M = 3.0          # above the deck this far, and long and smooth: an arch or a truss
FOOT = {"footway", "path", "cycleway", "steps", "pedestrian", "bridleway"}


@dataclass
class Site:
    """One mapped bridge: an outline, or a line whose width has to be measured."""
    geom: object
    outline: bool
    kind: str
    layer: str
    stone: bool
    along: object = None # the ways over it: which edges are its sides and which its ends
    rank: int = 0        # which source to believe first: outline, OSM line, Overture line


@dataclass
class Bridge:
    deck: object                                  # polygon, BNG
    parts: list[dict] = field(default_factory=list)
    ribs: list = field(default_factory=list)      # the arches drawn, as lines on the map
    top: object = None                            # callable (x, y) -> height of the deck, metres above sea

    def level(self, x, y) -> np.ndarray:
        """The deck's height near each of many points; NaN where it isn't known."""
        c, back = np.unique(np.floor(np.c_[x, y] / 4), axis=0, return_inverse=True)
        z = self.top(c * 4 + 2)
        known = np.isfinite(z)
        if known.any():
            d, k = cKDTree(c[known]).query(c)
            z = np.where(known, z, np.where(d < 4, z[known][k], np.nan))
        return z[back.ravel()]


_sites: dict[str, tuple[list[Site], shapely.STRtree]] = {}


def sites(region: Region) -> tuple[list[Site], shapely.STRtree]:
    if region.key in _sites:
        return _sites[region.key]
    o = osm.extract(region)
    a, ln = o["areas"], o["lines"]
    out = []

    def kind(t):
        return "rail" if t.get("railway") else "foot" if t.get("highway") in FOOT else "road"

    lines = []
    for t, g in zip(ln["tags"], ln.geometry):
        if t.get("bridge") in (None, "no", "boardwalk") or t.get("man_made") == "pipeline" or not (t.get("highway") or t.get("railway")):
            continue
        lines.append((t, g))
    tree = shapely.STRtree([g for _, g in lines])
    for t, g in zip(a["tags"], a.geometry):
        if t.get("man_made") == "bridge":
            on = [lines[i][0] for i in tree.query(g, predicate="intersects")]
            kinds = [kind(x) for x in on] or ["road"]
            k = "rail" if "rail" in kinds else "road" if "road" in kinds else "foot"
            out.append(Site(g, True, k, t.get("layer", "1"), any(osm.is_viaduct(x) and x.get("railway") for x in on)))
    # joined-up lines on the same level: bridges are cut wherever a tag changes
    groups: dict[tuple, list] = {}
    for t, g in lines:
        groups.setdefault((kind(t), t.get("layer", "1"), bool(osm.is_viaduct(t) and t.get("railway"))), []).append(g)
    for (k, layer, stone), gs in groups.items():
        for g in shapely.get_parts(shapely.line_merge(shapely.multilinestrings([p for x in gs for p in shapely.get_parts(x)]))):
            out.append(Site(g, False, k, layer, stone, g, 1))
    # the OSM extract keeps only outlines, railways, viaducts and paths: ordinary road bridges are in Overture
    try:
        seg = overture.load_layer(region, "segments")
        seg = seg[seg["is_bridge"].fillna(False).astype(bool)]
        by = {}
        for sub, c, g in zip(seg["subtype"], seg["class"], seg.geometry):
            by.setdefault("rail" if sub == "rail" else "foot" if c in FOOT else "road", []).extend(shapely.get_parts(g))
        for k, gs in by.items():
            for g in shapely.get_parts(shapely.line_merge(shapely.multilinestrings(gs))):
                out.append(Site(g, False, k, "1", False, g, 2))
    except (FileNotFoundError, KeyError):
        pass
    ways = [s.geom for s in out if not s.outline]
    over = shapely.STRtree(ways)
    for s in out:
        if s.outline:
            on = [w for w in shapely.intersection([ways[i] for i in over.query(s.geom, predicate="intersects")], s.geom) if w.length > 3]
            s.along = shapely.multilinestrings([p for w in on for p in shapely.get_parts(w) if p.geom_type == "LineString"]) if on else None
    _sites.clear()
    _sites[region.key] = (out, shapely.STRtree([s.geom for s in out]))
    return _sites[region.key]


class Level:
    """The deck's own height anywhere on it: the level most hits agree on, then a plane through those nearby."""

    def __init__(self, P: np.ndarray):
        self.P, self.tree = P, cKDTree(P[:, :2])

    def at(self, xy: np.ndarray) -> np.ndarray:
        xy = np.atleast_2d(xy)
        rough = np.full(len(xy), np.nan)
        for i, k in enumerate(self.tree.query_ball_point(xy, 5.0)):
            if len(k) < 6:
                continue
            z = self.P[k, 2]
            b = np.floor((z - z.min()) / 0.4).astype(int)
            n = np.bincount(b)
            n = n + np.r_[n[1:], 0]                                      # two bins, so an edge doesn't split a level
            if n.max() < 5:
                continue
            top = np.flatnonzero(n >= max(5, 0.4 * n.max()))[-1]         # the highest level with real support
            rough[i] = np.median(z[(b == top) | (b == top + 1)])
        # a car park's worth of tree or a lamp fools one place, not its neighbourhood
        ok = np.isfinite(rough)
        if ok.sum() >= 4:
            near = cKDTree(xy[ok])
            med = np.array([np.median(rough[ok][k]) if k else np.nan for k in near.query_ball_point(xy, 14.0)] if len(xy) < 5000 else rough)
            with np.errstate(invalid="ignore"):
                rough = np.where(np.abs(rough - med) > 1.2, med, rough)
        out = np.full(len(xy), np.nan)
        for i, k in enumerate(self.tree.query_ball_point(xy, 9.0)):
            if not np.isfinite(rough[i]):
                continue
            q = self.P[k]
            q = q[np.abs(q[:, 2] - rough[i]) < 0.6]
            if len(q) < 6:
                continue
            A = np.c_[q[:, :2] - xy[i], np.ones(len(q))]
            c = np.linalg.lstsq(A.T @ A + np.diag([2.0, 2.0, 0]), A.T @ q[:, 2], rcond=None)[0]      # a little stiff: no wild tilts
            out[i] = np.clip(c[2], rough[i] - 0.6, rough[i] + 0.6)
        return out


class Surface:
    """One deck as one stiff sheet: it follows the level most hits agree on and lets go of the rest (cars, railings, the
    road underneath). A bridge doesn't jump, so neither does this."""

    STEP, STIFF = 3.0, 30.0

    def __init__(self, P: np.ndarray, poly, tight: float = 0.25, reach: float = 8.0):
        self.ok, self.reach = False, reach          # how far from a hit it still counts as deck
        self.x0, self.y0 = np.floor(np.array(poly.bounds[:2]) - 9)
        nx, ny = (np.ceil((np.array(poly.bounds[2:]) + 9 - [self.x0, self.y0]) / self.STEP).astype(int) + 1)
        gx, gy = np.meshgrid(np.arange(nx), np.arange(ny))
        inside = shapely.dwithin(poly, shapely.points(self.x0 + gx * self.STEP, self.y0 + gy * self.STEP), 2 * self.STEP)
        self.id = np.full((ny, nx), -1)
        self.id[inside] = np.arange(inside.sum())
        n = int(inside.sum())
        xy = np.c_[self.x0 + gx[inside] * self.STEP, self.y0 + gy[inside] * self.STEP]
        if len(P) > 40000:
            P = P[:: len(P) // 40000 + 1]
        k, w = self._mix(P[:, :2])
        good = (k >= 0).all(1)
        k, w, h = k[good], w[good], P[good, 2]
        start = Level(P).at(xy)
        known = np.isfinite(start)
        if known.sum() < 4 or len(h) < 12:
            return
        near = cKDTree(xy[known])
        z0 = start[known]
        # first guess: each place takes the middle of a wide neighbourhood
        z = np.median(z0[near.query(xy, k=min(15, len(z0)))[1]].reshape(n, -1), axis=1)
        B = sparse.csr_matrix((w.ravel(), (np.repeat(np.arange(len(h)), 4), k.ravel())), shape=(len(h), n))
        rows = []
        I = self.id
        for a, b, c, m in ((I[:, :-2], I[:, 1:-1], I[:, 2:], 1.0), (I[:-2], I[1:-1], I[2:], 1.0)):
            q = (a >= 0) & (b >= 0) & (c >= 0)
            rows.append(sparse.csr_matrix((np.tile([m, -2 * m, m], q.sum()), (np.repeat(np.arange(q.sum()), 3), np.c_[a[q], b[q], c[q]].ravel())), shape=(q.sum(), n)))
        a, b, c, d = I[:-1, :-1], I[:-1, 1:], I[1:, :-1], I[1:, 1:]
        q = (a >= 0) & (b >= 0) & (c >= 0) & (d >= 0)
        rows.append(1.4 * sparse.csr_matrix((np.tile([1.0, -1, -1, 1], q.sum()), (np.repeat(np.arange(q.sum()), 4), np.c_[a[q], b[q], c[q], d[q]].ravel())), shape=(q.sum(), n)))
        S = sparse.vstack(rows)
        S = self.STIFF * (S.T @ S)
        cell = k[np.arange(len(k)), w.argmax(1)]
        share = 1 / np.maximum(1, np.bincount(cell, minlength=n))[cell]          # each place counts once, however many hits
        for sigma in (3.0, 2.0, 1.2, 0.7, 0.45, tight, tight, tight):
            e = B @ z - h
            g = share * (1 / (1 + (e / sigma) ** 2)) ** 2
            G = sparse.diags(g)
            z = spsolve((B.T @ G @ B + S + 1e-5 * sparse.eye(n)).tocsc(), B.T @ (g * h) + 1e-5 * z)
        self.z = z
        hit = np.abs(B @ z - h) < 0.4
        self.held = cKDTree(P[good][hit, :2]) if hit.sum() >= 6 else None
        self.ok = self.held is not None

    def _mix(self, xy):
        u, v = (xy[:, 0] - self.x0) / self.STEP, (xy[:, 1] - self.y0) / self.STEP
        i, j = np.clip(np.floor(v).astype(int), 0, self.id.shape[0] - 2), np.clip(np.floor(u).astype(int), 0, self.id.shape[1] - 2)
        a, b = np.clip(v - i, 0, 1), np.clip(u - j, 0, 1)
        return (np.c_[self.id[i, j], self.id[i, j + 1], self.id[i + 1, j], self.id[i + 1, j + 1]],
                np.c_[(1 - a) * (1 - b), (1 - a) * b, a * (1 - b), a * b])

    def at(self, xy: np.ndarray) -> np.ndarray:
        xy = np.atleast_2d(np.asarray(xy, float))
        if not self.ok:
            return np.full(len(xy), np.nan)
        k, w = self._mix(xy)
        good = (k >= 0).all(1) & (self.held.query(xy)[0] < self.reach)
        return np.where(good, (np.where(k >= 0, self.z[k], 0) * w).sum(1), np.nan)


def _measured_strips(line, P: np.ndarray, start: float, ground) -> list:
    """The deck round a mapped line, as wide as the points say it is: straight sides, never the ragged edge of the hits.
    One strip for each stretch in the air: a 1 km road can be flagged for one culvert."""
    step = 3.0
    s = np.arange(step / 2, line.length, step)
    if not len(s):
        return []
    c = shapely.get_coordinates(shapely.line_interpolate_point(line, s))
    d = shapely.get_coordinates(shapely.line_interpolate_point(line, np.minimum(s + 1, line.length))) - shapely.get_coordinates(
        shapely.line_interpolate_point(line, np.maximum(s - 1, 0)))
    d /= np.maximum(np.hypot(*d.T), 1e-6)[:, None]
    near = P[np.asarray(shapely.dwithin(line, shapely.points(P[:, :2]), start))]
    if len(near) < 12:
        return []
    z = Level(near).at(c)
    with np.errstate(invalid="ignore"):
        up = np.flatnonzero(z - ground(c[:, 0], c[:, 1]) > 1.2)
    if not len(up):
        return []
    out = []
    for run in np.split(up, np.flatnonzero(np.diff(up) > 4) + 1):
        if len(run) < 2:
            continue
        part = shapely.ops.substring(line, max(0, s[run[0]] - 6), min(line.length, s[run[-1]] + 6))
        only = np.full(len(z), np.nan)
        only[run] = z[run]
        if part.geom_type == "LineString" and part.length > 6:
            out.append(_strip(part, c, d, only, P, step))
    return out


def _strip(line, c, d, z, P, step):
    tree = cKDTree(P[:, :2])
    sides = []
    for sign in (1, -1):
        w = []
        for i in np.flatnonzero(np.isfinite(z)):
            k = tree.query_ball_point(c[i], 14.0)
            q = P[k] - [*c[i], z[i]]
            along, across = q[:, :2] @ d[i], sign * (q[:, 0] * -d[i, 1] + q[:, 1] * d[i, 0])
            on = across[(np.abs(along) < step) & (np.abs(q[:, 2]) < 0.6) & (across > 0)]
            have = np.bincount(np.minimum(on, 13.9).astype(int), minlength=14) > 0
            gap = np.flatnonzero(~have & ~np.r_[have[1:], False])         # two metres with nothing: the edge
            m = gap[0] if len(gap) else 14
            w.append(on[on < m + 0.01].max() if (on < m + 0.01).any() else 0)
        sides.append(np.median(w) if w else 0)
    left, right = sides
    half = np.clip((left + right) / 2, 1.0, 12.0)
    shift = (left - right) / 2
    if abs(shift) > 0.3:
        moved = line.offset_curve(shift)
        line = moved if moved.length > 0.6 * line.length else line
    return line.buffer(half, cap_style="flat", join_style="mitre", mitre_limit=2)


def _box(a, b, w: float, h: float, up=(0, 0, 1.0)):
    """A beam from a to b (3D), w wide and h deep, hanging below its line: 8 corners, 12 triangles."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = (b - a) / max(np.linalg.norm(b - a), 1e-6)
    side = np.cross(d, up)
    n = np.linalg.norm(side)
    side = side / n if n > 1e-3 else np.array([1.0, 0, 0])
    v = np.cross(side, d)
    return _hexa([p + side * sx * w / 2 - v * sz * h for p in (a, b) for sx in (-1, 1) for sz in (0, 1)])


HEXA = np.array([[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]])


def _hexa(c):
    """Eight corners, faces outwards whichever way round they came."""
    c = np.asarray(c, float)
    a = c[HEXA] - c.mean(0)
    return c, HEXA if np.linalg.det(a).sum() > 0 else HEXA[:, ::-1]


class Mesh:
    def __init__(self):
        self.v, self.f, self.n = [], [], 0

    def add(self, v, f):
        v = np.asarray(v, float)
        self.v.append(v)
        self.f.append(np.asarray(f, int) + self.n)
        self.n += len(v)

    def part(self, kind: str, frame: Frame) -> dict | None:
        if not self.n:
            return None
        v = np.concatenate(self.v)
        x, z = frame.to_local(v[:, 0], v[:, 1])
        return {"k": kind, "v": cm(np.c_[x, v[:, 2] - frame.ground_min, z].ravel()), "f": np.concatenate(self.f).ravel().tolist()}


def _ground(frame: Frame, x, y):
    """The drawn ground, metres above sea level."""
    i, j = frame.cell_indices(*frame.to_local(x, y))
    return frame.ground[i, j] + frame.ground_min


def _deck_mesh(poly, lev: Level, frame: Frame, others, thick: float, P: np.ndarray, mats: dict[str, Mesh], parapets=True, along=None):
    """Top, underside, sides and parapets of one deck. Returns the triangles drawn as (corner xy) for the area in the air."""
    square = shapely.box(*frame.bounds)
    ring_pts = []
    for ring in (poly.exterior, *poly.interiors):
        L = ring.length
        s = np.unique(np.r_[np.arange(0, L, 3.0), shapely.line_locate_point(ring, shapely.points(np.asarray(ring.coords)[:-1]))])
        ring_pts.append(shapely.get_coordinates(shapely.line_interpolate_point(ring, s)))
    x0, y0, x1, y1 = poly.bounds
    gx, gy = np.meshgrid(np.arange(x0 + 2, x1, 5.0), np.arange(y0 + 2, y1, 5.0))
    inner = np.c_[gx.ravel(), gy.ravel()]
    core = poly.buffer(-1.5)
    inner = inner[shapely.contains_xy(core, inner[:, 0], inner[:, 1])] if not core.is_empty and len(inner) else inner[:0]
    V = np.concatenate([*ring_pts, inner])
    if len(V) < 4:
        return 0.0
    z = lev.at(V)
    known = np.isfinite(z)
    if known.sum() < 4:
        return 0.0
    # the last few metres past where there are hits carry on level with the nearest known place, no further
    d, k = cKDTree(V[known]).query(V)
    z = np.where(known, z, np.where(d < 6, z[known][k], np.nan))
    tri = Delaunay(V, qhull_options="QJ").simplices
    mid = V[tri].mean(1)
    cross = np.cross(np.c_[V[tri[:, 1]] - V[tri[:, 0]], np.zeros(len(tri))], np.c_[V[tri[:, 2]] - V[tri[:, 0]], np.zeros(len(tri))])[:, 2]
    keep = shapely.contains_xy(poly, mid[:, 0], mid[:, 1]) & np.isfinite(z[tri]).all(1) & (np.abs(cross) > 0.02)
    air = z - _ground(frame, V[:, 0], V[:, 1])
    keep &= (air[tri] > 0.5).any(1)
    # nobody drives up a wall: a scrap that comes out this steep was fitted to a bank, a tree or a parapet
    rise = np.abs(np.linalg.det(np.stack([V[tri[:, 1]] - V[tri[:, 0]], V[tri[:, 2]] - V[tri[:, 0]]], 1)))
    e1, e2 = V[tri[:, 1]] - V[tri[:, 0]], V[tri[:, 2]] - V[tri[:, 0]]
    h1, h2 = z[tri[:, 1]] - z[tri[:, 0]], z[tri[:, 2]] - z[tri[:, 0]]
    slope = np.hypot(h1 * e2[:, 1] - h2 * e1[:, 1], h2 * e1[:, 0] - h1 * e2[:, 0]) / np.maximum(rise, 0.02)
    if not keep.any() or np.average(slope[keep], weights=rise[keep]) > STEEP:
        return 0.0
    tri = np.where((cross < 0)[:, None], tri[:, ::-1], tri)[keep]
    if not len(tri):
        return 0.0
    area = np.abs(cross[keep]) / 2
    flying = float(area[air[tri].min(1) > AIR_M].sum())
    if flying < AIR_M2:
        return 0.0
    # contract: up faces are counter-clockwise seen from above in BNG, which local x, y-up, z-south keeps
    used = np.unique(tri)
    at = np.full(len(V), -1)
    at[used] = np.arange(len(used))
    top = np.c_[V[used], z[used]]
    mats["deck"].add(top, at[tri])
    mats["side"].add(top - [0, 0, thick], at[tri][:, ::-1])
    # edges that belong to one triangle only are the outside of what's drawn
    e = np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]])
    seen = {(a, b) for a, b in e.tolist()}
    rim = [(a, b) for a, b in seen if (b, a) not in seen]
    edge = shapely.boundary(square)
    hits = cKDTree(P[:, :2]) if len(P) else None
    wide = 2 * poly.area / poly.length + 1.0
    walls, plain = [], []
    for a, b in rim:
        A, B = np.r_[V[a], z[a]], np.r_[V[b], z[b]]
        out = np.array([B[1] - A[1], A[0] - B[0]])
        n = np.hypot(*out)
        if n < 0.05:
            continue
        out /= n
        m = (V[a] + V[b]) / 2 + out * 3
        zm = (z[a] + z[b]) / 2
        wall = parapets and min(air[a], air[b]) > 0.8 and _ground(frame, *m) < zm - 1.0
        if wall and edge.distance(shapely.Point((V[a] + V[b]) / 2)) < 1.5:
            wall = False
        if wall:                                                        # looking along the bridge: its end, where the road goes on
            mid = (V[a] + V[b]) / 2
            if along is not None and not along.is_empty:
                way = min(shapely.get_parts(along), key=shapely.Point(mid).distance)
                q = way.project(shapely.Point(mid))
                t = np.subtract(*(way.interpolate(np.clip(q + k, 0, way.length)).coords[0] for k in (2, -2)))
                wall = abs(t @ out) < 0.7 * np.hypot(*t)
            else:
                inside = shapely.intersection(poly, shapely.LineString([mid - out * 0.05, mid - out * 3 * wide]))
                wall = inside.length < 2.4 * wide
        if wall and any(o.contains(shapely.Point(m)) for o in others):
            wall = False
        h = 0.0
        if wall:
            q = P[hits.query_ball_point((V[a] + V[b]) / 2, 6)] if hits else P
            across = np.abs((q[:, :2] - V[a]) @ out)
            up = q[(across < 1.3), 2] - zm
            up = up[(up > 0.5) & (up < 2.6)]
            h = float(np.clip(np.percentile(up, 75), 0.8, 2.0)) if len(up) >= 4 else PARAPET_M
        (walls if h else plain).append((A, B, out, h))
    lo = np.array([0, 0, -thick])
    for A, B, _, _ in plain:
        mats["side"].add([A + lo, B + lo, B, A], [[0, 1, 2], [0, 2, 3]])
    if walls:                                                           # a parapet runs on at one height: no steps from piece to piece
        near = cKDTree(np.array([(A[:2] + B[:2]) / 2 for A, B, _, _ in walls]))
        high = np.array([w[3] for w in walls])

        def height(p):
            d, k = near.query(p[:2], k=min(len(walls), 24))
            d, k = np.atleast_1d(d), np.atleast_1d(k)
            w = np.maximum(0.02, 1 - d / 25)
            return np.array([0, 0, float(w @ high[k] / w.sum())])

        for A, B, out, _ in walls:
            ha, hb, t = height(A), height(B), np.r_[-out * 0.3, 0]
            mats["side"].add([A + lo, B + lo, B + hb, A + ha], [[0, 1, 2], [0, 2, 3]])
            mats["side"].add([A + ha, B + hb, B + hb + t, A + ha + t], [[0, 1, 2], [0, 2, 3]])
            mats["side"].add([B + t, A + t, A + ha + t, B + hb + t], [[0, 1, 2], [0, 2, 3]])
    return flying


def _ribs(poly, lev, P: np.ndarray, mats: dict[str, Mesh], square, drawn: list) -> list:
    """Arches and truss tops: hits well above the deck that line up into one long smooth curve."""
    m = shapely.contains_xy(poly.buffer(5.5), P[:, 0], P[:, 1])      # wide enough to see what's beside a rib
    q = P[m]
    if len(q) < 30:
        return []
    c = np.unique(np.floor(q[:, :2] / 4), axis=0) * 4 + 2
    zc = lev.at(c)
    good = np.isfinite(zc)
    if not good.any():
        return []
    d, k = cKDTree(c[good]).query(q[:, :2])
    up = q[:, 2] - zc[good][k]
    q, up = q[(up > RIB_M) & (up < 80) & (d < 12)], up[(up > RIB_M) & (up < 80) & (d < 12)]
    if len(q) < 30:
        return []
    r = shapely.get_coordinates(shapely.minimum_rotated_rectangle(poly))
    e = np.diff(r, axis=0)
    ax = e[np.argmax(np.hypot(*e.T))]
    ax = ax / np.hypot(*ax)
    o = r[:4].mean(0)
    s, t = (q[:, :2] - o) @ ax, (q[:, :2] - o) @ [-ax[1], ax[0]]
    # planes along the bridge: peaks in how many metres of length each half metre of width covers
    tb = np.floor(t / 0.5).astype(int)
    on = shapely.contains_xy(poly.buffer(2.5), q[:, 0], q[:, 1])
    lanes = {}
    for b in np.unique(tb[on]):
        w = on & (np.abs(t - (b + 0.5) * 0.5) < 0.9)
        lanes[b] = len(np.unique(np.floor(s[w] / 2)))
    made = []
    taken: list[float] = []
    for b in sorted(lanes, key=lambda b: -lanes[b]):
        if lanes[b] * 2 < 24:
            break
        t0 = (b + 0.5) * 0.5
        if any(abs(t0 - x) < 2.5 for x in taken):
            continue
        w = on & (np.abs(t - t0) < 0.9)
        sb = np.floor(s[w] / 2).astype(int)
        S, Z = [], []
        for v in np.unique(sb):
            S.append(v * 2 + 1.0)
            Z.append(np.percentile(q[w, 2][sb == v], 95))
        S, Z = np.array(S), np.array(Z)
        # runs without holes
        for run in np.split(np.arange(len(S)), np.flatnonzero(np.diff(S) > 9) + 1):
            if len(run) < 8 or np.ptp(S[run]) < 24:
                continue
            a, zz = S[run], Z[run]
            u = (a - a.mean()) / max(np.ptp(a) / 2, 1)
            wt = np.ones(len(a))
            for _ in range(6):                                          # a tree or a lamp near it doesn't bend it
                co = np.polyfit(u, zz, min(4, len(a) - 3), w=wt)
                res = zz - np.polyval(co, u)
                wt = 1 / np.maximum(1, (np.abs(res) / 0.5))
            fit = np.polyval(co, u)
            if np.median(np.abs(zz - fit)) > 0.45 or np.mean(np.abs(zz - fit) < 0.9) < 0.75:
                continue
            if not _is_rib(a, fit, zz, s, t, q[:, 2], t0, lev, o, ax, square):
                continue
            taken.append(t0)
            way = shapely.LineString([o + e * ax + t0 * np.array([-ax[1], ax[0]]) for e in (a[0], a[-1])])
            if any(way.intersection(d.buffer(2)).length > 0.5 * way.length for d in drawn):
                continue                                                # the next track's, already up
            made.append(way)
            grid = np.linspace(a[0], a[-1], max(6, int(np.ptp(a) / 4)))
            line = np.polyval(co, np.clip((grid - a.mean()) / max(np.ptp(a) / 2, 1), -1.02, 1.02))
            xy = o + grid[:, None] * ax + t0 * np.array([-ax[1], ax[0]])
            deck = lev.at(xy)
            deck = np.where(np.isfinite(deck), deck, np.nanmedian(zc))
            for i in range(len(grid) - 1):
                mats["steel"].add(*_box([*xy[i], line[i]], [*xy[i + 1], line[i + 1]], 0.9, 1.2))
            for end, nxt in ((0, 1), (-1, -2)):                         # carry an arch on down to its deck
                gap, slope = line[end] - deck[end], (line[nxt] - line[end]) / max(abs(grid[nxt] - grid[end]), 1)
                if gap > 0.5 and slope > 0.1 and gap / slope < 25:
                    far = xy[end] + (xy[end] - xy[nxt]) / max(np.hypot(*(xy[end] - xy[nxt])), 1e-6) * (gap / slope)
                    if shapely.contains_xy(square, *far):
                        mats["steel"].add(*_box([*far, deck[end]], [*xy[end], line[end]], 0.9, 1.2))
                elif gap > 3 and square.exterior.distance(shapely.Point(xy[end])) > 3:      # a truss ends in a post
                    mats["steel"].add(*_box([*xy[end], line[end]], [*xy[end], deck[end]], 0.7, 0.7))
            for i in range(1, len(grid) - 1, 2):                        # hangers
                if line[i] - deck[i] > 2.5:
                    mats["steel"].add(*_box([*xy[i], line[i] - 1.0], [*xy[i], deck[i]], 0.25, 0.25))
    return made


def _is_rib(a, fit, zz, s, t, z, t0, lev, o, ax, square) -> bool:
    """A real arch or truss, not treetops or cables: it bends one way, comes down to its deck (or keeps one height above
    it, or leaves the square), and there's nothing at its height just outside it."""
    near = (s > a[0] - 1) & (s < a[-1] + 1)
    level = np.abs(z - np.interp(s, a, fit)) < 1.5
    off = (t - t0) * (np.sign(t0) or 1.0)
    b = lambda m: len(np.unique(np.floor(s[m & near & level] / 2)))
    on, beside = b(np.abs(off) < 0.9), b((off > 1.5) & (off < 2.6))
    if beside >= 0.35 * on:
        return False
    # long, narrow and unbroken: steel whatever its outline (a truss of several spans, an arch cut off high up)
    sure = np.ptp(a) >= 44 and on >= 0.85 * np.ptp(a) / 2 and beside <= 0.15 * on
    chord = np.interp(a, a[[0, -1]], fit[[0, -1]])
    if (fit < chord - (2.5 if sure else 0.6)).any() or np.abs(np.gradient(fit, a)).max() > (1.3 if np.ptp(a) > 30 else 0.5):
        return False
    xy = o + a[:, None] * ax + t0 * np.array([-ax[1], ax[0]])
    deck = lev.at(xy)
    if np.isfinite(deck).mean() < 0.6:
        return False
    over = fit - np.interp(a, a[np.isfinite(deck)], deck[np.isfinite(deck)])
    flat = np.ptp(over) < 2.0
    rim = square.exterior
    for e in (0, -1):
        if not flat and over[e] > max(4.5, (0.8 if sure else 0.4) * over.max()) and rim.distance(shapely.Point(xy[e])) > 8:
            return False
    return True


def _under(poly, lev: Level, frame: Frame, P: np.ndarray, thick: float, mats: dict[str, Mesh], others) -> tuple[int, tuple | None]:
    """What the laser caught below the deck: a second deck, and piers standing on their own."""
    x0, y0, x1, y1 = poly.bounds
    m = shapely.contains_xy(poly.buffer(2.0), P[:, 0], P[:, 1])
    q = P[m]
    if len(q) < 20:
        return 0, None
    r = shapely.get_coordinates(shapely.minimum_rotated_rectangle(poly))
    e = np.diff(r, axis=0)
    ax = e[np.argmax(np.hypot(*e.T))]
    ax = ax / np.hypot(*ax)
    nx = np.array([-ax[1], ax[0]])
    o = r[:4].mean(0)
    s = (q[:, :2] - o) @ ax
    g = _ground(frame, q[:, 0], q[:, 1])
    c = np.unique(np.floor(q[:, :2] / 4), axis=0) * 4 + 2
    zc = lev.at(c)
    good = np.isfinite(zc)
    if not good.any():
        return 0, None
    deck = zc[good][cKDTree(c[good]).query(q[:, :2])[1]]
    down, tall = deck - q[:, 2], deck - g
    # a second deck: one depth that nearly every stretch of the bridge has hits at
    second = lower = None
    st = np.floor(s / 6).astype(int)
    for depth in np.arange(thick + 3.5, 14, 0.5):
        room = tall > depth + 5
        if len(np.unique(st[room])) < 6:
            break
        hit = room & (np.abs(down - depth) < 0.35)
        there = np.unique(st[hit])
        if len(there) < 6:
            continue
        run = max(np.split(there, np.flatnonzero(np.diff(there) > 3) + 1), key=len)
        if len(run) < 6 or len(run) < 0.6 * (run[-1] - run[0] + 1):
            continue
        part = room & (st >= run[0]) & (st <= run[-1])
        beside = max(len(np.unique(st[part & (np.abs(down - depth - k) < 0.35)])) for k in (-1.5, 1.5))
        if beside < 0.6 * len(run):                                      # hits at every depth are a truss or trees, not a deck
            lower = float(np.median(down[hit & part]))
            a, b = o + ax * run[0] * 6, o + ax * (run[-1] + 1) * 6
            strip = shapely.intersection(poly.buffer(-0.5), shapely.Polygon([a - nx * 80, b - nx * 80, b + nx * 80, a + nx * 80]))
            strip = max(shapely.get_parts(strip), key=lambda g: g.area)
            if strip.geom_type == "Polygon" and strip.area > 60:
                second = strip, q[part & (np.abs(down - lower) < 0.8)]
            break
    piers = 0
    body = (down > thick + 1) & (q[:, 2] > g + 2) & (tall > 6)
    if lower is not None:
        body &= np.abs(down - lower) > 0.8
    if body.sum() >= 5:
        sb = np.floor(s / 1.0).astype(int)
        lo, hi = sb.min(), sb.max()
        full = np.zeros(hi - lo + 1)
        for b in np.unique(sb[body]):
            w = body & (np.abs(sb - b) <= 1)
            levels = np.unique(np.floor(q[w, 2] / 2)).size
            full[b - lo] = levels / max(1, (np.median(tall[w]) - thick - 3) / 2)
        busy = full > 0.55
        i = 0
        while i < len(busy):
            if not busy[i]:
                i += 1
                continue
            j = i
            while j + 1 < len(busy) and busy[j + 1:j + 3].any():
                j += 1
            side = np.r_[full[max(0, i - 6):max(0, i - 2)], full[j + 3:j + 7]]
            # a pier is short along the bridge with air either side of it; a wood under the deck is neither
            if j - i <= 9 and (not len(side) or np.sum(side) < 0.3 * len(side)):
                w = body & (sb >= i + lo) & (sb <= j + lo)
                along = np.percentile(s[w], [5, 95])
                mid = along.mean()
                deep = np.clip(np.ptp(along), 1.5, 8)
                cut = shapely.intersection(poly.buffer(-0.6), shapely.LineString([o + mid * ax - nx * 80, o + mid * ax + nx * 80]))
                for piece in shapely.get_parts(cut):
                    if piece.length < 1.5:
                        continue
                    a, b2 = shapely.get_coordinates(piece)[[0, -1]]
                    centre = (a + b2) / 2
                    zt = lev.at(centre)[0]
                    zb = float(np.min(_ground(frame, *np.array([a, centre, b2]).T))) - 0.5
                    if not np.isfinite(zt) or zt - zb < 5:
                        continue
                    d2 = ax * deep / 2
                    mats["pier"].add(*_hexa([[*(p + sg * d2), zz] for p in (a, b2) for sg in (-1, 1) for zz in (zt - thick + 0.05, zb)]))
                    piers += 1
            i = j + 1
    return piers, second


def build(region: Region | None, frame: Frame, points: dict | None) -> list[Bridge]:
    """The bridges in one square. points: x, y, z, cls (BNG)."""
    if region is None or points is None or not len(points["x"]):
        return []
    square = shapely.box(*frame.bounds)
    all_sites, tree = sites(region)
    here = [all_sites[i] for i in tree.query(square.buffer(-1), predicate="intersects")]
    if not here:
        return []
    P = np.c_[points["x"], points["y"], points["z"]].astype(float)
    leaf = np.isin(points["cls"], (3, 4, 5)) if points.get("cls") is not None else np.zeros(len(P), bool)
    fine = np.isfinite(P).all(1)
    P, leaf = P[fine], leaf[fine]
    here.sort(key=lambda s: (s.rank, -s.geom.length))
    out: list[Bridge] = []
    for site in here:
        g = shapely.intersection(site.geom, square)
        for piece in shapely.get_parts(g):
            if piece.is_empty or (piece.geom_type == "Polygon" and piece.area < 25) or (piece.geom_type == "LineString" and piece.length < 6) \
                    or piece.geom_type not in ("Polygon", "LineString"):
                continue
            x0, y0, x1, y1 = piece.bounds
            box = (P[:, 0] > x0 - 16) & (P[:, 0] < x1 + 16) & (P[:, 1] > y0 - 16) & (P[:, 1] < y1 + 16)
            near, hard = P[box], P[box & ~leaf]
            if len(near) < 20:
                continue
            polys = [piece] if site.outline else _measured_strips(piece, hard, 1.5 if site.kind == "foot" else 3.0,
                                                                  lambda x, y: _ground(frame, x, y))
            _add(out, site, [shapely.intersection(p, square) for p in polys], near, hard, frame, square)
    return out


def _add(out: list[Bridge], site: Site, polys, near, hard, frame: Frame, square) -> None:
    for poly in polys:
        there = []                                                  # already drawn, from an outline or the next track
        for b in out:
            both = poly.intersection(b.deck)
            if both.area > 4:
                at = shapely.point_on_surface(both)
                gap = Level(near).at([[at.x, at.y]])[0] - b.top([[at.x, at.y]])[0]
                if not abs(gap) >= 1.5:                             # the same level, or nobody knows
                    there.append(b.deck)
        if there:
            there = shapely.union_all(there)
            if poly.intersection(there).area > 0.5 * poly.area:
                poly = shapely.difference(poly, there.buffer(0.3)).buffer(-1).buffer(1, join_style="mitre")
        for poly in shapely.get_parts(poly):
            if poly.geom_type != "Polygon" or poly.area < 25 or 4 * poly.area / poly.length < 1.5:
                continue
            poly = poly.simplify(0.25)
            on = hard[shapely.contains_xy(poly.buffer(-0.4), hard[:, 0], hard[:, 1])]
            if len(on) < 20:
                continue
            lev, mats = Surface(on, poly), {k: Mesh() for k in ("deck", "side", "steel", "pier")}
            if not lev.ok:
                continue
            thick, others = THICK[site.kind], [b.deck for b in out]
            if not _deck_mesh(poly, lev, frame, others, thick, near, mats, along=site.along):
                continue
            ribs = [] if site.kind == "foot" else _ribs(poly, lev, near, mats, square, [r for b in out for r in b.ribs])
            _, second = _under(poly, lev, frame, near, thick, mats, others)
            if second is not None:
                low = Surface(second[1], second[0], reach=30.0)          # the deck above hides most of it from the laser
                if low.ok:
                    _deck_mesh(second[0], low, frame, others, 0.9, near[:0], mats, parapets=False)
            b = Bridge(poly, ribs=ribs, top=lev.at)
            b.parts = [p for k, mm in mats.items() if (p := mm.part("stone" if site.stone and k in ("side", "pier") else k, frame))]
            out.append(b)


def clear(scene: dict, bridges: list[Bridge], frame: Frame) -> None:
    """Take out trees and lamps that would stand on the ground and come up through a deck."""
    t = np.asarray(scene.get("trees") or [], dtype=float).reshape(-1, 5) / 100
    if len(t):
        x, y = frame.to_bng(t[:, 0], t[:, 1])
        top = _ground(frame, x, y) + t[:, 2]
        bad = np.zeros(len(t), bool)
        for b in bridges:
            i = np.flatnonzero(shapely.contains_xy(b.deck.buffer(0.5), x, y))
            if len(i):
                bad[i] |= top[i] > b.level(x[i], y[i]) - 1.0
        scene["trees"] = [v for q, v in enumerate(scene["trees"]) if not bad[q // 5]]
    poles = scene.get("poles")
    if poles:
        P = np.array([[p["x"], p["z"]] for p in poles], float) / 100
        x, y = frame.to_bng(P[:, 0], P[:, 1])
        on = np.zeros(len(P), bool)
        for b in bridges:
            i = np.flatnonzero(shapely.contains_xy(b.deck.buffer(0.5), x, y))
            if len(i):
                on[i] |= _ground(frame, x[i], y[i]) < b.level(x[i], y[i]) - 2.0
        scene["poles"] = [p for p, o in zip(poles, on) if not o]
