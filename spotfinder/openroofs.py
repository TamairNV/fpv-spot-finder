"""Roofs you can go under: petrol stations, canopies, bus stations, and train sheds with the tracks running through them.

The laser measures a roof, not what is under it, and every building is drawn with walls to the ground. Where the map says something is
only a roof (class `roof`, `carport`), or where a railway on the ground runs through a building, the walls go: what's left is the measured
roof with an underside, on posts. A train shed is opened over its tracks and platforms; the rest of the building stays as it was, with a
wall on that side. The posts are typical ones, at typical distances.

`br` parts of kind `cover` (docs/world-contract.md). After borders, before stations, safe to run again:

    python -m spotfinder.openroofs <region> <dir of squares> --write
    python -m spotfinder.openroofs <region> <dir of scenes> --web <the region's published folder> --sheds <dir of squares>-sheds.json --write"""
import argparse
import json
from pathlib import Path

import numpy as np
import shapely
from scipy.ndimage import distance_transform_edt, gaussian_filter, generic_filter

from .borders import faces_in
from .landmarks import write
from .roads import solid

KIND = "cover"
OPEN = ("roof", "carport")
SHED_M, PORTAL_M, DOOR_M = 9.0, 3.3, 5.2      # from the middle of a track: how far a train shed is open, a building over a track; and that opening's height
CLEAR_M = 3.6                                 # a roof lower than this over a track isn't over it
SHED_M2 = 900.0                               # a building with as much of it over tracks and platforms is a train shed, whatever the map calls it
THICK_M, POST_M, EVERY_M, INSET_M = 0.35, 0.14, 8.0, 0.9
UNDER_ROOF_M = 3.5                           # a bridge in a train shed this close under its roof is the roof
GRID_M = 2.5                                  # a train shed's roof: a height every so many metres
GRID = 0.001                                  # a millimetre: exact sums trip over nearly equal edges
LOW_M = 1.9                                   # nobody could walk under it: it stays as it is
TRACK_M = 2.3                                 # no post this near the middle of a track


def _tris(b: dict, cx: float, cy: float, zero: float) -> np.ndarray:
    """Its roof in BNG metres: (n, 3, 3)"""
    v = np.asarray(b["v"], float).reshape(-1, 3) / 100
    v = np.column_stack([v[:, 0] + cx, cy - v[:, 2], v[:, 1] + zero])
    return v[np.asarray(b["f"], int).reshape(-1, 3)]


def split(tris: np.ndarray, region) -> tuple[np.ndarray, np.ndarray]:
    """(the triangles inside the area, those outside), cut along its edge, heights kept"""
    region = shapely.make_valid(shapely.set_precision(region, GRID))
    shapely.prepare(region)
    flat = shapely.polygons(tris[:, :, :2])
    inside, near = shapely.contains(region, flat), shapely.intersects(region, flat)
    a, b = [tris[inside]], [tris[~near]]
    for t, g in zip(tris[near & ~inside], flat[near & ~inside]):
        if g.area < 1e-6:
            continue
        n = np.cross(t[1] - t[0], t[2] - t[0])
        if abs(n[2]) < 1e-9:
            continue
        for out, piece in ((a, shapely.intersection(g, region, grid_size=GRID)), (b, shapely.difference(g, region, grid_size=GRID))):
            for p in shapely.get_parts(piece):
                if p.geom_type != "Polygon" or p.area < 0.01:
                    continue
                for q in shapely.get_parts(shapely.constrained_delaunay_triangles(p)):
                    c = shapely.get_coordinates(q)[:3]
                    if (c[1, 0] - c[0, 0]) * (c[2, 1] - c[0, 1]) - (c[1, 1] - c[0, 1]) * (c[2, 0] - c[0, 0]) < 0:
                        c = c[::-1]
                    z = t[0, 2] - ((c[:, 0] - t[0, 0]) * n[0] + (c[:, 1] - t[0, 1]) * n[1]) / n[2]
                    out.append(np.column_stack([c, z])[None])
    return np.concatenate(a), np.concatenate(b)


