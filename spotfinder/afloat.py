"""What stands in the water away from any bridge: jetties, boats and ships. The laser has only their tops, so everything came out as
a solid block. The tops stay where they were measured; posts, hulls and cabins are typical ones. Called by waterside.py."""
from __future__ import annotations

import numpy as np
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from .bridges import _hexa
from .scene_frame import cm

TOUCH_M = 0.7
JETTY_TOP_M = 7.5      # above the water the laser saw, often at low tide
JETTY_M2, JETTY_LONG_M, FLAT_M = 60.0, 20.0, 1.0
SLAB_M, POST_M, EVERY_M = 0.45, 0.35, 5.0
BOAT_M, BEAM_M, BOAT_TOP_M = (4.5, 25.0), (1.4, 7.0), 9.0
SHIP_M, SHIP_BEAM_M, SHIP_TOP_M = 35.0, (8.0, 45.0), 7.5
SHIP_SLIM = 12.0       # times as long as it's wide at the most: anything slimmer is a pier
KINDS = ("jetty", "hull", "cabin")
# a boat from above: along it (stern to bow), half its width there
PLAN = ((-0.5, 0.38), (-0.3, 0.48), (0.0, 0.5), (0.22, 0.42), (0.38, 0.24), (0.5, 0.02))


class Loose:
    def __init__(self):
        self.v, self.f, self.n = [], [], 0

    def add(self, v, f) -> None:
        self.v.append(np.asarray(v, float))
        self.f.append(np.asarray(f, int).reshape(-1, 3) + self.n)
        self.n += len(self.v[-1])

    def part(self, kind: str) -> dict:
        return {"k": kind, "v": cm(np.concatenate(self.v).ravel()), "f": np.concatenate(self.f).ravel().tolist()}


def box(mesh: Loose, x, z, ax, long, wide, y0, y1) -> None:
    """ax: unit vector along it, on the ground."""
    ax, nx = np.asarray(ax) * long / 2, np.array([-ax[1], ax[0]]) * wide / 2
    c = [[*(np.array([x, z]) + s * ax + t * nx), y] for s in (-1, 1) for t in (-1, 1) for y in (y1, y0)]
    v, f = _hexa([[a, b, y] for a, b, y in c])
    mesh.add(v[:, [0, 2, 1]], f[:, ::-1])               # x, z, y -> x, y, z turns the faces over


def jetty(mesh: Loose, poly, top: float, water: float) -> None:
    """A planked deck on posts: you can fly under it."""
    poly = shapely.orient_polygons(poly)
    for t in shapely.get_parts(shapely.constrained_delaunay_triangles(poly)):
        c = np.asarray(shapely.orient_polygons(t).exterior.coords)[:3]
        # counter-clockwise in x, z with z south is clockwise from above
        mesh.add(np.c_[c[:, 0], np.full(3, top), c[:, 1]], [0, 2, 1])
        mesh.add(np.c_[c[:, 0], np.full(3, top - SLAB_M), c[:, 1]], [0, 1, 2])
    for ring in (poly.exterior, *poly.interiors):
        c = np.asarray(ring.coords)
        for a, b in zip(c, c[1:]):
            mesh.add([[a[0], top, a[1]], [b[0], top, b[1]], [b[0], top - SLAB_M, b[1]], [a[0], top - SLAB_M, a[1]]], [[0, 1, 2], [0, 2, 3]])
    if top - SLAB_M < water + 0.4:
        return
    r = np.asarray(shapely.minimum_rotated_rectangle(poly).exterior.coords)
    e = np.diff(r, axis=0)[:2]
    n = np.hypot(*e.T)
    ax = e[n.argmax()] / n.max()
    nx, o, inner = np.array([-ax[1], ax[0]]), r[:4].mean(0), poly.buffer(-0.5)
    across = max(1, round((n.min() - 1.0) / EVERY_M))
    s = np.arange(-n.max() / 2 + 0.8, n.max() / 2, EVERY_M)
    for u in s:
        for w in (np.linspace(-1, 1, across + 1) * (n.min() / 2 - 0.6) if n.min() > 1.6 else (0.0,)):
            p = o + ax * u + nx * w
            if shapely.contains_xy(inner, *p):
                box(mesh, *p, ax, POST_M, POST_M, water - 1.5, top - SLAB_M + 0.02)


def boat(hull: Loose, cabin: Loose, at, ax, long: float, wide: float, water: float, high: float) -> None:
    ax, nx = np.asarray(ax), np.array([-ax[1], ax[0]])
    board = float(np.clip(0.09 * long, 0.45, 1.5))
    rows = []
    for y, k, rise in ((water - 0.3, 0.72, 0.0), (water + board, 1.0, 0.35)):        # narrower at the water, the bow a little higher
        p = [(u, s * h * k) for s, plan in ((1, PLAN), (-1, PLAN[::-1])) for u, h in plan]
        rows.append([[*(np.asarray(at) + ax * u * long + nx * w * wide), y + rise * board * max(0, u) * 2] for u, w in p])
    n = len(rows[0])
    v = np.array(rows[0] + rows[1])[:, [0, 2, 1]]
    side = [q for i in range(n) for j in [(i + 1) % n] for q in ((i, j, n + j), (i, n + j, n + i))]
    hull.add(v, side + [(0, i + 1, i) for i in range(1, n - 1)] + [(n, n + i, n + i + 1) for i in range(1, n - 1)])
    tall = min(high - board, 2.1 if long < 12 else 2.8)
    if tall > 0.5:
        c = np.asarray(at) - ax * 0.06 * long
        box(cabin, *c, ax, 0.36 * long, 0.62 * wide, water + board, water + board + tall)
    if high > board + tall + 1.5 and long > 6:            # a yacht's mast
        box(hull, *(np.asarray(at) + ax * 0.08 * long), ax, 0.14, 0.14, water + board, water + high)


