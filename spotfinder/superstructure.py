"""Above-deck steelwork in metres along, across and above a bridge."""

from dataclasses import dataclass, field

import numpy as np
import shapely
from scipy.spatial import cKDTree

from .bridges import _box


@dataclass
class Rib:
    t: float
    ends: np.ndarray
    curve: np.ndarray
    support: int
    truss: bool
    joints: dict = field(default_factory=dict)


def _bins(x):
    return np.unique(np.floor(x / 2)).size


def _smooth(x, h, degree):
    weight = np.ones(len(x))
    for scale in (3, 1.5, 0.85, 0.6):
        co = np.polyfit(x, h, degree, w=weight)
        weight = 1 / (1 + ((h - np.polyval(co, x)) / scale)**2)
    return co


def _profile(s, t, z, run, narrow=False):
    """Robust upper chord through the highest returns in successive 2 m bays."""
    x, h = s[run], z[run]
    if len(x) < 10 or np.ptp(x) < 23:
        return
    for degree in (2, 1):
        co = _smooth(x, h, degree)
        good = np.abs(h - np.polyval(co, x)) < 0.85
        if good.sum() < 10 or good.mean() < 0.68:
            continue
        a, b = x[good].min(), x[good].max()
        gap = np.diff(x[good]).max()
        if b - a < 22 or good.sum() < 0.72 * (b - a) / 2 or gap > max(8, 0.25 * (b-a)):
            continue
        error = z - np.polyval(co, s)
        near = (s >= a - 1) & (s <= b + 1)
        high = near & (np.abs(error) < 0.9)
        mid = np.median(t[run[good]])
        off = np.abs(t - mid)
        on = near & (off < 1.1)
        # A roof or canopy carries on beside the supposed rib.
        outside = (t-mid) * (np.sign(mid) or 1)
        beside = high & (outside > 1.55) & (outside < 3.2)
        if degree == 1 or abs(mid) < 2:
            beside |= high & (outside < -1.55) & (outside > -3.2)
        if narrow:
            if degree == 1 or good.mean() < 0.88 or np.mean(abs(error[near]) < 0.95) < 0.85:
                continue
            beside = high & (off > 3.5)
        if _bins(s[beside]) > 0.28 * good.sum() or _bins(s[on & (error > 1.2)]) > 0.15 * good.sum():
            continue
        if degree == 2:
            if co[0] >= 0 or -co[0] * (b-a)**2 < 12:
                continue
            ends = np.sort(np.roots(co))
            if not np.isrealobj(ends) or np.ptp(ends) > 1.55 * (b-a):
                continue
            if max(a - ends[0], ends[1] - b) > 0.22 * np.ptp(ends):
                continue
            if -co[0] * np.ptp(ends) > 1.65:
                continue
        else:
            if abs(co[0]) > 0.07 or h[good].min() < 4 or np.median(np.abs(error[run])) > 0.34:
                continue
            # Require a web as well as the chord. Wires alone are common.
            web = on & (error < -0.25 * np.polyval(co, s)) & (error > -0.72 * np.polyval(co, s))
            if _bins(s[web]) < 0.32 * good.sum() or web.sum() < 12:
                continue
            if np.ptp(np.percentile(error[web], [10, 90])) < 0.8:
                continue
            ends = np.array([a, b])
        yield Rib(mid, ends, co, good.sum(), degree == 1)


def _ribs(s, t, z, inside, narrow=False):
    # Rank by occupied length. One dense pier must not win.
    found = []
    lanes = list(np.unique(np.round(t[inside] * 2) / 2))
    for lane in lanes + ([None] if narrow else []):
        k = np.flatnonzero(inside if lane is None else inside & (np.abs(t - lane) < 1))
        if len(k) < 15:
            continue
        k = k[np.argsort(-z[k])]
        top = k[np.unique(np.floor(s[k] / 2), return_index=True)[1]]
        for run in np.split(top, np.flatnonzero(np.diff(s[top]) > 10) + 1):
            found.extend(_profile(s, t, z, run, lane is None))
            if len(run) >= 24:
                # Adjacent arches can meet above the traffic cut-off.
                h = np.convolve(z[run], np.ones(5)/5, mode="valid")
                trough = np.flatnonzero((h[1:-1] < h[:-2]) & (h[1:-1] <= h[2:])) + 1
                cuts = [i+2 for i in trough if 8 <= i < len(h)-8 and min(h[:i].max(), h[i:].max()) > h[i]+5]
                if cuts:
                    for part in np.split(run, cuts):
                        found.extend(_profile(s, t, z, part, lane is None))
        if np.ptp(s[top]) > 60 and np.diff(s[top]).max() > 10:
            found.extend(_profile(s, t, z, top, lane is None))
    found.sort(key=lambda r: -r.support)
    if narrow:
        _joints(found, s, t, z)
    return found


