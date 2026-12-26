"""Famous things the laser saw but no general rule can rebuild: statues, open temples, lighthouses, steel arches, a glass shell.

Each is built here once, from its published dimensions and its laser points (centre, bearing and heights were fitted to them), in
British National Grid metres and heights above sea level. This step puts them into finished scenes, whole in every spot that reaches
them and cut to its square in the open world, and takes out what stood in for them (poplars for the Angel, flats for a lighthouse).

They're `br` parts of kinds of their own (KINDS), so a page draws them, a quad hits them and the radio looks past them as it does with
bridges. The very last step, on what gets published, and safe to run again:
    python -m spotfinder.landmarks <region> <dir of squares>
    python -m spotfinder.landmarks <region> <dir of scenes> --web <the region's published folder>"""

from __future__ import annotations

import argparse
import json
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import shapely
from scipy import ndimage

from .borders import faces_in
from .scene_frame import Frame

KINDS = ("green", "blue", "white", "red", "rust", "ashlar", "granite", "shell", "timber")
DATA = Path(__file__).with_name("landmarks_data")
Z = np.array([0.0, 0.0, 1.0])


class Mesh:
    """Triangles by kind. Every piece added is convex or says which way is out, so faces can be turned outward."""

    def __init__(self):
        self.v: dict[str, list] = {}
        self.f: dict[str, list] = {}

    def add(self, kind: str, v, f, out=None):
        v, f = np.asarray(v, float), np.asarray(f, int)
        a, b, c = (v[f[:, i]] for i in range(3))
        n = np.cross(b - a, c - a)
        keep = np.linalg.norm(n, axis=1) > 1e-6
        away = (a + b + c) / 3 - v.mean(0) if out is None else np.broadcast_to(out, n.shape)
        f = np.where(((n * away).sum(1) < 0)[:, None], f[:, ::-1], f)[keep]
        at = sum(len(q) for q in self.v.get(kind, []))
        self.v.setdefault(kind, []).append(v)
        self.f.setdefault(kind, []).append(f + at)

    def parts(self) -> dict[str, tuple[np.ndarray, np.ndarray]]:
        return {k: (np.concatenate(self.v[k]), np.concatenate(self.f[k])) for k in self.v}

    def beam(self, kind: str, a, b, wide: float, deep: float, up=Z):
        """A bar of rectangular section from a to b; deep is along `up`"""
        a, b = np.asarray(a, float), np.asarray(b, float)
        d = (b - a) / np.linalg.norm(b - a)
        s = np.cross(d, up)
        if np.linalg.norm(s) < 1e-3:
            s = np.cross(d, [1.0, 0, 0])
        s /= np.linalg.norm(s)
        t = np.cross(s, d)
        ring = [s * x * wide / 2 + t * y * deep / 2 for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        self.loft(kind, [[a + r for r in ring], [b + r for r in ring]])

    def loft(self, kind: str, rings, cap=(True, True)):
        """Skin between rings of equally many corners"""
        rings = [np.asarray(r, float) for r in rings]
        m = len(rings[0])
        for lo, hi in zip(rings, rings[1:]):
            f = [t for i in range(m) for j in [(i + 1) % m] for t in ((i, j, m + j), (i, m + j, m + i))]
            self.add(kind, np.concatenate([lo, hi]), f)
        fan = [(0, i, i + 1) for i in range(1, m - 1)]
        if cap[0]:
            self.add(kind, rings[0], fan, rings[0].mean(0) - rings[1].mean(0))
        if cap[1]:
            self.add(kind, rings[-1], fan, rings[-1].mean(0) - rings[-2].mean(0))

    def turned(self, kind: str, at, profile, sides: int = 28, cap=(True, True)):
        """A solid of revolution: profile of (radius, height above sea level)"""
        a = np.arange(sides) / sides * 2 * np.pi
        c = np.column_stack([np.cos(a), np.sin(a)])
        self.loft(kind, [np.column_stack([np.asarray(at) + c * max(r, 0.02), np.full(sides, h)]) for r, h in profile], cap)

    def block(self, kind: str, at, u, long: float, wide: float, z0: float, z1: float, top: float = 1.0):
        """An upright box, `long` along u; top < 1 makes it taper"""
        u = np.asarray(u, float)
        v = np.array([-u[1], u[0]])
        ring = lambda k, h: [np.r_[np.asarray(at) + u * x * long * k / 2 + v * y * wide * k / 2, h] for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]  # noqa: E731
        self.loft(kind, [ring(1, z0), ring(top, z1)])


@dataclass
class Landmark:
    name: str
    build: callable
    clear: shapely.Geometry                 # what stands in here goes...
    over: float = -1e9                      # ...if its top is above this (metres above sea level)
    title: str = ""                         # for the simulator's Places tab
    gone: tuple = ()                        # kinds of bridge parts that go from there too: they're drawn here
    pier: shapely.Geometry | None = None    # low buildings mostly in here are really a pier in the river, and nothing grows on it
    old: tuple = ()                         # (area, material): buildings with their middle in there are of that; a ruin or a "pier" has no windows or chimneys
    legs: shapely.Geometry | None = None    # a deck on legs: its footpath isn't painted on the sand under it (roads.py)
    parts: dict = field(default_factory=dict)

    def mesh(self):
        if not self.parts:
            m = Mesh()
            if self.build:
                self.build(m)
            self.parts = m.parts()
        return self.parts


def _strip(c, u, s0: float, s1: float, half: float):
    c, u = np.asarray(c), np.asarray(u)
    v = np.array([-u[1], u[0]])
    return shapely.Polygon([c + u * s + v * t for s, t in ((s0, -half), (s1, -half), (s1, half), (s0, half))])


# ---------- the Angel of the North: 20 m tall, 54 m across, weathering steel with ribs

ANGEL, ANGEL_U, ANGEL_Z = (426414.96, 557789.48), np.array([0.8878, 0.4603]), 89.3


def angel(m: Mesh):
    c, u, front = np.array(ANGEL), ANGEL_U, np.array([ANGEL_U[1], -ANGEL_U[0]])
    # half width, half depth and how far forward the middle is, by height above the plinth
    body = [(0.0, 1.05, 0.75, 0.1), (0.5, 0.95, 0.72, 0.05), (1.1, 0.8, 0.62, 0), (2.6, 1.0, 0.85, -0.1), (4.2, 1.12, 0.9, 0), (6.0, 1.3, 1.0, 0.12), (8.0, 1.6, 1.2, 0.05),
            (9.6, 1.75, 1.25, -0.12), (11.4, 1.5, 1.0, 0.05), (13.4, 1.8, 1.22, 0.15), (15.2, 2.05, 1.2, 0.08), (16.4, 1.85, 0.95, 0), (17.0, 1.0, 0.7, 0), (17.35, 0.55, 0.55, 0)]
    head = [(17.3, 0.5, 0.52, 0), (17.9, 0.72, 0.8, 0.05), (18.6, 0.82, 0.92, 0.06), (19.3, 0.72, 0.8, 0.02), (19.75, 0.4, 0.45, 0), (19.85, 0.08, 0.1, 0)]
    n = 24
    a = np.arange(n) / n * 2 * np.pi

    def ring(h, w, d, fwd, grow=0.0, ang=a):
        x, y = np.cos(ang) * (w + grow), np.sin(ang) * (d + grow) + fwd
        return np.column_stack([c + np.outer(x, u) + np.outer(y, front), np.full(len(ang), ANGEL_Z + h)])

    for rows in (body, head):
        m.loft("rust", [ring(*r) for r in rows])
    for q in range(12):                       # the ribs run up the figure, standing out from the plates
        t = q / 12 * 2 * np.pi
        for rows in (body[:-2], head[1:-1]):
            for lo, hi in zip(rows, rows[1:]):
                p = np.array([t - 0.035, t + 0.035])
                m.loft("rust", [np.concatenate([ring(*r, 0, p), ring(*r, 0.16, p)[::-1]]) for r in (lo, hi)])
    for s in (-1, 1):                         # wings like an old aeroplane's: flat, ribbed, leaning forward 3.5 degrees
        lean = np.tan(np.radians(3.5)) * 0.35          # what the laser points say is left of it at the middle of the plate
        def at(x, z, off=0.0):
            return np.r_[c + u * s * x + front * ((x - 1) * lean + off), z]  # noqa: E306
        top, low, root, tip = ANGEL_Z + 16.9, ANGEL_Z + 13.85, 1.2, 27.0
        m.loft("rust", [[at(x, low - 0.0, -0.09), at(x, low, 0.09), at(x, top, 0.09), at(x, top, -0.09)] for x in (root, tip)])
        for z in np.linspace(low, top, 6):
            m.beam("rust", at(root, z), at(tip, z), 0.62, 0.07)
        for x in np.linspace(root + 1.4, tip, 11):
            m.beam("rust", at(x, low), at(x, top), 0.07, 0.62, np.r_[front, 0])


# ---------- Penshaw Monument: a Greek temple without a roof, 18 columns

PENSHAW_AT = np.array([433399.27, 554377.47])
PENSHAW_U = np.array([0.99680, -0.08025])


def penshaw(m: Mesh):
    c, u = PENSHAW_AT, PENSHAW_U
    v = np.array([-u[1], u[0]])
    long, wide, floor = 30.4, 16.2, 137.2
    for k, z in ((1.6, 135.9), (0.8, 136.55), (0.0, floor)):
        m.block("ashlar", c, u, long + k, wide + k, 134.2, z)
    X, Y, r = np.linspace(-long / 2 + 1.25, long / 2 - 1.25, 7), np.linspace(-wide / 2 + 1.25, wide / 2 - 1.25, 4), 0.99
    spots = {(round(x, 2), round(y, 2)) for x in X for y in Y[[0, -1]]} | {(round(x, 2), round(y, 2)) for x in X[[0, -1]] for y in Y}
    for x, y in sorted(spots):
        at = c + u * x + v * y
        m.turned("ashlar", at, [(r, floor), (r * 0.98, floor + 3.6), (r * 0.8, 146.9), (r * 0.82, 147.0), (r * 1.18, 147.5), (r * 1.2, 147.6)], 18)
        m.block("ashlar", at, u, 2.45, 2.45, 147.6, 148.1)
    for y in Y[[0, -1]]:
        m.block("ashlar", c + v * y, u, long, 2.0, 148.1, 151.3)
        m.block("ashlar", c + v * (y + np.sign(y) * 0.35), u, long + 1.7, 2.9, 151.3, 151.95)
    for x in X[[0, -1]]:
        m.block("ashlar", c + u * x, v, wide, 2.0, 148.1, 151.3)
        w, out, at = wide + 1.7, np.sign(x), x + np.sign(x) * 0.35
        m.block("ashlar", c + u * at, v, w, 2.9, 151.3, 151.95)
        m.loft("ashlar", [[np.r_[c + u * (at + d * out) + v * y, z] for y, z in ((-w / 2, 151.95), (w / 2, 151.95), (0, 154.65))] for d in (-1.45, 1.45)])      # pediment


# ---------- lighthouses and a column

def stmarys(m: Mesh):
    at = (435255.03, 575383.85)
    m.turned("white", at, [(4.35, 5.5), (4.25, 8), (3.7, 18), (3.25, 28), (3.0, 35.4), (3.1, 35.8), (3.75, 36.1), (3.75, 36.45)], 32)
    _lantern(m, at, 36.45, 3.6, 1.95, 41.4, 43.75, "white")


def souter(m: Mesh):
    at, z0, z1 = (440805.86, 564168.79), 26.0, 43.9
    rad = lambda z: 3.25 - (z - z0) / (z1 - z0) * 0.85  # noqa: E731
    for kind, a, b in (("white", z0, 33.2), ("red", 33.2, 39.0), ("white", 39.0, z1)):
        m.turned(kind, at, [(rad(a), a), (rad(b), b)], 32, (a == z0, False))
    m.turned("red", at, [(2.4, z1), (3.2, z1 + 0.35), (3.2, z1 + 0.65)], 32)
    m.turned("white", at, [(2.45, z1 + 0.65), (2.45, 46.9)], 28)
    m.turned("red", at, [(2.45, 46.9), (2.85, 47.1), (2.85, 47.35)], 28)
    _lantern(m, at, 47.35, 2.75, 2.1, 50.3, 52.0, "red")


def _lantern(m: Mesh, at, z: float, rail: float, r: float, eave: float, top: float, kind: str):
    """Railed gallery, glass room, dome, vane"""
    n = 16
    a = np.arange(n) / n * 2 * np.pi
    p = np.asarray(at) + np.column_stack([np.cos(a), np.sin(a)]) * rail
    for i in range(n):
        q, w = p[i], p[(i + 1) % n]
        m.beam(kind, [*q, z], [*q, z + 1.1], 0.06, 0.06)
        m.beam(kind, [*q, z + 1.1], [*w, z + 1.1], 0.06, 0.06)
    m.turned(kind, at, [(r, z), (r, z + 0.9)], n, (False, True))
    m.turned("shell", at, [(r * 0.96, z + 0.9), (r * 0.96, eave)], n, (False, False))
    g = np.asarray(at) + np.column_stack([np.cos(a), np.sin(a)]) * r
    for i in range(n):
        m.beam(kind, [*g[i], z + 0.9], [*g[i], eave], 0.09, 0.09)
    m.turned(kind, at, [(r * 1.12, eave), (r * 1.08, eave + 0.2), (r * 0.86, eave + (top - eave) * 0.42), (r * 0.5, eave + (top - eave) * 0.72), (0.22, eave + (top - eave) * 0.84), (0.2, top)], n)


def monument(m: Mesh):
    """Grey's Monument: Earl Grey on a fluted Roman Doric column"""
    at, u = np.array([424859.7, 564425.1]), np.array([0.9925, 0.122])
    for long, z0, z1 in ((7.4, 43.2, 44.4), (6.6, 44.4, 45.2), (5.2, 45.2, 51.3), (5.9, 51.3, 51.9), (4.6, 51.9, 52.7)):
        m.block("granite", at, u, long, long, z0, z1)
    m.turned("granite", at, [(2.05, 52.7), (2.05, 53.2), (1.66, 53.5), (1.62, 60), (1.4, 73.6), (1.5, 73.7), (1.95, 74.5)], 24)
    m.block("granite", at, u, 4.3, 4.3, 74.5, 75.3)
    m.turned("granite", at, [(1.35, 75.3), (1.3, 77.6), (1.05, 78.2)], 20)
    for s in (-1, 1):
        a = at + u * s * 2.05
        m.beam("granite", [*(a - [-u[1] * 2.05, u[0] * 2.05]), 76.3], [*(a + [-u[1] * 2.05, u[0] * 2.05]), 76.3], 0.06, 0.06)
        b = at + np.array([-u[1], u[0]]) * s * 2.05
        m.beam("granite", [*(b - u * 2.05), 76.3], [*(b + u * 2.05), 76.3], 0.06, 0.06)
    # the Earl in his robes
    m.turned("ashlar", at, [(0.72, 78.2), (0.62, 79.0), (0.5, 80.2), (0.66, 81.2), (0.6, 81.7), (0.2, 82.0)], 14)
    m.turned("ashlar", at, [(0.12, 81.95), (0.27, 82.2), (0.29, 82.5), (0.16, 82.8)], 12)


# ---------- steel arches over the Tyne and the Wear

def arch(m: Mesh, c, u, half: float, foot: float, upper, lower, deck: float, apart: float, bays: int, kind="green", wide=0.95, clearance=6.5, under=True):
    """Two trussed ribs `apart` metres from the middle; upper and lower give height by distance from the crown. They run together at the foot"""
    c, u = np.asarray(c), np.asarray(u)
    v = np.array([-u[1], u[0]])
    xs = np.linspace(-half, half, bays + 1)
    near = np.clip((half - np.abs(xs)) / (half * 0.14), 0, 1) ** 0.8          # 0 at the hinge
    U, W = upper(xs), lower(xs)
    mid = foot + 0.6
    top, low = mid + (U - mid) * near + (1 - near) * 0.5, mid + (W - mid) * near - (1 - near) * 0.5
    at = lambda x, t, z: np.r_[c + u * x + v * t, z]  # noqa: E731
    show = lambda z: under or z > deck - 1  # noqa: E731
    for t in (-apart, apart):
        for i in range(bays):
            for z in (top, low):
                if show(max(z[i], z[i + 1])):
                    m.beam(kind, at(xs[i], t, z[i]), at(xs[i + 1], t, z[i + 1]), wide, 0.85)
            if show(top[i + 1]):
                a, b = (i, i + 1) if xs[i] + xs[i + 1] < 0 else (i + 1, i)
                m.beam(kind, at(xs[a], t, low[a]), at(xs[b], t, top[b]), wide * 0.55, 0.4)
        for i in range(1, bays):
            if show(top[i]):
                m.beam(kind, at(xs[i], t, low[i]), at(xs[i], t, top[i]), wide * 0.55, 0.45, np.r_[u, 0])
            if low[i] > deck + 1.5:           # hangers
                m.beam(kind, at(xs[i], t, deck), at(xs[i], t, low[i]), 0.3, 0.3, np.r_[u, 0])
            elif under and top[i] < deck - 2.5:          # posts up to the deck
                m.beam(kind, at(xs[i], t, top[i]), at(xs[i], t, deck - 1.2), 0.5, 0.5, np.r_[u, 0])
    for i in range(bays + 1):                 # between the ribs, wherever there's room for the traffic
        if low[i] > deck + clearance or (under and top[i] < deck - 1.5):
            for z in (top[i], low[i]):
                m.beam(kind, at(xs[i], -apart, z), at(xs[i], apart, z), 0.4, 0.5)
            if i < bays and (low[i + 1] > deck + clearance or (under and top[i + 1] < deck - 1.5)):
                m.beam(kind, at(xs[i], -apart, top[i]), at(xs[i + 1], apart, top[i + 1]), 0.3, 0.3)
                m.beam(kind, at(xs[i], apart, top[i]), at(xs[i + 1], -apart, top[i + 1]), 0.3, 0.3)


TYNE, TYNE_U = np.array([425320.6, 563773.21]) + np.array([-0.5130, 0.8584]) * 1.8, np.array([-0.5130, 0.8584])


def tyne(m: Mesh):
    arch(m, TYNE, TYNE_U, 80.9, 4.5, lambda x: 61.8 - 0.0082 * x * x, lambda x: 55.6 - 0.0085 * x * x, 31.0, 7.6, 26)
    v = np.array([-TYNE_U[1], TYNE_U[0]])
    for s in (-90.8, 90.0):                   # the Cornish granite towers
        for t in (-11.7, 11.7):
            at = TYNE + TYNE_U * s + v * t
            m.block("granite", at, TYNE_U, 11.4, 6.6, 3.0, 39.6, 0.965)
            m.block("granite", at, TYNE_U, 11.6, 6.8, 39.6, 40.3)
            m.block("granite", at, TYNE_U, 9.4, 5.0, 40.3, 42.9)
            m.block("granite", at, TYNE_U, 9.8, 5.4, 42.9, 43.4)
            # pilasters up the faces and mouldings round them: typical, not measured
            for z, out, tall in ((30.2, 0.9, 0.9), (36.6, 0.5, 0.6), (39.0, 0.7, 0.6)):
                m.block("granite", at, TYNE_U, 11.3 + out, 6.5 + out, z, z + tall)
            for a in (-4.95, -1.65, 1.65, 4.95):
                for b in (-3.05, 3.05):
                    m.block("granite", at + TYNE_U * a + v * b, TYNE_U, 1.3, 0.9, 3.0, 39.0)
            for a in (-5.45, 5.45):
                for b in (-2.55, 0.0, 2.55):
                    m.block("granite", at + TYNE_U * a + v * b, TYNE_U, 0.9, 1.1, 3.0, 39.0)


WEAR, WEAR_U = np.array([439660.0, 557413.5]) + np.array([-0.1197, 0.9928]) * 2.0 - np.array([0.9928, 0.1197]) * 0.33, np.array([-0.1197, 0.9928])


def wearmouth(m: Mesh):
    arch(m, WEAR, WEAR_U, 57.0, 17.5, lambda x: 51.2 - 0.0080 * x * x, lambda x: 49.0 - 0.0103 * x * x, 29.8, 8.1, 20, clearance=6.0)
    # the railway bridge next to it: a bowstring
    c = WEAR - np.array([0.9928, 0.1197]) * 34.6 + WEAR_U * 9.0
    v = np.array([-WEAR_U[1], WEAR_U[0]])
    xs = np.linspace(-46, 46, 17)
    z = 40.4 - 0.0036 * xs * xs
    for t in (-4.7, 4.7):
        at = lambda x, h, t=t: np.r_[c + WEAR_U * x + v * t, h]  # noqa: E731
        for i in range(16):
            m.beam("green", at(xs[i], z[i]), at(xs[i + 1], z[i + 1]), 0.8, 1.1)
        for i in range(17):
            m.beam("green", at(xs[i], 30.5), at(xs[i], z[i]), 0.35, 0.35)
    for i in range(4, 13):
        m.beam("green", np.r_[c + WEAR_U * xs[i] - v * 4.7, z[i]], np.r_[c + WEAR_U * xs[i] + v * 4.7, z[i]], 0.4, 0.5)


# ---------- the Gateshead Millennium Bridge: a leaning parabola, cables down to a curved deck

MILL_C, MILL_H, MILL_UP = np.array([425709.49, 563961.18, 40.12]), np.array([0.3939, -0.9191, 0.0]), np.array([-0.2408, -0.1032, 0.9651])
MILL_FEET = np.array([425697.0, 564016.0]), np.array([425740.6, 563914.0])


def millennium(m: Mesh):
    bow = lambda a: MILL_C + MILL_H * a + MILL_UP * (-0.01637 * a * a - 0.00645 * a + 9.74)  # noqa: E731
    xs = np.linspace(-54.0, 53.2, 41)
    n = np.cross(MILL_H, MILL_UP)
    rings = []
    for a in xs:                              # a kite in section, thickest at the feet
        p, d = bow(a), bow(a + 0.1) - bow(a - 0.1)
        d /= np.linalg.norm(d)
        s, k = np.cross(d, n), 0.75 + 0.75 * (abs(a) / 54) ** 1.5
        rings.append([p + n * 1.25 * k, p + s * 0.85 * k, p - n * 1.25 * k, p - s * 0.85 * k])
    m.loft("white", rings)
    a, b = MILL_FEET
    side = np.array([(a - b)[1], -(a - b)[0]]) / np.linalg.norm(a - b)
    side *= np.sign(side[0])
    for q in np.linspace(0.1, 0.9, 18):       # to the deck's near edge, where the laser saw it
        e = a + (b - a) * q + side * np.interp(q, MILL_AT, MILL_EDGE)
        m.beam("white", bow(-54 + 107.2 * q), np.r_[e, np.interp(q, MILL_AT, MILL_DECK)], 0.09, 0.09)


def _lens():
    """The water between the arch and the deck"""
    a, b = MILL_FEET
    u = (b - a) / np.linalg.norm(b - a)
    v = np.array([-u[1], u[0]])
    v *= np.sign(v[0])
    return shapely.Polygon([a - v * 17, a + v * 20, a + u * 22 + v * 48, b - u * 22 + v * 48, b + v * 20, b - v * 17])


MILL_AT = np.linspace(0.1, 0.9, 9)
MILL_EDGE, MILL_DECK = [17.6, 27.4, 34.2, 38.1, 39.4, 38.1, 33.8, 26.7, 16.9], [7.0, 7.9, 8.6, 9.0, 9.1, 9.0, 8.6, 7.9, 6.9]


# ---------- the Glasshouse (once the Sage): its roof as the laser saw it, smoothed, over glass

def glasshouse(m: Mesh):
    d = json.loads((DATA / "glasshouse.json").read_text())
    n, w = d["n"], d["w"]
    h = np.asarray(d["h"], float).reshape(n, w) / 100                  # row 0 is south; 0 = not the building
    x, y = d["x0"] + np.arange(w) * d["step"], d["y0"] + np.arange(n) * d["step"]
    X, Y = np.meshgrid(x, y)
    on = h > 0
    # the laser frays along the edge: there the roof takes the smooth run of what's around it, further in it stays as measured
    inside = ndimage.distance_transform_edt(np.pad(on, 1))[1:-1, 1:-1]
    calm = ndimage.gaussian_filter(h * on, 1.8) / np.maximum(ndimage.gaussian_filter(on.astype(float), 1.8), 1e-6)
    share = np.clip((4.5 - inside) / 3.0, 0, 1)
    h = np.where(on, h + (calm - h) * share, 0)
    q = on[:-1, :-1] & on[1:, :-1] & on[:-1, 1:] & on[1:, 1:]
    i = np.arange(n * w).reshape(n, w)
    a, b, c, e = i[:-1, :-1][q], i[:-1, 1:][q], i[1:, 1:][q], i[1:, :-1][q]
    # the grid's stairs along the edge go: its corners move onto a smooth outline
    full, foot = np.pad(q, 1), np.asarray(d["foot"], float) / 100
    around = full[:-1, :-1].astype(int) + full[1:, :-1] + full[:-1, 1:] + full[1:, 1:]
    rim = np.flatnonzero(((around > 0) & (around < 4)).ravel())
    line = shapely.Polygon(d["outline"]).buffer(-1.7).buffer(4, quad_segs=8).buffer(-8, quad_segs=8).buffer(4, quad_segs=8).simplify(0.25).exterior
    at = shapely.points(X.ravel()[rim], Y.ravel()[rim])
    to = shapely.get_coordinates(shapely.line_interpolate_point(line, shapely.line_locate_point(line, at)))
    far = np.hypot(to[:, 0] - X.ravel()[rim], to[:, 1] - Y.ravel()[rim])
    X.ravel()[rim], Y.ravel()[rim] = np.where(far < 2.6, to.T, [X.ravel()[rim], Y.ravel()[rim]])
    v = np.column_stack([X.ravel(), Y.ravel(), h.ravel()])
    top = np.concatenate([np.column_stack([a, b, c]), np.column_stack([a, c, e])])
    m.add("shell", v, top, Z)
    m.add("shell", np.column_stack([v[:, :2], foot.ravel()]), top, -Z)          # closed below: what's inside is solid to the radio
    for (r0, c0, r1, c1), other, out in (((0, 0, 0, 1), (-1, 0), (0, -1, 0)), ((1, 0, 1, 1), (1, 0), (0, 1, 0)), ((0, 0, 1, 0), (0, -1), (-1, 0, 0)), ((0, 1, 1, 1), (0, 1), (1, 0, 0))):
        r, k = np.nonzero(q & ~full[1 + other[0]:full.shape[0] - 1 + other[0], 1 + other[1]:full.shape[1] - 1 + other[1]])
        if len(r):
            g0, g1 = i[r + r0, k + c0], i[r + r1, k + c1]
            lo = lambda t: np.column_stack([v[t][:, :2], foot[t]])  # noqa: E731
            m.add("shell", np.concatenate([v[g0], v[g1], lo(g1), lo(g0)]), np.concatenate([np.column_stack([np.arange(len(r)) + g * len(r) for g in t]) for t in ((0, 1, 2), (0, 2, 3))]), np.asarray(out, float))


def _glass_area():
    f = DATA / "glasshouse.json"
    return shapely.Polygon(json.loads(f.read_text())["outline"]).buffer(8) if f.exists() else shapely.Polygon()


# ---------- Dunston Staiths: a timber pier half a kilometre long that loaded coal into ships. 98 frames; a fire took a stretch of it

STAITHS_LOW, STAITHS_FOOT = 4.0, -1.6                          # the walkway, and where the posts end in the mud
STAITHS_JETTIES = (                                            # the lower landings, outlines
    [(423403, 562628), (423378, 562606), (423383, 562601), (423406, 562620), (423426, 562630), (423446, 562636), (423458, 562638), (423495, 562637), (423495, 562654.5),
     (423488, 562655), (423488, 562648), (423466, 562647), (423442, 562644), (423420, 562637)],
    [(423776, 562657), (423794, 562660), (423809, 562632), (423813, 562634), (423799, 562661), (423811, 562664), (423814.5, 562670.5), (423777, 562665)])
STAITHS_GANTRIES = ((423466.2, 6.4, 4.6), (423476.7, 2.6, 4.4), (423503.4, 3.0, 5.0), (423583.6, 3.0, 5.2), (423610.2, 2.6, 5.6), (423690.2, 3.0, 5.0))          # east, long, tall


def _staiths_decks():
    return [np.asarray(d, float) for d in json.loads((DATA / "staiths.json").read_text())["deck"]]


def _frames(d):
    """At every frame: middle, along, across, deck height, half width"""
    u = np.gradient(d[:, :2], axis=0)
    u /= np.linalg.norm(u, axis=1)[:, None]
    return d[:, :2], u, np.column_stack([-u[:, 1], u[:, 0]]), d[:, 2], d[:, 3]


def _staiths_area():
    decks = [shapely.LineString(d[:, :2]).buffer(d[:, 3].max() + 2.5) for d in _staiths_decks()]
    # the map has the pier some 5 m too far north, and what was fitted there with it: over the river, take it all
    decks += [shapely.LineString(d[:, :2]).buffer(17).intersection(shapely.box(423400, 562600, 423830, 562700)) for d in _staiths_decks()]
    return shapely.union_all([*decks, *(shapely.Polygon(j).buffer(1.2) for j in STAITHS_JETTIES), shapely.box(423696, 562652, 423746, 562676)])


def staiths(m: Mesh):
    def beam(a, b, wide, deep, up=Z):          # open ends: they're always inside something
        a, b = np.asarray(a, float), np.asarray(b, float)
        s = np.cross((b - a) / np.linalg.norm(b - a), up)
        s = s / np.linalg.norm(s) if np.linalg.norm(s) > 1e-3 else np.array([1.0, 0, 0])
        t = np.cross(s, (b - a) / np.linalg.norm(b - a))
        ring = [s * x * wide / 2 + t * y * deep / 2 for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        m.loft("timber", [[a + r for r in ring], [b + r for r in ring]], (False, False))

    def rail(a, b, post=True):
        for h in (0.55, 1.1):
            beam(a + Z * h, b + Z * h, 0.07, 0.12)
        if post:
            beam(a, a + Z * 1.14, 0.12, 0.12)

    for d in _staiths_decks():
        c, u, v, top, half = _frames(d)
        at = lambda i, s, z: np.r_[c[i] + v[i] * s, z]  # noqa: E731
        for i in range(len(d)):
            h, z = half[i], top[i] - 0.3
            mid = (STAITHS_LOW + z) / 2 + 0.3
            n = max(3, round(2 * h / 3.4))
            side = np.r_[u[i], 0]
            for s in np.linspace(-1, 1, n + 1):
                foot = s * (h - 0.35) + (np.sign(s) * 1.0 if abs(s) == 1 else 0)          # the outer ones lean
                beam(at(i, foot, STAITHS_FOOT), at(i, s * (h - 0.35), z), 0.34, 0.34, side)
            beam(at(i, -h, z - 0.2), at(i, h, z - 0.2), 0.34, 0.4)
            beam(at(i, -h - 0.4, mid), at(i, h + 0.4, mid), 0.26, 0.34)
            beam(at(i, -h - 0.8, STAITHS_LOW - 0.25), at(i, h + 0.8, STAITHS_LOW - 0.25), 0.26, 0.34)
            for lo, hi in ((STAITHS_LOW, mid - 0.2), (mid + 0.2, z - 0.4)):
                for q in (-1, 1):
                    beam(at(i, -q * h * 0.95, lo) + side * 0.2 * q, at(i, q * h * 0.95, hi) + side * 0.2 * q, 0.12, 0.26, side)
            if i + 1 == len(d):
                break
            j, H, Zj = i + 1, half[i + 1], top[i + 1] - 0.3
            nxt = (STAITHS_LOW + Zj) / 2 + 0.3
            for q in (-1, 0, 1):
                beam(at(i, q * (h - 0.35), z - 0.02), at(j, q * (H - 0.35), Zj - 0.02), 0.3, 0.36)
            for q in (-1, 1):
                beam(at(i, q * h, mid), at(j, q * H, nxt), 0.22, 0.3)
                beam(at(i, q * (h + 0.5), STAITHS_LOW - 0.25), at(j, q * (H + 0.5), STAITHS_LOW - 0.25), 0.22, 0.3)
                if i % 5 == 2:
                    beam(at(i, q * h, STAITHS_LOW), at(j, q * H, Zj - 0.3), 0.12, 0.24)
                rail(at(i, q * (h - 0.1), top[i]), at(j, q * (H - 0.1), top[j]))
            # planks on top, and a narrow walkway under the river side
            ring = lambda k, a, b, t: [at(k, a, t - 0.16), at(k, b, t - 0.16), at(k, b, t), at(k, a, t)]  # noqa: E731
            m.loft("timber", [ring(i, -h, h, top[i]), ring(j, -H, H, top[j])], (i == 0, j + 1 == len(d)))
            m.loft("timber", [ring(i, h - 1.6, h + 0.6, STAITHS_LOW), ring(j, H - 1.6, H + 0.6, STAITHS_LOW)], (i == 0, j + 1 == len(d)))
            rail(at(i, h + 0.55, STAITHS_LOW), at(j, H + 0.55, STAITHS_LOW))
    for p in STAITHS_JETTIES:
        g = shapely.orient_polygons(shapely.Polygon(p))
        q = shapely.get_coordinates(g)[:-1]
        tri = [np.asarray(t.exterior.coords)[:3] for t in shapely.constrained_delaunay_triangles(g).geoms]
        for z, way in ((STAITHS_LOW, Z), (STAITHS_LOW - 0.35, -Z)):
            v = np.concatenate([np.column_stack([t, np.full(3, z)]) for t in tri])
            m.add("timber", v, np.arange(len(v)).reshape(-1, 3), way)
        for a, b in zip(q, np.roll(q, -1, 0)):
            out = np.r_[(b - a)[1], -(b - a)[0], 0]
            m.add("timber", [np.r_[a, 3.65], np.r_[b, 3.65], np.r_[b, 4.0], np.r_[a, 4.0]], [(0, 1, 2), (0, 2, 3)], out)
        for a, b in zip(p[2:7], p[3:8]) if len(p) > 8 and p[0][0] < 423500 else [(p[0], p[1])]:          # a rail along the river's side
            for k in range(n := max(1, round(np.hypot(b[0] - a[0], b[1] - a[1]) / 4))):
                e = [np.r_[np.array(a) + (np.array(b) - np.array(a)) * t / n, STAITHS_LOW] for t in (k, k + 1)]
                rail(*e)
        inner = g.buffer(-0.5)
        x0, y0, x1, y1 = inner.bounds
        for x in np.arange(x0 + 0.5, x1, 5.2):
            line = shapely.LineString([(x, y0 - 1), (x, y1 + 1)]).intersection(inner)
            for part in shapely.get_parts(line):
                e = shapely.get_coordinates(part)
                for t in np.linspace(0, 1, max(2, int(part.length // 4.5) + 1)) if len(e) == 2 else ():
                    a = e[0] + (e[1] - e[0]) * t
                    beam(np.r_[a, STAITHS_FOOT], np.r_[a, 3.8], 0.32, 0.32)
    c, u, v, top, half = _frames(_staiths_decks()[0])
    for east, long, tall in STAITHS_GANTRIES:          # what's left of the loading gear: open frames over the deck
        i = int(np.argmin(np.abs(c[:, 0] - east)))
        at = lambda s, t, z: np.r_[c[i] + v[i] * s + u[i] * t, z]  # noqa: E731
        h, z, t = half[i] + 0.25, top[i], long / 2
        for q in (-1, 1):
            for e in (-1, 1):
                beam(at(q * h, e * t, z - 0.3), at(q * h, e * t, z + tall), 0.32, 0.32, np.r_[u[i], 0])
            for k in (0.62, 1.0):
                beam(at(q * h, -t, z + tall * k), at(q * h, t, z + tall * k), 0.26, 0.3)
                beam(at(-h, q * t, z + tall * k), at(h, q * t, z + tall * k), 0.26, 0.34)
            for s in np.linspace(-1, 1, 6)[:-1]:
                beam(at(s * h, q * t, z + tall * 0.62), at((s + 0.4) * h, q * t, z + tall), 0.12, 0.2)
    a, b = _staiths_decks()[0][-1], _staiths_decks()[1][0]          # the burnt stretch: stumps in the water
    rnd = np.random.default_rng(3)
    for f in np.linspace(0, 1, 10)[1:-1]:
        p = a[:2] + (b[:2] - a[:2]) * f
        for s in np.linspace(-5, 5, 5):
            if rnd.random() < 0.75:
                q = p + np.array([rnd.normal(0, 0.3), s + rnd.normal(0, 0.3)])
                beam(np.r_[q, STAITHS_FOOT], np.r_[q + rnd.normal(0, 0.15, 2), rnd.uniform(1.6, 3.9)], 0.32, 0.32)


# ---------- Tynemouth Castle: the gatehouse, a hollow keep over a vaulted passage. Walls and heights are the laser's, openings are typical

CASTLE, CASTLE_U = np.array([437194.0, 569396.0]), np.array([0.99929, -0.03769])


def castle(m: Mesh):
    v = np.array([-CASTLE_U[1], CASTLE_U[0]])

    def box(x0, x1, y0, y1, z0, z1):          # metres east and north of the middle of the gate, along its walls
        m.block("ashlar", CASTLE + CASTLE_U * (x0 + x1) / 2 + v * (y0 + y1) / 2, CASTLE_U, x1 - x0, y1 - y0, z0, z1)

    def wall(x0, x1, y0, y1, z0, z1, holes=()):
        """A wall along its longer side, with holes (from, to, sill, head)"""
        along_x = x1 - x0 > y1 - y0
        a, b = (x0, x1) if along_x else (y0, y1)
        put = (lambda p, q, lo, hi: box(p, q, y0, y1, lo, hi)) if along_x else (lambda p, q, lo, hi: box(x0, x1, p, q, lo, hi))
        for p, q, lo, hi in sorted(holes):
            put(a, p, z0, z1)
            if lo > z0:
                put(p, q, z0, lo)
            put(p, q, hi, z1)
            a = q
        put(a, b, z0, z1)
    low, high = -0.6, 3.2          # the passage, south and north side
    # the tower in front: two solid halves, the way through between them, a parapet
    for y0, y1 in ((-4.6, low), (high, 6.6)):
        box(-16.5, -4.9, y0, y1, 27.5, 34.4)
    box(-15.6, -4.9, low - 0.1, high + 0.1, 34.4, 36.0)
    for y0, y1 in ((-4.6, low - 0.1), (high + 0.1, 6.6)):
        box(-16.5, -4.9, y0, y1, 34.4, 36.0)
    wall(-16.5, -4.9, 5.7, 6.6, 36.0, 38.2)
    wall(-16.5, -4.9, -4.6, -3.7, 36.0, 38.1)
    wall(-15.6, -14.8, -3.7, 5.7, 36.0, 37.9)
    # an open yard between its two side walls
    box(-4.9, 0.0, 5.0, 6.6, 28.0, 37.6)
    box(-4.9, 0.0, -4.6, -2.4, 28.0, 36.6)
    # the keep: the vault it stands on, four walls 3 m thick and no roof
    for y0, y1 in ((-9.0, low), (high, 8.3)):
        box(0.0, 12.0, y0, y1, 27.5, 35.0)
    box(0.0, 12.0, -9.0, 8.3, 35.0, 36.1)
    window = lambda at, wide, lo, hi: (at - wide / 2, at + wide / 2, lo, hi)  # noqa: E731
    wall(0.0, 2.9, -9.0, 8.3, 36.1, 47.9, [window(1.3, 2.2, 38.2, 42.0), window(-4.5, 1.2, 41.5, 44.0)])
    wall(9.1, 12.0, -9.0, 8.3, 36.1, 47.9, [window(1.3, 2.4, 38.2, 42.4), window(5.2, 1.2, 41.5, 44.0)])
    wall(2.9, 9.1, 6.8, 8.3, 36.1, 47.8, [window(6.0, 1.4, 40.0, 43.0)])
    wall(2.9, 9.1, -9.0, -6.2, 36.1, 47.2, [window(6.0, 1.2, 36.2, 38.4)])
    for x0, x1, y0, y1, top in ((-0.6, 2.4, 6.2, 8.9, 49.1), (9.6, 12.6, 6.2, 8.9, 48.6), (-0.6, 2.4, -9.6, -7.0, 48.5), (9.6, 12.6, -9.6, -6.2, 49.1)):
        box(x0, x1, y0, y1, 36.1, top)          # turrets on the corners
    # the rooms against its south side, open to the sky
    box(4.4, 15.2, -15.0, -9.0, 29.0, 36.0)
    wall(4.4, 6.4, -15.0, -9.0, 36.0, 44.0, [window(-12.0, 1.1, 38.6, 40.8)])
    wall(6.4, 15.2, -15.0, -13.4, 36.0, 43.2, [window(9.2, 1.3, 38.6, 41.0), window(12.6, 1.3, 38.6, 41.0)])
    wall(13.9, 15.2, -13.4, -9.0, 36.0, 45.4)
    # the wall behind it, with its own gate
    wall(13.4, 15.0, -6.0, 3.6, 29.0, 38.0, [window(1.2, 3.2, 29.0, 35.0)])


def _castle_area():
    v = np.array([-CASTLE_U[1], CASTLE_U[0]])
    return shapely.union_all([shapely.Polygon([CASTLE + CASTLE_U * x + v * y for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))])
                              for x0, x1, y0, y1 in ((-18, 1, -6, 8), (-1.5, 13.5, -10, 10), (3.5, 16.5, -16, 5), (3.5, 42, -50, -13), (13, 42, -20, -12))])          # the last two: a grassy gun platform that was drawn as a building


def newcastle() -> list[Landmark]:
    P = shapely.Point
    return [
        Landmark("angel", angel, _strip(ANGEL, ANGEL_U, -29, 29, 3.0), title="Angel of the North"),
        Landmark("penshaw", penshaw, _strip(PENSHAW_AT, PENSHAW_U, -17.5, 17.5, 10.0), title="Penshaw Monument"),
        Landmark("stmarys", stmarys, P(435255.03, 575383.85).buffer(5.2), 24.0, "St Mary's Lighthouse"),
        Landmark("souter", souter, P(440805.86, 564168.79).buffer(4.2), 36.0, "Souter Lighthouse"),
        Landmark("monument", monument, P(424859.7, 564425.1).buffer(9), title="Grey's Monument"),
        Landmark("tyne", tyne, _strip(TYNE, TYNE_U, -100, 100, 16.5), 33.5, "Tyne Bridge", ("steel",)),
        Landmark("wearmouth", wearmouth, shapely.union(_strip(WEAR, WEAR_U, -56, 56, 12), _strip(WEAR - np.array([0.9928, 0.1197]) * 34.6, WEAR_U, -45, 62, 8)), 32.5, "Wearmouth Bridge", ("steel",)),
        Landmark("millennium", millennium, _lens(), title="Gateshead Millennium Bridge", gone=("steel",)),
        Landmark("glasshouse", glasshouse, _glass_area(), title="The Glasshouse"),
        Landmark("swing", None, shapely.Point(), pier=shapely.LineString([(425157, 563664), (425222, 563712), (425283, 563762)]).buffer(11)),
        Landmark("castle", castle, _castle_area(), title="Tynemouth Castle"),
        Landmark("priory", None, P(), old=((shapely.box(437340, 569380, 437376, 569410), "ruin"),          # the church
                                               (shapely.box(437150, 569325, 437345, 569430), "stone"), (shapely.box(437376, 569330, 437465, 569380), "stone"))),
        Landmark("staiths", staiths, _staiths_area(), title="Dunston Staiths", gone=("deck", "side", "stone", "steel", "pier", "jetty", "hull", "cabin")),
    ]


# ---------- Teesside: every size below was read off the laser points, seen from the side of each bridge (along it x, across it t).
# Bracing between the levels follows the points where they show it; sections of the bars are typical ones

class _Along:
    """Points of a bridge by x along it, t across it and height"""

    def __init__(self, at, u, x0: float = 0.0, t0: float = 0.0):
        self.u = np.asarray(u, float) / np.linalg.norm(u)
        self.v = np.array([-self.u[1], self.u[0]])
        self.c = np.asarray(at, float) + self.u * x0 + self.v * t0
        self.out = np.r_[self.u, 0.0]

    def __call__(self, x: float, t: float, z: float) -> np.ndarray:
        return np.r_[self.c + self.u * x + self.v * t, z]

    def strip(self, x0: float, x1: float, half: float):
        return _strip(self.c, self.u, x0, x1, half)


TRANS = _Along((449991.0, 521300.5), (104, 167), -0.6, -1.8)
TRANS_TOP = ((3.0, 53.0), (8.5, 58.1), (12, 58.4), (20, 59.0), (28, 59.7), (36, 60.6), (44, 61.8), (52, 63.3), (60, 64.9), (68, 66.7), (76, 68.8), (86, 71.3), (92, 69.0), (100, 65.5), (108, 61.9), (116, 58.2), (124.5, 54.2))
TRANS_LEVELS = (5.0, 10.0, 14.0, 18.5, 23.4, 28.4, 33.4, 37.7, 42.5, 47.0, 51.6)


def transporter(m: Mesh):
    """The Tees Transporter Bridge, 1911: two cantilevers on four-legged towers, and a car that hangs from them"""
    p, half, tower, low = TRANS, 5.4, 86.0, 52.3
    top = lambda x: float(np.interp(abs(x), *zip(*TRANS_TOP)))  # noqa: E731
    bar = lambda a, b, wide, deep=None: m.beam("blue", a, b, wide, deep or wide)  # noqa: E731
    step = tower / 7
    for side in (-1, 1):
        for t in (-half, half):
            xs = [x for x, _ in TRANS_TOP]
            for a, b in zip(xs, xs[1:]):
                bar(p(side * a, t, top(a)), p(side * b, t, top(b)), 0.55, 0.6)
            for i in range(1, 10):          # a W between the chords, with a post under each peak and half way
                a, b = i * step, (i + 1) * step
                lo, hi = (a, b) if i % 2 else (b, a)
                zh = min(top(hi), 200.0)
                bar(p(side * lo, t, low), p(side * hi, t, zh), 0.34)
                if zh - low > 6:
                    bar(p(side * (lo + hi) / 2, t, low), p(side * (lo + hi) / 2, t, (low + zh) / 2), 0.2)
                    bar(p(side * hi, t, low), p(side * (lo + hi) / 2, t, (low + zh) / 2), 0.2)
                if not i % 2:
                    bar(p(side * a, t, low), p(side * a, t, top(a)), 0.26)
            bar(p(side * 133, t, low), p(side * 131, t * 1.05, 4.0), 0.22)          # what holds the ends down
        for i in range(2, 10):
            x = i * step
            if top(x) > low + 4:
                bar(p(side * x, -half, top(x) - 0.2), p(side * x, half, top(x) - 0.2), 0.3)
                if i not in (6, 9):
                    bar(p(side * x, -half, top(x) - 0.3), p(side * (x + step), half, top(x + step) - 0.3), 0.18)
        # the tower: up through the deck to the peak
        for t in (-half - 0.4, half + 0.4):
            bar(p(side * tower, t, 51.0), p(side * tower, t, 71.4), 1.2, 0.9)
        for z in (56.0, 63.5, 71.0):
            bar(p(side * tower, -half, z), p(side * tower, half, z), 0.5, 0.7)
        for a, b in ((56.0, 63.5), (63.5, 71.0)):
            for s in (-1, 1):
                bar(p(side * tower, -half * s, a), p(side * tower, half * s, b), 0.25)
        for q in (-1, 1):                   # its legs lean out, both ways
            x = lambda k, z: side * (85.9 if not k else 88.2 + (51.6 - z) * 0.166)  # noqa: E731
            t = lambda k, z: q * (6.2 if not k else 8.3 + (51.6 - z) * 0.158)  # noqa: E731
            at = lambda i, j, z: p(x(i, z), t(j, z), z)  # noqa: E731
            faces = [((0, 0), (1, 0)), ((1, 0), (1, 1)), ((1, 1), (0, 1)), ((0, 1), (0, 0))]
            for c in ((0, 0), (1, 0), (1, 1), (0, 1)):
                bar(at(*c, 4.5), at(*c, 51.8), 0.55)
                m.block("granite", at(*c, 5.0)[:2], p.u, 2.8, 2.8, -4.0, 4.6)
            for k, (a, b) in enumerate(faces):
                for z in TRANS_LEVELS[1:]:
                    bar(at(*a, z), at(*b, z), 0.28)
                for j, (z0, z1) in enumerate(zip(TRANS_LEVELS, TRANS_LEVELS[1:])):
                    one, two = (a, b) if (j + k) % 2 else (b, a)
                    bar(at(*one, z0), at(*two, z1), 0.2)
                    if j < 6:
                        bar(at(*two, z0), at(*one, z1), 0.2)
    for t in (-half, half):
        bar(p(-133.5, t, low), p(133.5, t, low), 0.6, 1.0)
        bar(p(-133.5, t * 1.12, 54.1), p(133.5, t * 1.12, 54.1), 0.1)          # the walkway's rail
        m.beam("blue", p(-133.5, t * 0.88, 52.9), p(133.5, t * 0.88, 52.9), 1.5, 0.12)
    for x in np.linspace(-133, 133, 45):
        bar(p(x, -half, low), p(x, half, low), 0.35, 0.7)
    # the car, on the south bank as the laser saw it
    x = -89.8
    m.block("blue", p(x, 0, 0)[:2], p.u, 13.0, 11.2, 4.4, 5.1)
    for t in (-4.6, 4.6):
        m.block("blue", p(x, t, 0)[:2], p.u, 12.4, 1.9, 5.1, 6.3)
        m.block("shell", p(x, t, 0)[:2], p.u, 12.2, 1.75, 6.3, 7.8)
        m.block("white", p(x, t, 0)[:2], p.u, 12.8, 2.3, 7.8, 8.1)
    m.block("white", p(x, 0, 0)[:2], p.u, 12.8, 11.2, 9.5, 9.8, 0.93)
    for a in (-6.0, 6.0):
        for t in (-5.3, 5.3):
            bar(p(x + a, t, 5.0), p(x + a, t, 9.6), 0.25)
            for b in (a, -a):
                bar(p(x + a, t, 9.7), p(x + (b * 1.3 if b == a else b * 0.2), t * 0.75, 51.6), 0.07)
    m.block("blue", p(x, 0, 0)[:2], p.u, 17.5, 8.6, 51.2, 51.7)


NEWPORT = _Along((447849.0, 519874.0), (80, -24), 4.7, 3.95)
NEWPORT_BACK = ((12.0, 63.0), (15.0, 59.0), (20.3, 54.8), (27.0, 51.4), (33.8, 49.8), (40.7, 48.3), (45.8, 47.5), (50.9, 46.9), (57.6, 46.5))


def newport(m: Mesh):
    """The Tees Newport Bridge, 1934: a road span that could be lifted between two towers"""
    p, half, front, deck = NEWPORT, 6.9, 39.2, 11.0
    bar = lambda a, b, wide, deep=None, up=Z: m.beam("green", a, b, wide, deep or wide, up)  # noqa: E731
    back = lambda z: float(np.interp(z, *zip(*NEWPORT_BACK)))  # noqa: E731
    for side in (-1, 1):
        for t in (-half, half):
            bar(p(side * front, t, 9.5), p(side * front, t, 57.6), 0.9, 1.1)
            for (a, _), (b, _) in zip(NEWPORT_BACK, NEWPORT_BACK[1:]):
                bar(p(side * back(a), t, a), p(side * back(b), t, b), 0.9, 0.9, p.out)
            z = [q for q, _ in NEWPORT_BACK[2:]]
            for i, (a, b) in enumerate(zip(z, z[1:])):          # its two sides
                bar(p(side * front, t, a), p(side * back(a), t, a), 0.4, 0.5)
                bar(p(side * (front if i % 2 else back(a)), t, a), p(side * (back(b) if i % 2 else front), t, b), 0.35)
            bar(p(side * front, t, 15.2), p(side * back(20.3), t, 20.3), 0.4)
        for i, (z, x) in enumerate(NEWPORT_BACK[2:]):          # across the road: a tie at each level, a peak between two
            for q in (front, x):
                bar(p(side * q, -half, z), p(side * q, half, z), 0.45, 0.7)
                if i + 3 < len(NEWPORT_BACK):
                    up, xu = NEWPORT_BACK[i + 3]
                    for s in (-1, 1):
                        bar(p(side * q, s * half, z), p(side * (q if q == front else xu), 0, up), 0.3)
        # the machinery on top: platform, the wheels the ropes ran over, a hut
        m.block("green", p(side * 42.0, 0, 0)[:2], p.u, 11.0, 22.8, 57.3, 57.8)
        for t in (-10.0, -7.6, -5.2, -2.9, 2.9, 5.2, 7.6, 10.0):
            a = np.arange(20) / 20 * 2 * np.pi
            ring = lambda w: [p(side * 41.4 + 2.5 * np.cos(q), w, 58.9 + 2.5 * np.sin(q)) for q in a]  # noqa: E731
            m.loft("green", [ring(t - 0.45), ring(t + 0.45)])
        m.block("green", p(side * 43.3, 0, 0)[:2], p.u, 3.6, 3.4, 57.8, 62.9)
        m.block("green", p(side * 43.3, 0, 0)[:2], p.u, 4.2, 4.0, 62.9, 63.7, 0.3)
        for t in (-half, half):
            for end in (-1, 1):
                bar(p(side * 42 + end * 5.4, t * 1.62, 58.9), p(side * 42 + end * 5.4, 0, 58.9), 0.08)
    # the lifting span
    top = lambda x: 23.0 - 0.0039 * x * x  # noqa: E731
    xs, low = np.linspace(-38.6, 38.6, 13), deck - 0.8
    for t in (-6.6, 6.6):
        for i in range(12):
            a, b = xs[i], xs[i + 1]
            bar(p(a, t, top(a)), p(b, t, top(b)), 0.6, 0.65)
            bar(p(a, t, low), p(b, t, low), 0.6, 0.8)
            one, two = (a, b) if a + b > 0 else (b, a)
            bar(p(one, t, top(one)), p(two, t, low), 0.38)
        for x in xs:
            bar(p(x, t, low), p(x, t, top(x)), 0.45, 0.5, p.out)
    for i, x in enumerate(xs):
        bar(p(x, -6.6, top(x)), p(x, 6.6, top(x)), 0.4, 0.55)
        bar(p(x, -6.6, low - 0.4), p(x, 6.6, low - 0.4), 0.5, 0.9)
        if i < 12:
            for s in (-1, 1):
                bar(p(x, -6.6 * s, top(x)), p(xs[i + 1], 6.6 * s, top(xs[i + 1])), 0.2)
    m.block("green", p(0, 0, 0)[:2], p.u, 8.6, 15.0, 23.0, 26.4)          # the winding house on its back
    m.block("green", p(0, 0, 0)[:2], p.u, 10.0, 16.4, 27.2, 29.6, 0.12)
    m.block("shell", p(0, 0, 0)[:2], p.u, 8.4, 14.8, 26.4, 27.2)


INF = _Along((445409.5, 519063.0), (33, 182))
#        x, height, half of its width, middle: one rib at the ends, two side by side where the arches meet
INF_ARCH = np.array([(-91.5, 9.2, .45, -3.0), (-86, 13.8, .45, -3.0), (-80, 18.0, .55, -3.0), (-74, 21.7, .8, -2.95), (-68, 24.2, .95, -2.9), (-62, 25.6, 1.2, -3.0), (-56, 26.0, 1.4, -2.95), (-50, 25.1, 1.8, -2.9),
                     (-44, 22.9, 2.3, -2.85), (-38, 19.5, 2.65, -2.75), (-34.5, 17.6, 2.8, -2.8), (-31, 16.9, 2.9, -2.9), (-27.5, 17.9, 2.95, -2.85), (-24, 20.0, 2.95, -2.8), (-20, 23.5, 2.85, -2.7), (-14, 28.8, 2.65, -2.7), (-8, 32.8, 2.35, -2.7), (-2, 36.2, 2.2, -2.6),
                     (4, 39.0, 2.0, -2.55), (10, 41.0, 1.75, -2.6), (16, 42.4, 1.6, -2.5), (22, 43.1, 1.5, -2.5), (28, 43.1, 1.4, -2.45), (34, 42.5, 1.15, -2.35), (40, 41.3, 1.1, -2.3), (46, 39.5, .9, -2.25), (52, 37.1, .8, -2.2), (58, 34.2, .7, -2.2), (64, 30.6, .7, -2.1), (70, 26.5, .55, -2.1), (76, 22.2, .5, -2.2), (82, 17.0, .45, -2.2), (89, 10.2, .45, -2.2)])
INF_DECK = ((-90, 9.1), (-56, 10.4), (-20, 11.2), (10, 11.4), (40, 11.2), (64, 10.7), (89, 9.7))


def infinity(m: Mesh):
    """The Infinity Bridge, 2009: two arches that run into one another over the river"""
    p, A = INF, INF_ARCH
    x = np.linspace(A[0, 0], A[-1, 0], 73)
    z, h, c = (np.interp(x, A[:, 0], A[:, k]) for k in (1, 2, 3))
    z = np.convolve(np.pad(z, 1, mode="edge"), [0.2, 0.6, 0.2], "valid")

    def rib(i0, i1, off, half):
        rings = []
        for i in range(i0, i1 + 1):
            a, b = max(i - 1, 0), min(i + 1, len(x) - 1)
            d = np.array([x[b] - x[a], z[b] - z[a]]) / np.hypot(x[b] - x[a], z[b] - z[a])
            n = np.array([-d[1], d[0]]) * 0.42
            rings.append([p(x[i] + n[0] * k, c[i] + off(i) + half(i) * w, z[i] + n[1] * k) for w, k in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
        m.loft("white", rings)

    two = np.flatnonzero(h > 2.0)
    a, b = int(two[0]), int(two[-1])
    rib(0, a, lambda i: 0.0, lambda i: h[i])
    rib(b, len(x) - 1, lambda i: 0.0, lambda i: h[i])
    for s in (-1, 1):
        rib(a, b, lambda i, s=s: s * (h[i] - half(i)), half := lambda i: 0.55 + 0.45 * float(np.clip((2.35 - h[i]) / 0.35, 0, 1)))
        for q in (-1, 1):                   # where they meet: legs down past the deck to the pier
            m.beam("white", p(-31 + q * 5.6, -2.85 + s * 2.4, 19.0), p(-31 - q * 0.6, -2.85 + s * 2.5, 10.4), 0.7, 0.7)
            m.beam("white", p(-31 - q * 0.6, -2.85 + s * 2.5, 10.6), p(-31 - q * 4.0, -2.85 + s * 2.2, 2.6), 0.8, 0.8)
    m.block("granite", p(-31, -2.85, 0)[:2], p.u, 11.0, 6.4, -4.0, 3.0)
    deck = lambda q: float(np.interp(q, *zip(*INF_DECK)))  # noqa: E731
    for q in np.arange(-79.5, 83, 7.5):          # hangers to both edges of the deck
        t, w, up = (float(np.interp(q, x, k)) for k in (c, h, z))
        if up > deck(q) + 2.5:
            for s in (-1, 1):
                m.beam("white", p(q, t + s * w * 0.8, up - 0.3), p(q, -2.8 + s * 2.9, deck(q)), 0.08, 0.08)


def on_legs(m: Mesh, outline, way: _Along, tops, sand: float, every: float = 6.1, legs: str = "timber", first: float = 1.5, rail: bool = True):
    """A seaside pier: a timber deck of the map's outline on trestles, with a rail. The laser can't tell one from a solid quay, seen from above,
    so somebody has to say which is which. tops: (distance along `way`, height of the deck); sand: height the legs stand in;
    first: metres from its beginning to the first pair of legs"""
    top = lambda x: float(np.interp(x, *zip(*tops)))  # noqa: E731
    along = lambda q: (np.asarray(q)[..., :2] - way.c) @ way.u  # noqa: E731
    side = lambda q: (np.asarray(q)[..., :2] - way.c) @ way.v  # noqa: E731
    xs = along(shapely.get_coordinates(outline))
    x0, x1 = xs.min(), xs.max()
    cuts = np.linspace(x0, x1, int((x1 - x0) / 3.0) + 2)
    for a, b in zip(cuts, cuts[1:]):
        for q in shapely.get_parts(outline.intersection(way.strip(a, b, 60))):
            if q.geom_type != "Polygon" or q.area < 0.05:
                continue
            ring = shapely.get_coordinates(q.convex_hull.exterior)[:-1]
            z = [top(x) for x in along(ring)]
            m.loft("timber", [np.c_[ring, np.array(z) - 0.42], np.c_[ring, z]])
    for x in np.arange(x0 + first, x1 - 0.5, every):
        cut = outline.intersection(shapely.LineString([way(x, -60, 0)[:2], way(x, 60, 0)[:2]]))
        if cut.is_empty:
            continue
        t = side(shapely.get_coordinates(cut))
        a, b, z = t.min() + 0.5, t.max() - 0.5, top(x) - 0.4
        feet = (a - 0.5, b + 0.5)
        for up, down in zip((a, b), feet):
            m.beam(legs, way(x, up, z), way(x, down, sand - 2.5), 0.32, 0.32)
        m.beam(legs, way(x, a - 0.2, z - 0.15), way(x, b + 0.2, z - 0.15), 0.3, 0.35)
        mid = (z + sand) / 2
        m.beam(legs, way(x, (a + feet[0]) / 2, mid), way(x, (b + feet[1]) / 2, mid), 0.14, 0.14)
        for s, e in ((a, b), (b, a)):
            m.beam(legs, way(x, s, z - 0.3), way(x, (e + (feet[1] if e == b else feet[0])) / 2, mid), 0.09, 0.09)
    if not rail:
        return
    edge = outline.buffer(-0.12).exterior
    n = max(8, int(edge.length / 2.4))
    p = shapely.get_coordinates(shapely.line_interpolate_point(edge, np.arange(n) / n, normalized=True))
    p = np.c_[p, [top(x) for x in along(p)]]
    for i in range(n):
        a, b = p[i], p[(i + 1) % n]
        if min(along(a), along(b)) < x0 + 0.6:          # the way in
            continue
        m.beam("white", a, a + [0, 0, 0.95], 0.07, 0.07)
        for h in (0.5, 0.95):
            m.beam("white", a + [0, 0, h], b + [0, 0, h], 0.05, 0.05)


SALT = _Along((466648.18, 521800.66), (0.30130, 0.95353))
SALT_DECK = shapely.Polygon([(466630.9, 521743.1), (466660.5, 521826.7), (466662.2, 521827.6), (466663.1, 521830.1), (466662.4, 521831.9), (466675.4, 521870.9), (466677.3, 521871.5), (466678.3, 521874.4), (466677.4, 521876.2), (466691.4, 521917.0), (466694.3, 521916.0),
                             (466696.4, 521922.6), (466694.8, 521926.2), (466689.8, 521927.9), (466686.3, 521926.1), (466684.0, 521919.8), (466686.6, 521918.8), (466672.4, 521877.9), (466670.6, 521877.0), (466669.6, 521874.4), (466670.6, 521872.6), (466657.4, 521833.6), (466655.5, 521833.0),
                             (466654.6, 521830.1), (466655.4, 521828.4), (466625.5, 521745.1), (466625.0, 521737.8), (466630.3, 521736.8)])


def saltburn(m: Mesh):
    """Saltburn Pier, 1869"""
    on_legs(m, SALT_DECK, SALT, ((-66, 6.0), (-60, 6.2), (-50, 6.5), (-40, 6.8), (-30, 7.1), (-22, 7.22), (130, 7.22)), 2.0)


# Steetley Pier, Hartlepool: the disused pier that brought sea water to the magnesia works. Everything but the bracing is from the laser points:
# the deck, the 20 m that were taken out by the beach to keep people off, the raised channels along both sides, and legs every 7.66 m
STEET = _Along((450863.44, 535349.69), (0.57103, 0.82093))
STEET_SHORE, STEET_SEA = STEET.strip(-112, -22, 4.3), STEET.strip(-2, 462, 4.6)
STEET_HEAD = shapely.Polygon([STEET(x, t, 0)[:2] for x, t in ((462, -30), (474.5, -30), (474.5, 4.6), (462, 4.6))])
STEET_TOPS = ((-112, 12.0), (-100, 11.7), (-84, 11.25), (-68, 10.8), (-52, 10.4), (-36, 10.1), (-22, 10.0), (-2, 10.1), (480, 10.1))
STEET_SIDES = ((-2, 462, -3.7, -2.4, 11.08), (-2, 474, 2.2, 3.5, 11.08), (285, 345, -4.6, -3.7, 11.5),          # from, to, side to side, top
               (462, 463.6, -28, -14, 12.1), (462, 463.6, -14, -3.7, 11.1), (472.4, 474.4, -24, -12, 12.2), (472.4, 474.4, -12, 2.2, 11.1), (464, 474, -30, -28.6, 11.3))


def steetley(m: Mesh):
    on_legs(m, STEET_SHORE, STEET, STEET_TOPS, -0.5, 7.66, rail=False)
    on_legs(m, STEET_SEA, STEET, STEET_TOPS, -0.5, 7.66, first=4.43, rail=False)
    across = _Along(STEET(468.25, 0, 0)[:2], STEET.v)          # the head lies the other way
    on_legs(m, STEET_HEAD, across, ((-40, 10.1), (10, 10.1)), -0.5, 6.3, rail=False)
    for x0, x1, a, b, top in STEET_SIDES:
        for u, w in zip((q := np.linspace(x0, x1, max(2, int((x1 - x0) / 40) + 1))), q[1:]):          # not in one piece: squares cut them
            m.loft("timber", [[STEET(x, t, z) for x, t in ((u, a), (w, a), (w, b), (u, b))] for z in (10.05, top)])


def teesside() -> list[Landmark]:
    steet = shapely.union_all([STEET_SHORE, STEET_SEA, STEET_HEAD])
    return [
        Landmark("transporter", transporter, shapely.union_all([TRANS.strip(s * 91 - 9, s * 91 + 9, 17) for s in (-1, 1)] + [TRANS.strip(-134, 134, 6.5)]), 12.5, "Transporter Bridge", ("steel",)),
        Landmark("newport", newport, NEWPORT.strip(-66, 66, 12.5), 14.0, "Newport Bridge", ("steel",)),
        Landmark("infinity", infinity, INF.strip(-93, 91, 5.5), 13.0, "Infinity Bridge", ("steel",)),
        Landmark("saltburn", saltburn, SALT_DECK.buffer(4).intersection(SALT.strip(-65, 160, 40)), 3.0, "Saltburn Pier", ("pier", "jetty", "side", "deck"), legs=SALT_DECK.buffer(2)),
        Landmark("steetley", steetley, steet.buffer(5), 6.0, "Steetley Pier", ("pier", "jetty", "side", "deck", "hull", "cabin"), legs=steet.buffer(2)),
        Landmark("infinity pier", None, INF.strip(-41, -21, 9), gone=("pier",)),
    ]


REGIONS = {"newcastle": newcastle, "teesside": teesside}
# built by the general rules, and still what people look for
ALSO = {"newcastle": [("St James' Park", 424316, 564622), ("Stadium of Light", 439318, 557915), ("Tynemouth Priory", 437268, 569377), ("Marsden Rock", 440037, 564999)],
        "teesside": [("Yarm Viaduct", 441737, 512950), ("Riverside Stadium", 450716, 520626), ("The Heugh Lighthouse", 453196, 533808), ("Gisborough Priory", 461683, 516033), ("Roseberry Topping", 457904, 512598),
                     ("Wilton Castle", 458140, 519651), ("Tees Viaduct", 447369, 519661), ("Victoria Park", 450853, 532952)]}


RUINED = {"ruins", "ruin", "collapsed"}
KEPT = {"church", "chapel", "castle", "monastery", "abbey", "temple", "tower", "ruins"}          # kinds of building a ruin can still be mapped as


def ruins(region) -> list[Landmark]:
    """The buildings the map calls ruins, or that stand in a place it calls one: bare broken stone, no windows, no chimneys. An abbey's
    outlying walls are often drawn without a word; a house with a kind of its own inside such a place stays a house."""
    from .sources import osm, overture
    a, b = osm.extract(region)["areas"], overture.load_layer(region, "buildings")
    own = a["tags"].map(lambda t: str(t.get("building")) in RUINED).to_numpy(bool)
    place = a["tags"].map(lambda t: t.get("historic") == "ruins" or t.get("ruins", "no") != "no").to_numpy(bool)
    named = np.array([str(c) in KEPT or c is None or c != c for c in b["class"]]) if "class" in b else np.ones(len(b), bool)
    out = []
    geom, there = b.geometry.values, a.geometry.values
    for i in np.flatnonzero((own | place) & (shapely.area(there) < 50000)):
        for j in b.sindex.query(there[i]):
            if (own[i] or named[j]) and shapely.area(shapely.intersection(shapely.make_valid(there[i]), shapely.make_valid(geom[j]))) > 0.6 * shapely.area(geom[j]):
                out.append((geom[j].buffer(0.5), "ruin"))
    return [Landmark("ruins", None, shapely.Point(), old=tuple(out))] if out else []


def put(scene: dict, marks: list[Landmark], cx: float, cy: float, zero: float, ground=None) -> bool:
    """marks into one scene: centre in BNG, y = 0 at `zero` m above sea level. ground: metres above that, row 0 north, where the scene
    doesn't have it itself. Whether anything changed"""
    half = scene["size"] // 2
    box = shapely.box(cx - half / 100, cy - half / 100, cx + half / 100, cy + half / 100)
    before = json.dumps(scene.get("br") or [])
    scene["br"] = [p for p in scene.get("br") or [] if p["k"] not in KINDS]
    any_ = False
    for a in marks:
        got = []
        for kind, (v, f) in a.mesh().items():
            q = np.round(np.column_stack([v[:, 0] - cx, v[:, 2] - zero, cy - v[:, 1]]) * 100).astype("int64")
            # the page's z runs south, so corners keep their order as seen from outside
            p = faces_in({"k": kind, "v": q.ravel().tolist(), "f": f.ravel().tolist()}, (-half, -half, half, half))
            if p:
                got.append(p)
        near = shapely.intersects(a.clear, box)
        if near:
            _clear(scene, a, cx, cy, zero, ground)
        if a.pier is not None and shapely.intersects(a.pier, box):
            any_ |= _pier(scene, a.pier, cx, cy)
        any_ |= _old(scene, a.old, cx, cy)
        scene["br"] += got
        any_ |= bool(got or near)
    if not scene["br"]:
        del scene["br"]
    return any_ or json.dumps(scene.get("br") or []) != before


def _old(scene: dict, areas, cx: float, cy: float) -> bool:
    did = False
    for area, m in areas:
        for p in scene.get("b") or []:
            if p.get("k") == "rock" or not p.get("v"):
                continue
            x, z = ((min(q) + max(q)) / 2 for q in (p["v"][0::3], p["v"][2::3]))          # a cut piece goes by its own middle: areas reach over such a border
            if area.contains(shapely.Point(cx + x / 100, cy - z / 100)) and p["m"] not in ("ruin", m) and not (m == "pier" == p["k"]):
                p["m"], did = m, True
                if m == "pier":                 # plain stone, not a house by the sea
                    p.update(k="pier", m="stone")
                    p.pop("o", None)
                if m == "ruin":
                    p["k"] = ""
                    p.pop("o", None)
    return did


LOW_PIER = 350          # cm


def _pier(scene: dict, area, cx: float, cy: float, low: int = LOW_PIER, bare=None) -> bool:
    """Buildings up to `low` cm that stand mostly in `area` are stone; nothing grows in `bare`"""
    bare = area if bare is None else bare
    shapely.prepare(area)
    shapely.prepare(bare)
    did = False
    for p in scene.get("b") or []:
        if p.get("k") or p["eave"] - p["base"] > low:
            continue
        v = np.asarray(p["v"], float).reshape(-1, 3)
        tri = np.column_stack([cx + v[:, 0] / 100, cy - v[:, 2] / 100])[np.asarray(p["f"], int).reshape(-1, 3)]
        plan = shapely.union_all(shapely.make_valid(shapely.polygons(tri)))          # not its hull: a yard or an inlet inside it doesn't count
        if plan.area > 0 and plan.intersection(area).area > 0.6 * plan.area:
            p["k"], p["m"], did = "pier", "stone", True
    t = np.asarray(scene.get("trees") or [], float).reshape(-1, 5)
    if len(t):
        keep = ~shapely.contains_xy(bare, cx + t[:, 0] / 100, cy - t[:, 1] / 100)
        if not keep.all():
            scene["trees"] = [e for i in np.flatnonzero(keep) for e in scene["trees"][i * 5:i * 5 + 5]]
            if scene.get("tk"):
                scene["tk"] = [k for k, ok in zip(scene["tk"], keep) if ok]
            did = True
    q = np.asarray(scene.get("bush") or [], float).reshape(-1, 3)
    if len(q):
        keep = ~shapely.contains_xy(bare, cx + (q[:, 0] + 0.5) * 2 - scene["size"] / 200, cy - (q[:, 1] + 0.5) * 2 + scene["size"] / 200)
        did |= not keep.all()
        scene["bush"] = [e for i in np.flatnonzero(keep) for e in scene["bush"][i * 3:i * 3 + 3]]
    return did


def _clear(scene: dict, a: Landmark, cx: float, cy: float, zero: float, ground=None) -> None:
    inside = lambda x, z: shapely.contains_xy(a.clear, cx + np.asarray(x, float) / 100, cy - np.asarray(z, float) / 100)  # noqa: E731
    over = (a.over - zero) * 100
    b = []
    for p in scene.get("b") or []:
        v = np.asarray(p["v"], float).reshape(-1, 3)
        w = np.asarray((p.get("w") or [[]])[0], float).reshape(-1, 3)[:, [0, 1]] if p.get("w") else v[:, [0, 2]]
        gone = False
        if len(v) and v[:, 1].max() > over:
            hull = shapely.convex_hull(shapely.multipoints(np.column_stack([cx + w[:, 0] / 100, cy - w[:, 1] / 100])))
            gone = hull.intersects(a.clear) and (hull.area < 1 or hull.intersection(a.clear).area > 0.5 * hull.area)
        if not gone:
            b.append(p)
    if "b" in scene:
        scene["b"] = b
    ground = _ground(scene, ground)
    t = np.asarray(scene.get("trees") or [], float).reshape(-1, 5)
    if len(t):
        keep = ~(inside(t[:, 0], t[:, 1]) & (ground(t[:, 0], t[:, 1]) + t[:, 2] > over))
        if not keep.all():
            old = scene["trees"]
            scene["trees"] = [e for i in np.flatnonzero(keep) for e in old[i * 5:i * 5 + 5]]
            if scene.get("tk"):
                scene["tk"] = [k for k, ok in zip(scene["tk"], keep) if ok]
    r = np.asarray(scene.get("blk") or [], float).reshape(-1, 3)
    if len(r):
        keep = ~(inside(r[:, 0], r[:, 1]) & (ground(r[:, 0], r[:, 1]) + r[:, 2] > over))
        scene["blk"] = [e for i in np.flatnonzero(keep) for e in scene["blk"][i * 3:i * 3 + 3]]
    q = np.asarray(scene.get("bush") or [], float).reshape(-1, 3)
    if len(q) and a.over < -1e8:
        half, res = scene["size"] / 2, 200.0
        keep = ~inside((q[:, 0] + 0.5) * res - half, (q[:, 1] + 0.5) * res - half)
        scene["bush"] = [e for i in np.flatnonzero(keep) for e in scene["bush"][i * 3:i * 3 + 3]]
    if a.gone:
        out = []
        for p in scene["br"]:
            if p["k"] in a.gone:
                v, f = np.asarray(p["v"], float).reshape(-1, 3), np.asarray(p["f"], int).reshape(-1, 3)
                mid = v[f].mean(1)
                keep = ~inside(mid[:, 0], mid[:, 2])
                if not keep.any():
                    continue
                p = {**p, "f": f[keep].ravel().tolist()}
            out.append(p)
        scene["br"] = out


def _ground(scene: dict, known=None):
    """Height of the ground, cm: squares have it themselves, spots keep theirs in the preview picture"""
    g, half = scene.get("g"), scene["size"] / 2
    if not g:
        if known is None:
            return lambda x, z: np.zeros(np.shape(x))
        m, res = len(known), scene["size"] / len(known)
        return lambda x, z: known[np.clip(((np.asarray(z) + half) // res).astype(int), 0, m - 1), np.clip(((np.asarray(x) + half) // res).astype(int), 0, m - 1)] * 100
    n = int(round(len(g) ** 0.5))
    a, step = np.asarray(g, float).reshape(n, n), scene["size"] / (n - 1)
    return lambda x, z: a[np.clip(np.rint((np.asarray(z) + half) / step).astype(int), 0, n - 1), np.clip(np.rint((np.asarray(x) + half) / step).astype(int), 0, n - 1)]


def write(f: Path, o: dict) -> None:
    new = f.with_name(f".{f.name}.new")          # never in place: folders share their files
    new.write_text(json.dumps(o, separators=(",", ":")))
    new.replace(f)


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path, help="scenes of spots, or squares of the open world")
    ap.add_argument("--web", type=Path, help="the region's published folder: where spots are (their centres)")
    a = ap.parse_args(argv)
    from .config import load_region
    from .lighthouses import landmarks as lighthouses
    marks = REGIONS.get(a.region, list)()
    region = load_region(a.region)
    marks += lighthouses(region, marks) + ruins(region)
    if not (a.dir / "index.json").exists() and not a.web:
        ap.error("spots need --web: their centres and ground are there")
    done = 0
    if (a.dir / "index.json").exists():
        tiles = {tuple(int(v) for v in k.split("_")) for k in json.loads((a.dir / "index.json").read_text())["tiles"]}
        want = set()
        for k in marks:
            for area in ([k.pier] if k.pier is not None else []) + [q[0] for q in k.old]:
                x0, y0, x1, y1 = (int(v // 320) for v in area.bounds)
                want |= {(i, j) for i in range(x0, x1 + 1) for j in range(y0, y1 + 1)}
            if not k.mesh():
                continue
            pts = np.concatenate([v[:, :2] for v, _ in k.mesh().values()])
            x0, y0, x1, y1 = (int(v // 320) for v in shapely.union(shapely.box(*pts.min(0), *pts.max(0)), k.clear).bounds)
            want |= {(i, j) for i in range(x0, x1 + 1) for j in range(y0, y1 + 1)}
        for i, j in sorted(want & tiles):
            f = a.dir / f"{i}_{j}.json"
            s = json.loads(f.read_text())
            if put(s, marks, i * 320 + 160.0, j * 320 + 160.0, 0.0):
                write(f, s)
                done += 1
        from pyproj import Transformer
        there = Transformer.from_crs(27700, 4326, always_xy=True)
        f = a.dir / "index.json"
        index = json.loads(f.read_text())
        named = [(k.title, *np.concatenate([v[:, :2] for v, _ in k.mesh().values()]).mean(0)) for k in marks if k.title] + ALSO.get(a.region, [])
        if a.region in REGIONS:                  # elsewhere famous.py makes the list, from the map
            index["famous"] = [{"n": n, "e": round(x), "y": round(y), "at": [round(v, 6) for v in there.transform(x, y)]} for n, x, y in named]
            write(f, index)
    else:
        spots = {}
        for g in a.web.glob("spots_*.geojson"):
            for s in json.loads(g.read_text())["features"]:
                p = s["properties"].get("preview")
                if p:
                    spots[Path(p["file"]).stem] = p
        for name, p in spots.items():
            f = a.dir / f"{name}.json"
            size = p["size"] * p["res"]
            cx, cy = (int(round(c - size / 2)) + size / 2 for c in p["bng"])
            box = shapely.box(cx - size / 2, cy - size / 2, cx + size / 2, cy + size / 2)
            if not f.exists() or not any(k.clear.intersects(box) or (k.pier is not None and k.pier.intersects(box)) or any(q[0].intersects(box) for q in k.old) for k in marks):
                continue
            s = json.loads(f.read_text())
            frame = Frame.from_preview(a.web / p["file"], p, *p["bng"])
            if put(s, marks, frame.cx, frame.cy, frame.ground_min, frame.ground):
                write(f, s)
                done += 1
    print(f"{len(marks)} landmarks in {done} files")


if __name__ == "__main__":
    main()