def footprint(v: np.ndarray, f):
    """From above, with its corners cut in and its holes: a jetty is often an L."""
    hull = shapely.convex_hull(shapely.multipoints(v[:, [0, 2]]))
    if f:
        t = v[np.asarray(f, int).reshape(-1, 3)][:, :, [0, 2]]
        p = shapely.polygons(t)
        p = p[shapely.area(p) > 0.01]
        if len(p):
            u = shapely.union_all(shapely.buffer(p, 0.02, join_style="mitre"))
            if u.area > 0.2 * hull.area:
                return u
    return hull


def dress(scene: dict, loose: list[int], ground, sea, half: float, wet=lambda x, z: np.ones(np.shape(x), bool), mapped=frozenset()) -> dict:
    """loose: which parts stand in water away from a bridge. sea(points) -> which lie in the open sea, where a pier is of stone.
    mapped: the parts on a pier the map has: never a boat."""
    got = {"jetties": 0, "boats": 0, "ships": 0}
    if not loose:
        return got
    b = scene["b"]
    v = [np.asarray(b[i]["v"], float).reshape(-1, 3) / 100 for i in loose]
    g = np.array([footprint(q, b[i].get("f")) for q, i in zip(v, loose)], dtype=object)
    top = np.array([max(b[i]["eave"], b[i]["ridge"]) / 100 for i in loose])
    c = shapely.centroid(g)
    dx, dz = (q.ravel() for q in np.meshgrid(np.arange(-24, 25, 6.0), np.arange(-24, 25, 6.0)))

    def surface(x, z) -> float:
        """The ground model climbs to the quay already some metres out: the water is as low as it gets round here."""
        on = wet(x + dx, z + dz)
        return float(np.min(ground(x + dx[on], z + dz[on]))) if on.any() else float(ground(x, z))

    water = np.array([surface(x, z) for x, z in zip(shapely.get_x(c), shapely.get_y(c))])
    i, j = shapely.STRtree(g).query(g, predicate="dwithin", distance=TOUCH_M)
    n, lab = connected_components(coo_matrix((np.ones(len(i)), (i, j)), shape=(len(g), len(g))), directed=False)
    area, gone, mesh = np.maximum(shapely.area(g), 0.01), set(), {k: Loose() for k in KINDS}
    for q in range(n):
        m = np.flatnonzero(lab == q)
        u = shapely.union_all(g[m])
        r = shapely.minimum_rotated_rectangle(u)
        if r.geom_type != "Polygon":
            continue
        e = np.diff(np.asarray(r.exterior.coords), axis=0)[:2]
        long, wide = np.hypot(*e.T).max(), np.hypot(*e.T).min()
        ax = e[np.hypot(*e.T).argmax()] / long
        level, h = float(np.median(water[m])), top[m] - np.median(water[m])
        mean, at = float((area[m] * h).sum() / area[m].sum()), np.asarray(r.centroid.coords[0])
        if long >= SHIP_M and SHIP_BEAM_M[0] <= wide <= SHIP_BEAM_M[1] and long < SHIP_SLIM * wide and mean > SHIP_TOP_M and u.area > 0.6 * r.area:
            for k in m:
                b[loose[k]]["k"], b[loose[k]]["m"] = "ship", "metal"
            got["ships"] += 1
        elif 0.8 < mean < JETTY_TOP_M and (u.area > JETTY_M2 or long > JETTY_LONG_M):
            if sea(at):
                continue
            o = np.argsort(h)
            flat = float(h[o][np.searchsorted(np.cumsum(area[m][o]), area[m].sum() / 2)])            # the height most of it has
            on = m[np.abs(h - flat) < FLAT_M]
            deck = shapely.union_all(g[on]).buffer(0.4, join_style="mitre").buffer(-0.4, join_style="mitre").simplify(0.3)
            for p in shapely.get_parts(deck):
                if p.geom_type == "Polygon" and p.area > 1:
                    jetty(mesh["jetty"], p, level + flat, level)
            gone |= {loose[k] for k in on}
            got["jetties"] += 1
        elif not mapped.intersection(loose[k] for k in m) and BOAT_M[0] <= long <= BOAT_M[1] and BEAM_M[0] <= wide <= BEAM_M[1] and long > 1.7 * wide and 0.4 < mean < BOAT_TOP_M \
                and np.abs(at).max() < half - long / 2:
            way = 1 if (int(at[0] * 7) + int(at[1] * 13)) % 2 else -1
            boat(mesh["hull"], mesh["cabin"], at, ax * way, long, wide, level, float(h.max()))
            gone |= {loose[k] for k in m}
            got["boats"] += 1
    if gone:
        scene["b"] = [p for k, p in enumerate(b) if k not in gone]
        scene["br"] = [*(scene.get("br") or []), *(mesh[k].part(k) for k in KINDS if mesh[k].n)]
    return got