def _joints(found, s, t, z):
    """Stop neighbouring arches at a shared measured trough above deck."""
    for left in found:
        for right in found:
            overlap = left.ends[1] - right.ends[0]
            if left.truss or right.truss or not 2 < overlap < 14 or abs(left.t-right.t) > 2:
                continue
            x = (left.ends[1] + right.ends[0]) / 2
            k = abs(s-x) < 2
            if k.sum() < 8 or np.ptp(np.percentile(z[k], [10, 90])) > 1.5 or np.median(z[k]) < 3:
                continue
            joint = (x, np.mean(np.percentile(t[k], [5, 95])), np.median(z[k]))
            left.ends[1] = right.ends[0] = x
            left.joints[-1] = right.joints[0] = joint
            break


def _lower(s, t, z, rib):
    """A deep lattice arch also has a measured lower chord."""
    top = np.polyval(rib.curve, s)
    k = np.flatnonzero((abs(t-rib.t) < 1.4) & (top > 6) & (z < top-1.6) & (z > top-10))
    if _bins(s[k]) < max(10, 0.45 * rib.support):
        return
    k = k[np.argsort(z[k])]
    k = k[np.unique(np.floor(s[k]/2), return_index=True)[1]]
    x, h = s[k], z[k]
    co = _smooth(x, h, 2)
    hit = np.abs(h - np.polyval(co, x)) < 0.55
    if hit.sum() < max(10, 0.4 * rib.support) or co[0] >= 0:
        return
    ends = np.sort(np.roots(co))
    if not np.isrealobj(ends) or max(x[hit].min()-ends[0], ends[1]-x[hit].max()) > 0.2 * np.ptp(ends):
        return
    grid = np.linspace(*ends, 21)
    gap = np.polyval(rib.curve, grid) - np.polyval(co, grid)
    if gap.min() > 1.5 and gap.max() < 10:
        return co, ends


def _towers(s, t, z, inside):
    """Tall, isolated columns occupied at nearly every height."""
    high = np.flatnonzero(inside & (z > 17))
    if not len(high):
        return
    tree = cKDTree(np.c_[s, t])
    seen = np.zeros(len(z), bool)
    for i in high[np.argsort(-z[high])]:
        if seen[i]:
            continue
        around = tree.query_ball_point([s[i], t[i]], 2.4)
        seen[around] = True
        if len(around) < 24:
            continue
        a, b = np.median(s[around]), np.median(t[around])
        k = tree.query_ball_point([a, b], 5)
        d = np.hypot(s[k]-a, t[k]-b)
        on = d < 1.8
        col = z[k][on]
        if len(col) < 20:
            continue
        h = np.percentile(col, 99)
        if h < 17 or _bins(col - 2.5) < 0.8 * (h-2.5) / 2:
            continue
        if np.sum((d > 2) & (z[k] > 5)) > 0.35 * on.sum():
            continue
        width = np.percentile(d[on], 85) * 2
        if width >= 0.65:
            yield a, b, h, width


def _stays(s, t, z, a, b, h):
    """Vote for deck intercepts of lines from the tower head."""
    for sign in (-1, 1):
        x = (s-a) * sign
        near = (np.abs(t-b) < 0.75) & (x > 3) & (z < h)
        for top in np.arange(h, 0.78*h, -0.5):
            end = x[near] * top / (top-z[near])
            bins, counts = np.unique(np.round(end/2), return_counts=True)
            for k in bins[counts >= 6]:
                length = 2*k
                if length < 18:
                    continue
                hit = near & (np.abs(z - top * (1-x/length)) < 0.42)
                if _bins(x[hit]) < 0.62 * length/2 or x[hit].max() < 0.78 * length:
                    continue
                yield top, a + sign * length
                near[hit] = False


def _sag(s, t, z, left, right):
    """Depth of a suspension cable below the line between two tower heads."""
    a, b, h = left
    x, y, top = right
    if x-a < 35 or abs(b-y) > 1.5:
        return
    u = (s-a) / (x-a)
    near = (u > 0.03) & (u < 0.97) & (np.abs(t-b-u*(y-b)) < 0.8)
    drop = h + (top-h)*u - z
    shape = 4*u*(1-u)
    bins, counts = np.unique(np.round(drop[near] / shape[near]), return_counts=True)
    for sag in bins[np.argsort(-counts)[:4]]:
        if not 4 < sag < min(h, top)-3:
            continue
        hit = near & (np.abs(drop - sag*shape) < 0.65)
        if _bins(s[hit]) > 0.68 * (x-a)/2:
            return np.median(drop[hit] / shape[hit])


