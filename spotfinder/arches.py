"""The arches of masonry railway viaducts. The laser looks down: it seldom sees an arch, but it does show where the piers stand. No
ground is hit beside a pier's foot, and now and then the pier itself is. The spacing and the place of the piers that explain this best are
taken if they do so better than the same measurements shuffled; else the arches are typical ones (docs/world-contract.md, "Arches")."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import shapely

from .sources import osm, overture

_maps: dict = {}
LOW_M = 4.0          # less room than this under the deck: a wall, no arch
MIN_M = 6.5          # at least this high somewhere, or it isn't a viaduct
BANK_M = 8.0         # a deck that ends higher up than this was cut off there, by the edge of what we look at
RING_M = 0.9         # stone over the top of an arch, under the deck's own depth
RANGES = ((8.0, 24.1), (26.0, 40.1))          # pier to pier; apart, or the many wide ones drown the narrow ones
SURE, TRIES = 0.95, 30                         # the row of piers must beat this share of shuffled measurements
WIDE_WATER_M = 70.0                            # over that much water it's an iron bridge, unless its piers were seen
SEEN_LEVELS = 0.45   # of the heights a pier could be hit at


@dataclass
class Profile:
    """The bridge along its length, a row a metre."""
    s: np.ndarray        # metres along
    left: np.ndarray     # the deck's edges there, BNG
    right: np.ndarray
    top: np.ndarray      # underside of the deck, metres above sea
    floor: np.ndarray    # the ground, the lowest across
    axis: np.ndarray
    origin: np.ndarray


def profile(poly, level, ground, thick: float) -> Profile | None:
    r = shapely.get_coordinates(shapely.minimum_rotated_rectangle(poly))
    e = np.diff(r, axis=0)
    ax = e[np.argmax(np.hypot(*e.T))]
    ax = ax / np.hypot(*ax)
    nx, o = np.array([-ax[1], ax[0]]), r[:4].mean(0)
    along = (shapely.get_coordinates(poly) - o) @ ax
    s = np.arange(np.ceil(along.min()) + 0.5, np.floor(along.max()))
    if len(s) < 12:
        return None
    mid = o + s[:, None] * ax
    cut = shapely.intersection(poly.buffer(-0.12), shapely.linestrings(np.stack([mid - nx * 90, mid + nx * 90], 1)))
    ends = np.full((len(s), 2, 2), np.nan)
    for i, c in enumerate(cut):
        parts = [p for p in shapely.get_parts(c) if p.geom_type == "LineString" and p.length > 1.5]
        if parts:
            p = shapely.get_coordinates(max(parts, key=lambda g: g.length))[[0, -1]]
            ends[i] = p[np.argsort((p - o) @ nx)]
    middle = ends.mean(1)
    fine = np.isfinite(middle).all(1)
    if fine.sum() < 12:
        return None
    z = np.full(len(s), np.nan)
    z[fine] = level(middle[fine])
    known = np.isfinite(z)
    if known.sum() < 0.5 * len(s):
        return None
    z = np.interp(s, s[known], z[known])
    g = np.full(len(s), np.nan)
    g[fine] = np.min([ground(*(ends[fine, 0] * (1 - w) + ends[fine, 1] * w).T) for w in (0, 0.5, 1)], axis=0)
    keep = fine & np.isfinite(g)
    if not keep.all():                                       # one run without holes: the longest
        run = max(np.split(np.arange(len(s)), np.flatnonzero(np.diff(keep.astype(int))) + 1), key=lambda q: len(q) * keep[q[0]])
        s, ends, z, g = s[run], ends[run], z[run], g[run]
    return Profile(s, ends[:, 0], ends[:, 1], z - thick, g, ax, o)


def evidence(p: Profile, poly, near: np.ndarray, hard: np.ndarray, crossing=()) -> np.ndarray:
    """A number a metre: over 0 where something stands under the deck, below 0 where the ground was seen, 0 where nobody knows."""
    n, s0 = len(p.s), p.s[0] - 0.5
    room = p.top - p.floor

    def bins(q):
        b = np.floor((q[:, :2] - p.origin) @ p.axis - s0).astype(int)
        ok = (b >= 0) & (b < n)
        return q[ok], b[ok]

    q, b = bins(near)
    low = (np.abs(q[:, 2] - p.floor[b]) < 1.3) & (q[:, 2] < p.top[b] - 3)
    q, b = q[low], b[low]
    inside = shapely.contains_xy(poly.buffer(-0.2), q[:, 0], q[:, 1])
    by = ~shapely.contains_xy(poly.buffer(1.5), q[:, 0], q[:, 1])
    count = lambda w: np.bincount(b[w], minlength=n).astype(float)  # noqa: E731
    beside = np.convolve(count(by), np.ones(5) / 5, "same")
    known = (beside >= 2) & (room > LOW_M + 1)
    out = np.zeros(n)
    if known.sum() > 20:
        rate = count(inside) / np.maximum(beside, 1)
        wide = lambda v: np.convolve(np.pad(v.astype(float), 30), np.ones(61), "valid")  # noqa: E731
        usual = wide(np.where(known, rate, 0)) / np.maximum(wide(known), 1)      # the angle changes along a long one
        out = np.where(known & (usual > 0.02), 1 - np.minimum(rate / np.maximum(usual, 1e-3), 2), 0)
    q, b = bins(hard)
    q, b = (lambda w: (q[w], b[w]))(shapely.contains_xy(poly.buffer(0.4), q[:, 0], q[:, 1]))
    up = (q[:, 2] > p.floor[b] + 2) & (q[:, 2] < p.top[b] - 1.5)
    seen = np.zeros(n)
    if up.any():
        for k in np.unique(b[up]):
            seen[k] = np.unique(np.floor(q[up & (b == k), 2] / 1.5)).size / max(2.0, (room[k] - 3.5) / 1.5)
    out = out + 2 * np.minimum(seen, 1) * (room > LOW_M + 1)
    for c in crossing:                                       # a road or a railway goes through an arch, not through a pier
        w = np.abs(p.s - c) < 2.2
        out[w] = np.minimum(out[w], -1.5)
    return out


def _search(e: np.ndarray, pitches: np.ndarray, used: np.ndarray) -> tuple[float, float, float]:
    """(how sure, pitch, place of a pier): the regular row of piers that parts what stands from what's open."""
    x, var, best = np.arange(len(e))[used], e[used].var() + 1e-9, (-9.0, 0.0, 0.0)
    v = e[used]
    for t in pitches:
        w = pier_width(t)
        for at in np.arange(0, t, 0.5):
            on = np.abs((x - at + t / 2) % t - t / 2) <= w / 2 + 0.25
            a = on.sum()
            if a < 3 or a > len(x) - 3:
                continue
            z = (v[on].mean() - v[~on].mean()) / np.sqrt(var * (1 / a + 1 / (len(x) - a)))
            if z > best[0]:
                best = (float(z), float(t), float(at))
    return best