class Roof:
    """Heights on a loose lot of roof triangles"""

    def __init__(self, tris):
        self.t, self.tree = tris, shapely.STRtree(shapely.polygons(tris[:, :, :2]))

    def at(self, xy, reach=0.0) -> np.ndarray:
        """The highest there (within reach, that of the nearest plane), nan beside it"""
        xy = np.atleast_2d(xy)
        z = np.full(len(xy), np.nan)
        for i, k in self.tree.query(shapely.points(xy), predicate="dwithin", distance=max(reach, 1e-3)).T:
            t = self.t[k]
            n = np.cross(t[1] - t[0], t[2] - t[0])
            if abs(n[2]) < 1e-6:
                continue
            h = t[0, 2] - ((xy[i, 0] - t[0, 0]) * n[0] + (xy[i, 1] - t[0, 1]) * n[1]) / n[2]
            z[i] = np.fmax(z[i], np.clip(h, t[:, 2].min() - 0.3, t[:, 2].max() + 0.3))
        return z


def vault(tris: np.ndarray, area) -> np.ndarray:
    """A train shed's roof as one smooth sheet over the whole of the area: in the scenes it's many pieces, with gaps and scraps between them"""
    x0, y0, x1, y1 = area.bounds
    nx, ny = int((x1 - x0) // GRID_M) + 3, int((y1 - y0) // GRID_M) + 3
    x, y = x0 - GRID_M / 2 + np.arange(nx) * GRID_M, y0 - GRID_M / 2 + np.arange(ny) * GRID_M
    gx, gy = np.meshgrid(x, y)
    z = Roof(tris).at(np.column_stack([gx.ravel(), gy.ravel()]), 0.3).reshape(ny, nx)
    # scraps that hang down, and masts: the middle one of the 5 x 5 round each
    z = generic_filter(z, lambda q: np.nanmedian(q) if np.isfinite(q).any() else np.nan, size=5, mode="nearest")
    if not np.isfinite(z).any():
        return tris
    i, j = distance_transform_edt(~np.isfinite(z), return_distances=False, return_indices=True)
    z = gaussian_filter(z[i, j], 0.7, mode="nearest")
    a, b = np.meshgrid(np.arange(nx - 1), np.arange(ny - 1))
    a, b = a.ravel(), b.ravel()
    p = lambda i, j: np.column_stack([x[i], y[j], z[j, i]])  # noqa: E731
    t = np.concatenate([np.stack([p(a, b), p(a + 1, b), p(a + 1, b + 1)], 1), np.stack([p(a, b), p(a + 1, b + 1), p(a, b + 1)], 1)])
    return split(t[shapely.intersects(area, shapely.polygons(t[:, :, :2]))], area)[0]


def shape_of(tris):
    """The ground plan, small gaps between the triangles closed"""
    g = shapely.union_all(shapely.buffer(shapely.polygons(tris[:, :, :2]), 0.03, join_style="mitre"), grid_size=GRID).buffer(-0.03, join_style="mitre")
    g = shapely.make_valid(shapely.set_precision(g.simplify(0.01), 0.01))          # files hold whole centimetres
    return [p for p in shapely.get_parts(g) if p.geom_type == "Polygon" and p.area > 0.5]


def rim(ring, tris, roof) -> np.ndarray:
    """A plan's ring with heights: its corners, and where the roof's height turns along a straight side (the top of a gable)"""
    c, v = shapely.get_coordinates(ring.simplify(0.02)), np.unique(np.round(tris[:, :, :2].reshape(-1, 2), 3), axis=0)
    out = []
    for a, b in zip(c, c[1:]):
        d = b - a
        long = np.hypot(*d)
        t = (v - a) @ d / long**2
        on = (np.abs((v - a) @ [-d[1], d[0]]) / long < 0.1) & (t * long > 0.05) & ((1 - t) * long > 0.05)
        p = a + d * np.concatenate([[0], np.unique(np.round(t[on], 4)), [1]])[:, None]
        p = np.column_stack([p, roof.at(p, 0.1)])
        p = p[np.isfinite(p[:, 2]) | (np.arange(len(p)) == 0) | (np.arange(len(p)) == len(p) - 1)]
        out.append(p[0])
        for k in range(1, len(p) - 1):          # only where it isn't in line with the last one and the next
            u, w = out[-1], p[k + 1]
            e = np.hypot(*(p[k, :2] - u[:2])) / max(1e-9, np.hypot(*(w[:2] - u[:2])))
            if not abs(p[k, 2] - (u[2] + (w[2] - u[2]) * e)) < 0.03:
                out.append(p[k])
    return np.array([*out, out[0]])


def cover(tris: np.ndarray, box, under=None) -> tuple[np.ndarray, np.ndarray]:
    """The roof, its underside and its edge as (corners, faces). under: that high its underside lies, flat (a building over a track)"""
    v, f = [], []

    def add(t):
        f.append(len(v) + np.arange(3))
        v.extend(t)

    low = (lambda z: z - THICK_M) if under is None else (lambda z: np.minimum(z - THICK_M, under))
    for t in tris:
        add(t)
        add(np.column_stack([t[:, :2], low(t[:, 2])])[::-1])
    roof = Roof(tris)
    for p in shape_of(tris):
        for ring in (p.exterior, *p.interiors):
            c = rim(ring, tris, roof)
            c, z = c[:, :2], c[:, 2]
            for i in range(len(c) - 1):
                a, b, za, zb = c[i], c[i + 1], z[i], z[i + 1]
                if not np.isfinite(za + zb) or any(abs(a[k % 2] - e) < 0.03 and abs(b[k % 2] - e) < 0.03 for k, e in enumerate(box)):
                    continue          # the roof goes on in the next square
                q = np.array([[*a, za], [*b, zb], [*a, low(za)], [*b, low(zb)]])
                add(q[[0, 1, 2]])
                add(q[[1, 3, 2]])
    return np.array(v), np.array(f)


def post(x, y, top, foot, r=POST_M):
    c = np.array([[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]])
    v = np.concatenate([np.column_stack([c, np.full(4, foot)]), np.column_stack([c, np.full(4, top)])])
    f = [q for i in range(4) for j in [(i + 1) % 4] for q in ([i, j, i + 4], [j, j + 4, i + 4])]
    return v, np.array(f)


def round_edge(plan) -> np.ndarray:
    """Where a free-standing roof's posts go: a little in from its corners and along its sides; one row down the middle if it's narrow"""
    g = plan.simplify(0.4)
    inner = g.buffer(-INSET_M, join_style="mitre")
    out = []
    if inner.is_empty or inner.area < 0.15 * g.area:
        r = shapely.get_coordinates(shapely.minimum_rotated_rectangle(g))[:4]
        a, b = (r[0] + r[1]) / 2, (r[2] + r[3]) / 2
        c, d = (r[1] + r[2]) / 2, (r[3] + r[0]) / 2
        a, b = (a, b) if np.hypot(*(a - b)) > np.hypot(*(c - d)) else (c, d)
        n = max(1, int(np.hypot(*(a - b)) // EVERY_M))
        out = [a + (b - a) * (k + 0.5) / n if n == 1 else a + (b - a) * (0.08 + 0.84 * k / (n - 1)) for k in range(n)]
    else:
        for p in shapely.get_parts(inner):
            c = shapely.get_coordinates(p.exterior.simplify(0.5))
            for a, b in zip(c, c[1:]):
                n = max(1, round(np.hypot(*(b - a)) / EVERY_M))
                out += [a + (b - a) * k / n for k in range(n)]
    kept = []
    for q in out:
        if g.contains(shapely.Point(q)) and all(np.hypot(*(q - o)) > 2.5 for o in kept):
            kept.append(q)
    return np.array(kept).reshape(-1, 2)


def down_platforms(platforms) -> np.ndarray:
    """A train shed's: down the middle of each platform"""
    out = []
    for shape, track, side in platforms:
        s = np.arange(3.0, track.length, EVERY_M * 1.25)
        p = shapely.get_coordinates(shapely.line_interpolate_point(track, s))
        d = shapely.get_coordinates(shapely.line_interpolate_point(track, np.minimum(track.length, s + 1))) - p
        n = np.column_stack([-d[:, 1], d[:, 0]]) * side / np.maximum(1e-6, np.hypot(*d.T))[:, None]
        cut = shapely.intersection(shapely.linestrings(np.stack([p, p + n * 16], 1)), shape)
        out += [shapely.get_coordinates(shapely.line_interpolate_point(c, 0.6, normalized=True))[0] for c in cut if c.geom_type == "LineString" and c.length > 1.5]
    kept = []
    for q in out:
        if all(np.hypot(*(q - o)) > 4 for o in kept):
            kept.append(q)
    return np.array(kept).reshape(-1, 2)


def walls(tris) -> list[list[tuple]]:
    """Wall rings of what's left of a building, as in the scene file, in BNG metres: [[(x, y, top), ...]]"""
    roof, out = Roof(tris), []
    for p in shape_of(tris):
        for k, ring in enumerate((p.exterior, *p.interiors)):
            c = rim(ring, tris, roof)[:-1]
            if shapely.is_ccw(ring) != (k == 0):
                c = c[::-1]
            c = c[np.isfinite(c[:, 2])]
            if len(c) >= 3:
                out.append([tuple(q) for q in c])
    return out


class Region:
    """What the map knows: roofs, tracks, platforms, and the posts they get"""

    def __init__(self, roofs, tracks, platforms, ground, buildings=()):
        self.roofs, self.ground, self.platforms = shapely.STRtree(roofs), ground, platforms
        self.failed, self.pieces, self.sheds, self.gather = 0, {}, {}, False
        self.tracks = shapely.STRtree(np.array(list(tracks), dtype=object))
        posts = [round_edge(g) for g in roofs]
        self.posts = np.concatenate(posts) if posts else np.zeros((0, 2))
        self.stand = down_platforms(platforms)
        self.shapes = shapely.STRtree([p[0] for p in platforms])
        # judged by the whole building: in the scenes it's in pieces, one for each roof
        self.through = []
        b = np.array([p for g in buildings for p in shapely.get_parts(shapely.make_valid(g)) if p.geom_type == "Polygon" and p.area > 1], dtype=object)
        for i in np.unique(self.tracks.query(b, predicate="intersects")[0]) if len(b) and len(self.tracks) else ():
            try:
                got = self.over_tracks(b[i])
            except shapely.errors.GEOSException:
                got, self.failed = None, self.failed + 1
            if got:
                self.through.append((b[i], *got))
        self.halls = shapely.STRtree([t[0] for t in self.through])

    def near(self, box):
        return bool(len(self.roofs.query(box)) or len(self.tracks.query(box)) or len(self.halls.query(box)))

    def build(self):
        """The sheds' roofs, from the pieces found in every square; one made before stays (what's left of its pieces is a scrap)"""
        self.gather = False
        for i, t in self.pieces.items():
            if i in self.sheds:
                continue
            t = vault(np.concatenate(t), shapely.make_valid(self.through[i][1]))
            v, f = cover(t, (1e9,) * 4)
            roof = Roof(t)
            at = self.stand[shapely.contains_xy(self.through[i][1], self.stand)]
            for q, h, g in zip(at, roof.at(at), self.ground(at[:, 0], at[:, 1])) if len(at) else ():
                if h > g + LOW_M and not len(self.tracks.query(shapely.Point(q), predicate="dwithin", distance=TRACK_M)):
                    pv, pf = post(*q, h - THICK_M / 2, g - 0.3)
                    v, f = np.concatenate([v, pv]), np.concatenate([f, pf + len(v)])
            self.sheds[i] = (np.round(v, 3), f)          # as in the file, so that the spots' is the same

    def name(self, i) -> str:
        c = self.through[i][0].centroid
        return f"{c.x:.1f},{c.y:.1f}"

    def keep(self, sheds: dict):
        """Roofs made in an earlier run over the squares"""
        for i in range(len(self.through)):
            if self.name(i) in sheds:
                v, f = sheds[self.name(i)]
                self.sheds[i] = np.array(v, float).reshape(-1, 3), np.array(f, int).reshape(-1, 3)

    def way(self, plan):
        """over_tracks() for a piece of a building: that of the building it belongs to, and which that is"""
        for i in self.halls.query(plan, predicate="intersects"):
            whole, area, shed = self.through[i]
            if whole.buffer(1).intersection(plan).area > 0.5 * plan.area:
                return (area, shed, i) if area.intersection(plan).area > 1 else None
        got = self.over_tracks(plan)
        return got and (*got, None)

    def over_tracks(self, plan):
        """(the part of a building that's open, whether it's a train shed) or None"""
        lines = self.tracks.geometries[self.tracks.query(plan, predicate="intersects")]
        if not len(lines) or shapely.length(shapely.intersection(shapely.union_all(lines), plan.buffer(-0.5))) < 4:
            return None
        flat = [self.platforms[i][0] for i in self.shapes.query(plan, predicate="intersects")]
        wide = shapely.union_all([*shapely.buffer(lines, SHED_M, cap_style="flat"), *shapely.buffer(flat, 2.0)])
        shed = wide.intersection(plan).area > SHED_M2
        g = wide if shed else shapely.union_all([*shapely.buffer(lines, PORTAL_M, cap_style="flat"), *shapely.buffer(flat, 0.3)])
        close = 10 if shed else 3          # nothing is left standing between two tracks
        g = g.buffer(close).buffer(-close).simplify(0.2)
        g = shapely.intersection(shapely.make_valid(g), plan.buffer(1), grid_size=GRID)
        rest = [p for p in shapely.get_parts(shapely.difference(plan, g, grid_size=GRID)) if 0.05 < p.area < (150 if shed else 6)]          # slivers go with it
        return shapely.union_all([g, *shapely.buffer(rest, 0.05)], grid_size=GRID), shed


def open_one(b: dict, region: Region, box, cx: float, cy: float, zero: float, floor: list):
    """(the parts of its roof and the posts, what stays of the building) or None: it stays as it is"""
    keep, parts = [], []
    if not b.get("f"):
        return None
    only = b.get("k") in OPEN
    v = np.asarray(b["v"], float).reshape(-1, 3) / 100
    lo, hi = v.min(0), v.max(0)
    hull = shapely.box(lo[0] + cx, cy - hi[2], hi[0] + cx, cy - lo[2])
    if not (only or len(region.tracks.query(hull, predicate="intersects")) or len(region.halls.query(hull, predicate="intersects"))):
        return None
    tris = _tris(b, cx, cy, zero)
    plan = shapely.make_valid(shapely.union_all(shape_of(tris), grid_size=GRID))
    if plan.is_empty:
        return None
    foot = lambda q: region.ground(q[:, 0], q[:, 1])  # noqa: E731
    if only:
        inside, rest, under, at = tris, tris[:0], None, region.posts
        mid = np.array([plan.representative_point().coords[0]])
        if not np.median(tris[:, :, 2]) - foot(mid)[0] > LOW_M:
            return None
    else:
        got = region.way(plan)
        if got is None:
            return None
        area, shed, hall = got
        inside, rest = split(tris, area)
        line = shapely.intersection(shapely.union_all(region.tracks.geometries[region.tracks.query(plan, predicate="intersects")]), plan)
        q = shapely.get_coordinates(shapely.segmentize(line, 3.0)) if line.length > 1 else inside.mean(1)[:, :2]
        level = np.nanmedian(foot(q)) if len(q) else np.nan
        if not len(inside) or not np.nanmedian(Roof(inside).at(q, 0.3)) > level + CLEAR_M:
            return None          # lower than a train: the track is on top of it, or it's gone since
        under, at = (None, region.stand) if shed else (max(level + DOOR_M, 0), np.zeros((0, 2)))
        if not shed and np.nanmedian(inside[:, :, 2]) < under + THICK_M:
            under = None
    if only or shed:
        floor.append(shapely.union_all(shape_of(inside), grid_size=GRID) if len(inside) else shapely.Polygon())
    if not only and shed and hall is not None and (region.gather or int(hall) in region.sheds):          # its roof is made as one
        if region.gather:
            region.pieces.setdefault(int(hall), []).append(inside)
        parts.append(int(hall))
    else:
        parts.append(cover(inside, box, under))
    roof = Roof(inside)
    at = at[:0] if parts and isinstance(parts[0], int) else at
    at = at[(at[:, 0] >= box[0]) & (at[:, 0] < box[2]) & (at[:, 1] >= box[1]) & (at[:, 1] < box[3])]
    z = roof.at(at) if len(at) else np.zeros(0)
    for q, h, g in zip(at, z, foot(at) if len(at) else ()):
        if h > g + LOW_M and not len(region.tracks.query(shapely.Point(q), predicate="dwithin", distance=TRACK_M)):
            parts.append(post(*q, h - THICK_M / 2, g - 0.3))
    left = shape_of(rest) if len(rest) else []
    whose = shapely.STRtree(left).query(shapely.points(rest.mean(1)[:, :2]), predicate="dwithin", distance=0.05) if left else np.zeros((2, 0), int)
    for i in range(len(left)):          # a building each
        mine = rest[np.unique(whose[0][whose[1] == i])]
        rings = walls(mine) if len(mine) else []
        if not rings:
            continue
        p = mine.reshape(-1, 3)
        at_, inv = np.unique(np.round(np.column_stack([p[:, 0] - cx, p[:, 2] - zero, cy - p[:, 1]]) * 100).astype("int64"), axis=0, return_inverse=True)
        f = inv.reshape(-1, 3)
        f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
        new = {k: x for k, x in b.items() if k != "o"}
        new.update(t="complex", v=at_.ravel().tolist(), f=f.ravel().tolist(), ridge=int(at_[:, 1].max()),
                   w=[[int(round(c)) for x, y, h in q for c in ((x - cx) * 100, (cy - y) * 100, (h - zero) * 100)] for q in rings])
        new["eave"] = min(new["ridge"], max(new["base"], int(np.median(new["w"][0][2::3]))))
        new.setdefault("s", [round((plan.centroid.x - cx) * 100), round((cy - plan.centroid.y) * 100), b["ridge"] - b["base"]])          # one colour
        on = [o for o in b.get("o") or [] if left[i].contains(shapely.Point(o[1] / 100 + cx, cy - o[2] / 100))]          # its chimneys
        if on:
            new["o"] = on
        keep.append(new)
    return parts, keep


def same(a: dict, b: dict) -> bool:
    """Whether two parts fill the same box, to 3 cm"""
    p, q = (np.asarray(o["v"], int).reshape(-1, 3) for o in (a, b))
    return len(p) > 0 and max(np.abs(p.min(0) - q.min(0)).max(), np.abs(p.max(0) - q.max(0)).max()) <= 3


def no_roof_deck(part: dict, area, roof, cx: float, cy: float, zero: float):
    """A bridge's part without what lies in a shed as high as its roof: a footbridge there got the height of the roof over it"""
    if part["k"] not in ("deck", "side", "pier", "arch", "truss"):
        return part
    v, f = np.asarray(part["v"], float).reshape(-1, 3) / 100, np.asarray(part["f"], int).reshape(-1, 3)
    c = v[f].mean(1)
    at = np.column_stack([c[:, 0] + cx, cy - c[:, 2]])
    on = shapely.contains_xy(area, at)
    if not on.any():
        return part
    z = roof.at(at[on], 0.3)
    on[on] = v[f[on]][:, :, 1].max(1) + zero > np.where(np.isfinite(z), z, np.nanmedian(z)) - UNDER_ROOF_M          # a lower one may run under it
    if not on.any():
        return part
    if on.all():
        return None
    use, inv = np.unique(f[~on], return_inverse=True)
    v = np.asarray(part["v"], int).reshape(-1, 3)[use]
    return {**part, "v": v.ravel().tolist(), "f": inv.ravel().tolist()}


def opened(scene: dict, region: Region, cx: float, cy: float, zero: float) -> int:
    """In one scene; how many buildings were opened. Twice for a shed: once with region.gather on a copy, then region.build(), then for good"""
    half = scene["size"] / 200
    box, keep, parts, done, floor = (cx - half, cy - half, cx + half, cy + half), [], [], 0, []
    for b in scene.get("b") or []:
        try:
            got = open_one(b, region, box, cx, cy, zero, floor)
        except shapely.errors.GEOSException:          # a shape that can't be cut: rather a solid one than none
            got, region.failed = None, region.failed + 1
        if got is None:
            keep.append(b)
            continue
        parts += got[0]
        keep += got[1]
        done += 1
    parts = [q for q in parts if not isinstance(q, int)]
    if region.gather:
        return done
    half_cm = scene["size"] // 2
    # a shed's roof wherever it reaches, also over a gap between its pieces
    for i in sorted(set(region.halls.query(shapely.box(*box), predicate="intersects").tolist()) & set(region.sheds)):
        a, t = region.sheds[i]
        q = np.round(np.column_stack([a[:, 0] - cx, a[:, 2] - zero, cy - a[:, 1]]) * 100).astype("int64")
        p = faces_in({"k": KIND, "v": q.ravel().tolist(), "f": t.ravel().tolist()}, (-half_cm, -half_cm, half_cm, half_cm))
        if not p or any(o["k"] == KIND and same(o, p) for o in scene.get("br") or []):
            continue          # it's there from an earlier run
        scene["br"] = [o for b in scene.get("br") or [] if (o := no_roof_deck(b, region.through[i][1], Roof(a[t]), cx, cy, zero))] + [p]
        floor.append(region.through[i][1])
        done += 1
    if not done:
        return 0
    scene["b"] = keep
    if zero == 0 and floor:          # squares only: the page paints the ground from them, inside a spot too
        g = shapely.make_valid(shapely.intersection(shapely.union_all(floor, grid_size=GRID).buffer(0.4).buffer(-0.4).simplify(0.2), shapely.box(*box), grid_size=GRID))
        flat = [np.round((shapely.get_coordinates(q.exterior)[:-1] - [cx, cy]) * [10, -10]).astype(int).ravel().tolist() for q in solid(g) if q.area > 2]
        if flat:
            scene["fl"] = [*scene.get("fl", []), *flat]
    if not parts:
        return done
    v, f, n = [], [], 0
    for a, t in parts:
        v.append(a)
        f.append(t + n)
        n += len(a)
    v = np.round(np.column_stack([(q := np.concatenate(v))[:, 0] - cx, q[:, 2] - zero, cy - q[:, 1]]) * 100).astype("int64")
    v, inv = np.unique(v, axis=0, return_inverse=True)
    f = inv.reshape(-1)[np.concatenate(f)]
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
    scene.setdefault("br", []).append({"k": KIND, "v": v.ravel().tolist(), "f": f.ravel().tolist()})
    return done


def load(region) -> Region:
    from . import stations
    from .quays import Heights
    from .sources import overture
    b = overture.load_layer(region, "buildings")
    platforms, tracks = stations.load(region)
    roofs = [p for g in b.geometry[b["class"].isin(OPEN)].values for p in shapely.get_parts(g) if p.geom_type == "Polygon"]
    return Region(roofs, tracks.geometries, [p[:3] for p in platforms], Heights(region.cache_dir / "dtm_5m.tif").at, b.geometry.values)


def main(argv=None) -> None:
    from .config import load_region
    from .scene3d import discover_previews
    from .scene_frame import Frame
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--sheds", type=Path, help="train sheds' roofs, as written beside the squares (<squares>-sheds.json)")
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    if not (a.dir / "index.json").exists() and not a.web:
        ap.error("spots need --web: their centres and ground are there")
    known = load(load_region(a.region))
    if a.web:
        places = [(k, f.cx, f.cy, f.ground_min, f.half) for k, f in ((k, Frame.from_preview(s.png, s.preview, s.cx, s.cy)) for k, s in discover_previews(a.web).items())]
    else:
        places = [(k, *(int(t) * 320 + 160.0 for t in k.split("_")), 0.0, 160.0) for k in json.loads((a.dir / "index.json").read_text())["tiles"]]
    # a train shed lies across squares: its pieces from all of them first, then one roof. The spots get the same one
    kept = a.sheds or a.dir.with_name(a.dir.name + "-sheds.json")
    if a.web:
        known.keep(json.loads(kept.read_text()) if kept.exists() else {})
    else:
        known.keep(json.loads(kept.read_text()) if kept.exists() else {})          # a second run
        known.gather = True
        for k, cx, cy, zero, half in sorted(places):
            if (a.dir / f"{k}.json").exists() and len(known.halls.query(shapely.box(cx - half, cy - half, cx + half, cy + half))):
                opened(json.loads((a.dir / f"{k}.json").read_text()), known, cx, cy, zero)
        known.build()
        if known.sheds and a.write:
            kept.write_text(json.dumps({known.name(i): [v.ravel().tolist(), f.ravel().tolist()] for i, (v, f) in known.sheds.items()}))
    files = n = 0
    for k, cx, cy, zero, half in sorted(places):
        f = a.dir / f"{k}.json"
        if not f.exists() or not known.near(shapely.box(cx - half, cy - half, cx + half, cy + half)):
            continue
        s = json.loads(f.read_text())
        got = opened(s, known, cx, cy, zero)
        files, n = files + bool(got), n + got
        if got and a.write:
            write(f, s)
    print(f"{n} roofs opened in {files} files, {known.failed} couldn't be cut{'' if a.write else ' (nothing written)'}")


if __name__ == "__main__":
    main()