def _lift(s, t, z, inside):
    """Two tall portals joined by a continuous elevated chord on each side."""
    tall = np.sort(s[inside & (z > 25)])
    if len(tall) < 80:
        return
    portals = []
    for run in np.split(tall, np.flatnonzero(np.diff(tall) > 4) + 1):
        if len(run) < 40 or not 3 < np.ptp(run) < 24:
            continue
        a = np.median(run)
        on = inside & (abs(s-a) < 12)
        h = np.percentile(z[on], 99)
        if h < 30 or _bins(z[on]) < 0.85 * (h-2.5)/2:
            continue
        portals.append((a, h))
    for (a, h), (b, k) in zip(portals, portals[1:]):
        if b-a < 35 or abs(h-k) > 0.1 * h:
            continue
        mid = (s > a+8) & (s < b-8) & inside
        if mid.sum() < 80 or (z[mid] > 0.6*h).sum() > 5:
            continue
        sides = []
        for sign in (-1, 1):
            # Measure the outsides of the span, away from the portal heads.
            side = mid & (sign*t > 2)
            if side.sum() < 40:
                break
            y = np.percentile(t[side]*sign, 85)*sign
            on = abs(t-y) < 1.5
            if any(_bins(z[on & (abs(s-x) < 12)]) < 0.65 * level/2 for x, level in ((a, h), (b, k))):
                break
            span = mid & on
            x = s[span]
            if _bins(x) < 0.76 * (b-a-16)/2:
                break
            bins = np.unique(np.floor(x/2))
            top = [np.median(z[span][np.floor(x/2) == i]) for i in bins]
            co = _smooth(bins*2+1, top, 2)
            chord = np.polyval(co, x)
            if chord.min() < 5 or _bins(x[abs(z[span]-chord) < 0.65]) < 0.7 * len(bins):
                break
            if _bins(x[z[span] < chord-1.5]) < 5:
                break
            sides.append((y, co))
        if len(sides) == 2:
            yield a, b, h, k, sides