def _better(e, used, pitches, rng):
    """The best row of piers, if chance seldom does as well."""
    if len(pitches) < 3:
        return None
    got = _search(e, pitches, used)
    blocks = np.array_split(np.flatnonzero(used), max(6, used.sum() // 4))
    beaten = 0
    for _ in range(TRIES):
        f = e.copy()
        f[used] = np.concatenate([e[blocks[k]] for k in rng.permutation(len(blocks))])
        beaten += _search(f, pitches[::2], used)[0] < got[0]
    return got if beaten >= SURE * TRIES else None


def pier_width(pitch: float) -> float:
    return float(np.clip(0.11 * pitch, 1.2, 3.5))


def seen_piers(p: Profile, e: np.ndarray, hard: np.ndarray, poly) -> list[float]:
    """Piers the laser hit all the way down: narrow, with air either side."""
    q = hard[shapely.contains_xy(poly.buffer(0.4), hard[:, 0], hard[:, 1])]
    s = (q[:, :2] - p.origin) @ p.axis
    b = np.clip(np.floor(s - p.s[0] + 0.5).astype(int), 0, len(p.s) - 1)
    room = p.top - p.floor
    up = (q[:, 2] > p.floor[b] + 0.2 * room[b]) & (q[:, 2] < p.top[b] - 0.35 * room[b]) & (room[b] > 9)
    full = np.zeros(len(p.s))
    for k in np.unique(b[up]):
        w = up & (np.abs(b - k) <= 1)
        full[k] = np.unique(np.floor(q[w, 2] / 1.0)).size / max(3.0, 0.45 * room[k])
    on, out, i = full > SEEN_LEVELS, [], 0
    while i < len(on):
        if on[i]:
            j = i
            while j + 1 < len(on) and on[j + 1:j + 3].any():
                j += 1
            if j - i <= 9 and full[max(0, i - 6):max(0, i - 2)].sum() + full[j + 3:j + 7].sum() < 1.2:
                out.append(float((p.s[i] + p.s[j]) / 2))
            i = j
        i += 1
    return out


def surroundings(region) -> tuple[shapely.STRtree, shapely.STRtree]:
    """Water, and the roads and railways on the ground, by the map."""
    if region.key not in _maps:
        o = osm.extract(region)
        ln, wet = o["lines"], []
        way = [g for t, g in zip(ln["tags"], ln.geometry) if (t.get("highway") or t.get("railway") in ("rail", "light_rail")) and t.get("bridge") in (None, "no") and t.get("tunnel") in (None, "no")]
        try:
            w = overture.load_layer(region, "water")
            wet = list(w.geometry[w.geometry.geom_type.isin(["Polygon", "MultiPolygon"])])
        except (FileNotFoundError, KeyError):
            pass
        try:                                                 # the OSM extract has no ordinary roads
            seg = overture.load_layer(region, "segments")
            way += list(seg.geometry[~seg["is_bridge"].fillna(False).astype(bool)])
        except (FileNotFoundError, KeyError):
            pass
        _maps.clear()
        _maps[region.key] = shapely.STRtree(wet), shapely.STRtree(way)
    return _maps[region.key]


def crossings(p: Profile, poly, region) -> tuple[list[float], float]:
    """Where a road or a railway goes under, metres along; and the longest stretch over water."""
    wet, way = surroundings(region)
    axis = shapely.linestrings((p.left + p.right) / 2)
    out = []
    for i in way.query(poly, predicate="intersects"):
        g = shapely.intersection(way.geometries[i], axis)
        if not g.is_empty:
            for c in shapely.get_parts(g):
                x = shapely.get_coordinates(c.centroid)[0]
                on = shapely.intersection(way.geometries[i], poly).length
                if on < 3 * np.hypot(*(p.left - p.right).T).max():               # not a way along the top of it
                    out.append(float((x - p.origin) @ p.axis))
    i = wet.query(axis, predicate="intersects")
    over = shapely.intersection(shapely.union_all(shapely.make_valid(wet.geometries[i])), axis) if len(i) else None
    return out, max((c.length for c in shapely.get_parts(over)), default=0.0) if over is not None else 0.0


def layout(p: Profile, poly, near, hard, crossing=(), rng=None, water: float = 0.0) -> tuple[list[tuple[float, float]], str]:
    """The piers, [(place along, width)], and where they come from: "seen", "measured" or "typical"."""
    room = p.top - p.floor
    high = np.flatnonzero(room > LOW_M)
    if not len(high) or room.max() < MIN_M:
        return [], ""
    a, b = p.s[high[0]] - 0.5, p.s[high[-1]] + 0.5
    if b - a < 10:
        return [], ""
    e = evidence(p, poly, near, hard, crossing)
    typical = float(np.clip(0.55 * np.percentile(room[high], 90) + 5, 9, 20.3))
    seen = seen_piers(p, e, hard, poly)
    if len(seen) >= 3 and max(np.diff(seen)) > 26:           # wide arches of their own sizes, each pier seen
        out = list(seen)
        for end, first, sign in ((a, seen[0], -1), (b, seen[-1], 1)):
            left = abs(end - first)
            n = max(1, round(left / typical))
            out += [first + sign * left * k / n for k in range(1, n)]
        gap = np.median(np.diff(seen))
        return [(x, pier_width(gap) if x in seen else pier_width(typical)) for x in sorted(out)], "seen"
    if water > WIDE_WATER_M:
        return [], ""
    used = (e != 0) & (p.s >= a) & (p.s <= b)
    if used.sum() >= 45:
        found = [_better(e, used, np.arange(lo, min(hi, (b - a) / 3), 0.2), rng or np.random.default_rng(1)) for lo, hi in RANGES]
        near_, wide = found
        got = wide if wide and (not near_ or wide[0] > near_[0] + 1) else near_          # twice the real spacing fits nearly as well
        if got:
            _, t, at = got
            first = p.s[0] + at
            k = np.arange(np.floor((a - first) / t), np.ceil((b - first) / t) + 1)
            return [(float(x), pier_width(t)) for x in first + k * t if a - 1 < x < b + 1], "measured"
    n = max(1, round((b - a) / typical))
    t = (b - a) / n
    move = [0.0] if not len(crossing) else np.arange(-t / 2, t / 2, 0.5)
    x = a + t * np.arange(0, n + 1)
    best = min(move, key=lambda m: (sum(np.abs(x + m - c).min() < 3.5 for c in crossing), abs(m)))
    return [(float(q), pier_width(t)) for q in x + best if a + 1.5 < q < b - 1.5], "typical"


def intrados(p: Profile, piers: list[tuple[float, float]]) -> list[tuple[float, float, float, bool]]:
    """Stretches along the bridge: (from, to) with the height of the masonry's underside at each end, and whether that is open air."""
    room = p.top - p.floor
    at = lambda v, s: float(np.interp(s, p.s, v))  # noqa: E731
    s0, s1 = float(p.s[0]), float(p.s[-1])
    high = np.flatnonzero(room > LOW_M)
    a, b = max(s0, p.s[high[0]] - 0.5), min(s1, p.s[high[-1]] + 0.5)
    edges = [(a, 0.0), *piers, (b, 0.0)] if piers else [(a, 0.0), (b, 0.0)]
    edges = sorted(edges)
    out, done = [], s0
    for (x0, w0), (x1, w1) in zip(edges, edges[1:]):
        l, r = x0 + w0 / 2, x1 - w1 / 2
        if r - l < 3 or at(room, (l + r) / 2) < LOW_M:
            continue
        # The half arch by an abutment: the bank comes up through it, as it does in life
        half = (r - l) / 2
        crown = min(at(p.top, l), at(p.top, r), at(p.top, (l + r) / 2)) - RING_M
        deep = crown - max(at(p.floor, (l + r) / 2), min(at(p.floor, l), at(p.floor, r)))
        rise = float(min(half, max(0.35 * half, deep - 1.5)))
        if deep < 2.2:
            continue
        if l > done + 0.05:
            out.append((done, l, None, None, False))
        n = int(np.clip(round(half * 1.3), 8, 20))
        u = -np.cos(np.linspace(0, np.pi, n + 1))            # closer together where it's steep
        z = crown - rise + rise * np.sqrt(np.maximum(0, 1 - u ** 2))
        x = (l + r) / 2 + half * u
        out += [(float(x[k]), float(x[k + 1]), float(z[k]), float(z[k + 1]), True) for k in range(n)]
        done = r
    if done < s1:
        out.append((done, s1, None, None, False))
    return out


def build(p: Profile, piers, mesh) -> int:
    """The stone under the deck: piers, walls over the arches, and the arches' undersides."""
    pieces = intrados(p, piers)
    col = lambda v, s: np.array([np.interp(s, p.s, v[:, k]) for k in (0, 1)])  # noqa: E731
    at = lambda v, s: float(np.interp(s, p.s, v))  # noqa: E731
    arches, was_open = 0, False
    foot = lambda s: at(p.floor, s) - 0.6  # noqa: E731

    def quad(q):
        mesh.add(np.array(q), [[0, 1, 2], [0, 2, 3]])

    def slab(s, t, zs, zt):
        """A slice from s to t between the deck and zs..zt: its two faces and its underside."""
        L0, L1, R0, R1 = col(p.left, s), col(p.left, t), col(p.right, s), col(p.right, t)
        T0, T1 = at(p.top, s) + 0.05, at(p.top, t) + 0.05
        zs, zt = min(zs, T0), min(zt, T1)
        for A0, A1, B0 in ((L0, L1, R0), (R0, R1, L0)):
            q = [[*A0, zs], [*A1, zt], [*A1, T1], [*A0, T0]]
            (d, o) = A1 - A0, A0 - B0
            quad(q if d[0] * o[1] - d[1] * o[0] < 0 else q[::-1])
        for za, zb, up in ((zs, zt, False), (T0, T1, True)):   # the underside, and a lid inside the deck: spans.js counts ways in and out
            q = [[*L0, za], [*R0, za], [*R1, zb], [*L1, zb]]
            n = np.cross(np.subtract(q[1], q[0]), np.subtract(q[2], q[0]))
            quad(q if (n[2] > 0) == up else q[::-1])

    def end(s, lo, hi, forward, last=False):
        """The side of a pier, looking into the arch. last: where the deck ends, a wall only if the bank is near."""
        if hi - lo < 0.05 or (last and at(p.top, s) - at(p.floor, s) > BANK_M):
            return
        a, b = col(p.left, s), col(p.right, s)
        q = [[*a, lo], [*b, lo], [*b, hi], [*a, hi]]
        n = np.cross(np.subtract(q[1], q[0]), np.subtract(q[2], q[0]))
        quad(q if (n[:2] @ p.axis > 0) == forward else q[::-1])

    for s, t, zs, zt, is_open in pieces:
        if is_open:
            if not was_open:
                arches += 1
                end(s, foot(s), zs, True, s <= p.s[0] + 0.05)
            slab(s, t, zs, zt)
            last = (t, zt)
        else:
            if was_open:
                end(last[0], foot(last[0]), last[1], False)
            m = max(1, int(np.ceil((t - s) / 6)))
            x = np.linspace(s, t, m + 1)
            for u, v in zip(x, x[1:]):
                if at(p.top, (u + v) / 2) - at(p.floor, (u + v) / 2) > 0:
                    slab(u, v, foot(u), foot(v))
        was_open = is_open
    if was_open:
        end(last[0], foot(last[0]), last[1], False, last[0] >= p.s[-1] - 0.05)
    return arches


def add(region, poly, level, ground, near, hard, thick: float, mesh) -> str:
    """Arches under one deck of a masonry viaduct. Where its piers come from, or "" when there are none to draw."""
    p = profile(poly, level, ground, thick)
    if p is None:
        return ""
    crossing, water = crossings(p, poly, region)
    piers, how = layout(p, poly, near, hard, crossing, water=water)
    return how if how and build(p, piers, mesh) else ""