def fit(poly, lev, points, mesh, drawn):
    """Add measured members to the steel mesh. Return their plan lines for neighbouring tracks."""
    r = shapely.get_coordinates(poly.minimum_rotated_rectangle)
    edges = np.diff(r, axis=0)
    lengths = np.linalg.norm(edges, axis=1)
    if lengths.max() < 22:
        return []
    u = edges[lengths.argmax()] / lengths.max()
    v = np.array([-u[1], u[0]])
    o = r[:4].mean(0)
    # Even the crown of a steel arch can be classed as vegetation.
    q = points[shapely.contains_xy(poly.buffer(6), *points[:, :2].T)]
    z = q[:, 2] - lev.at(q[:, :2])
    up = (z > 2.5) & (z < 180)
    if up.sum() < 15:
        return []
    q, z = q[up], z[up]
    s, t = (q[:, :2] - o) @ u, (q[:, :2] - o) @ v
    inside = shapely.contains_xy(poly.buffer(1.6), *q[:, :2].T)
    made, ribs = [], []

    def xy(x, y):
        return o + x*u + y*v

    def at(x, y, h):
        p = xy(x, y)
        return np.r_[p, lev.at(p[None])[0] + h]

    def beam(a, b, w, depth=None):
        mesh.add(*_box(a, b, w, depth or w))

    def taken(line):
        return any(line.intersection(d.buffer(2)).length > 0.5 * line.length for d in drawn + made)

    for a, b, h, k, sides in _lift(s, t, z, inside):
        lines = [shapely.LineString([xy(a, y), xy(b, y)]) for y, _ in sides]
        if any(taken(line) or not poly.buffer(2).covers(line) for line in lines):
            continue
        grid = np.linspace(a, b, round((b-a)/7)+1)
        feet = np.array([[at(x, y, 0) for x in grid] for y, _ in sides])
        if np.isfinite(feet[:, :, 2]).mean(axis=1).min() < 0.8:
            continue
        for side in feet:
            known = np.isfinite(side[:, 2])
            side[:, 2] = np.interp(grid, grid[known], side[known, 2])
        made.extend(lines)
        caps = feet[:, [0, -1]].copy()
        caps[:, :, 2] += [h, k]
        for p, q in zip(*caps):
            beam(p, q, 3, 2)
        chords = feet.copy()
        for i, (y, co) in enumerate(sides):
            chords[i, :, 2] += np.polyval(co, np.clip(grid, a+8, b-8))
            for j in (0, -1):
                beam(feet[i, j], caps[i, j], 1.6)
            for j in range(len(grid)-1):
                beam(chords[i, j], chords[i, j+1], 0.8)
                beam(feet[i, j], feet[i, j+1], 0.6)
                beam(feet[i, j+j%2], chords[i, j+1-j%2], 0.32)
                beam(feet[i, j], chords[i, j], 0.35)
        for p, q in zip(*chords):
            beam(p, q, 0.4)

    for rib in _ribs(s, t, z, inside, lengths.min() < 9):
        y = rib.t
        line = shapely.LineString([xy(x, y) for x in rib.ends])
        if taken(line) or not poly.buffer(3).covers(line):
            continue
        bays = max(4, round(line.length / 7))
        grid = np.linspace(*rib.ends, bays * (1 if rib.truss else 2) + 1)
        xy_grid = o + grid[:, None]*u + y*v
        deck = lev.at(xy_grid)
        good = np.isfinite(deck)
        if good.mean() < 0.75 or not good[0] or not good[-1]:
            continue
        low = np.c_[xy_grid, np.interp(grid, grid[good], deck[good])]
        high = low.copy()
        high[:, 2] += np.polyval(rib.curve, grid)
        for j, joint in rib.joints.items():
            high[j] = np.r_[xy(*joint[:2]), low[j, 2] + joint[2]]
        made.append(line)
        lower = None if rib.truss else _lower(s, t, z, rib)
        for a, b in zip(high, high[1:]):
            beam(a, b, 0.55 if rib.truss else 0.85, 0.65 if rib.truss or lower else 1.1)
        if rib.truss:
            for i in range(bays):
                beam(low[i], low[i+1], 0.55)
                beam(low[i + i%2], high[i + 1-i%2], 0.26)
            for a, b in zip(low, high):
                beam(a, b, 0.32)
        elif lower:
            co, ends = lower
            inner = np.linspace(*ends, 2*bays + 1)
            foot = np.c_[o + inner[:, None]*u + y*v, np.interp(inner, grid, low[:, 2])]
            chord = foot.copy()
            chord[:, 2] += np.polyval(co, inner)
            for i in range(2*bays):
                beam(chord[i], chord[i+1], 0.7, 0.6)
                beam(high[i+i%2], chord[i+1-i%2], 0.32)
            for a, b in zip(foot[1::2], chord[1::2]):
                beam(a, b, 0.18)
        else:
            for a, b in zip(low[2:-1:2], high[2:-1:2]):
                beam(a, b, 0.18)
        # Only join matching ribs where there are overhead returns between them.
        for other in ribs:
            if np.max(np.abs(other.ends - rib.ends)) > 5 or abs(other.t-y) < 3:
                continue
            between = (t > min(y, other.t)+1) & (t < max(y, other.t)-1)
            hit = between & (np.abs(z - np.polyval(rib.curve, s)) < 1)
            if _bins(s[hit]) < 4:
                continue
            prev = None
            for x, a in zip(grid, high):
                h = np.polyval(other.curve, x)
                if min(h, np.polyval(rib.curve, x)) < 6 or abs(h - np.polyval(rib.curve, x)) > 2:
                    continue
                b = at(x, other.t, h)
                if np.isfinite(b).all():
                    beam(a, b, 0.31)
                    if prev is not None:
                        beam(prev, b, 0.23)
                    prev = a
        ribs.append(rib)

    towers = []
    for a, b, h, width in sorted(_towers(s, t, z, inside)):
        line = shapely.LineString([xy(a + dx, b) for dx in (-0.5, 0.5)])
        base = at(a, b, 0)
        if taken(line) or not np.isfinite(base).all():
            continue
        made.append(line)
        shift = np.r_[u * width/2, 0]
        mesh.add(*_box(base + shift, base + shift + [0, 0, h], width, width, (*u, 0)))
        for left in towers:
            x, y, level = left
            if abs(a-x) < 1.5 and abs(h-level) < 1.5 and abs(y-b) > 4:
                across = (t > min(y, b)+1) & (t < max(y, b)-1)
                hit = across & (np.abs(s-a) < 1.5) & (np.abs(z-h) < 1.2)
                if _bins(t[hit]) >= 0.65 * (abs(y-b)-2)/2:
                    beam(at(*left), at(a, b, h), 0.75)
            sag = _sag(s, t, z, left, (a, b, h))
            if sag is None:
                continue
            grid = np.linspace(0, 1, round((a-left[0])/5) + 1)
            path = np.linspace(left, (a, b, h), len(grid))
            path[:, 2] -= sag * 4*grid*(1-grid)
            cable = np.array([at(*p) for p in path])
            if np.isfinite(cable).all():
                for p, q in zip(cable, cable[1:]):
                    beam(p, q, 0.28)
                for p, (_, _, height) in zip(cable[1:-1], path[1:-1]):
                    beam(p, p - [0, 0, height], 0.12)
        towers.append((a, b, h))
        for top, end in _stays(s, t, z, a, b, h):
            foot = at(end, b, 0)
            if np.isfinite(foot).all() and poly.buffer(2).covers(shapely.Point(foot[:2])):
                beam(at(a, b, top), foot, 0.13)
    return made
