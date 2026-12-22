"""What the laser saw and no map knows: trees the vegetation model misses, buildings nobody has drawn,
and the odd solid lump. Without this they stood in the 3D view as clumps of grey pillars.

Everything comes from the classified point cloud, so only where there is one."""

from __future__ import annotations

import numpy as np
import shapely
from rasterio.features import shapes
from rasterio.transform import from_origin
from scipy import ndimage
from scipy.spatial import cKDTree

from . import pointmesh
from .scene_frame import Frame, cm

TREE_M = 2.5
ROOF_M = 2.2
MIN_ROOF_M2 = 14.0
ECHO_M = 4.0       # this close to a mapped building it's that building, out of register
LUMP_M = 2.5
BRIDGE = 17
SCATTER_M = 0.18   # hits this far off any local surface: leaves (roofs, walls and wires are flat or straight)


def scatter(P: np.ndarray, at: np.ndarray, k: int = 12) -> np.ndarray:
    """How far the k hits nearest each place lie off their own best plane, metres."""
    q = P[cKDTree(P).query(at, k=min(k, len(P)))[1]]
    q = q - q.mean(1, keepdims=True)
    return np.sqrt(np.maximum(np.linalg.eigvalsh(np.einsum("nki,nkj->nij", q, q) / q.shape[1])[:, 0], 0))


class LaserFill:
    def __init__(self, points: dict, frame: Frame, footprints, bridges=()):
        """points: x, y, z, cls (BNG); footprints: the mapped outlines near the square; bridges: those drawn as such
        (bridges.py): nothing the laser hit on, over or under one is a building, a tree or a lump."""
        self.frame, self.points = frame, points
        x0, y0, x1, y1 = frame.bounds
        self.x0, self.y1, self.n = x0, y1, int(round(frame.size_m))
        x, y, z, c = (np.asarray(points[k]) for k in ("x", "y", "z", "cls"))
        m = (x >= x0) & (x < x1) & (y > y0) & (y <= y1)
        x, y, z, c = x[m], y[m], z[m].astype("float64"), c[m]
        g = c == 2
        self.ok = g.sum() >= 20 and len(x) > 200
        self.shapes = [f for f in footprints if f is not None and not f.is_empty]
        if not self.ok:
            return
        near = cKDTree(np.c_[x[g], y[g]]).query(np.c_[x, y], k=3)[1]
        self.x, self.y, self.c = x, y, c
        self.hag = z - z[g][near].mean(axis=1)
        self.i = np.clip((y1 - y).astype(int), 0, self.n - 1)
        self.j = np.clip((x - x0).astype(int), 0, self.n - 1)
        self._leaves_left_unclassified()
        for b in bridges:
            on = np.flatnonzero(shapely.contains_xy(b.deck.buffer(2.0), self.x, self.y) & (self.hag > 1.5))
            if len(on):
                level = b.level(self.x[on], self.y[on])
                self.c[on[z[on] > level - 3]] = BRIDGE
                self.c[on[(self.c[on] == 6) & np.isfinite(level)]] = BRIDGE
            edge = np.flatnonzero((self.c == 6) & shapely.contains_xy(b.deck.buffer(5.0), self.x, self.y))      # its ragged sides
            if len(edge):
                self.c[edge[np.abs(z[edge] - b.level(self.x[edge], self.y[edge])) < 3]] = BRIDGE

    def _leaves_left_unclassified(self):
        """The survey leaves whole patches of some woods unclassified. Where such hits are scattered like
        leaves, among vegetation and no taller than it, they are vegetation."""
        up = np.flatnonzero(self.hag >= 1.5)
        classes = self.c[up]
        one_mask = classes == 1
        known_mask = (classes >= 3) & (classes <= 6)
        one, known = up[one_mask], up[known_mask]
        if len(one) < 5 or len(known) < 30:
            return
        P = np.c_[self.x[up] - self.x0, self.y[up] - self.y1, self.hag[up]]
        queries = P[one_mask]
        d, k = cKDTree(P[known_mask, :2]).query(queries[:, :2], k=20, distance_upper_bound=15)
        there = np.isfinite(d)
        k = known[np.where(there, k, 0)]
        n = there.sum(1)
        leafy = ((self.c[k] <= 5) & there).sum(1) / np.maximum(n, 1)
        top = np.where(there, self.hag[k], 0).max(1)
        possible = (n >= 8) & (leafy > 0.7) & (self.hag[one] < top + 3)
        if possible.any():
            self.c[one[possible][scatter(P, queries[possible]) > SCATTER_M]] = 5

    def _count(self, m):
        return np.bincount(self.i[m] * self.n + self.j[m], minlength=self.n ** 2).reshape(self.n, self.n)

    def _near(self, geoms, dist):
        """1 m mask of cells within dist of any of the shapes."""
        from rasterio.features import rasterize
        if not geoms:
            return np.zeros((self.n, self.n), bool)
        gs = [(g, 1) for g in shapely.buffer(geoms, dist, quad_segs=16)]
        return rasterize(gs, (self.n, self.n), transform=from_origin(self.x0, self.y1, 1, 1), dtype="uint8").astype(bool)

    def canopy(self) -> np.ndarray:
        """1 m canopy height (row 0 north) from returns the survey calls vegetation; 0 = none."""
        out = np.zeros((self.n, self.n), "float32")
        if not self.ok:
            return out
        m = np.isin(self.c, (3, 4, 5)) & (self.hag >= TREE_M) & (self.hag < 45)
        np.maximum.at(out, (self.i[m], self.j[m]), self.hag[m].astype("float32"))
        solid = np.isin(self.c, (1, 6)) & (self.hag >= TREE_M)
        k = np.ones((3, 3))
        veg, hard = ndimage.convolve(self._count(m), k, mode="constant"), ndimage.convolve(self._count(solid), k, mode="constant")
        # close the gaps between returns, then keep what is mostly leaves and more than a stray hit
        full = np.where(out > 0, out, ndimage.maximum_filter(out, 3) * (ndimage.binary_closing(out > 0, k)))
        full = np.where((veg >= 4) & (veg > 1.5 * hard), full, 0)
        lab, n = ndimage.label(full > 0, structure=k)
        size = np.bincount(lab.ravel(), minlength=n + 1)
        size[0] = 0
        return np.where(size[lab] >= 5, full, 0).astype("float32")

    def buildings(self) -> list[dict]:
        """Building parts for roofs with no mapped outline."""
        self.found = []
        if not self.ok:
            return []
        roof = self._count((self.c == 6) & (self.hag >= ROOF_M))
        seen = ndimage.binary_closing(np.pad(roof > 0, 3), np.ones((3, 3)), iterations=2)[3:-3, 3:-3]
        seen = ndimage.binary_opening(seen, np.ones((3, 3)))
        if not seen.any():
            return []
        seen &= ~self._near(self.shapes, 1.5)
        lab, _ = ndimage.label(seen)
        out = []
        for g, v in shapes(lab.astype("int32"), mask=lab > 0, transform=from_origin(self.x0, self.y1, 1, 1)):
            g = shapely.geometry.shape(g)
            if g.area < MIN_ROOF_M2:
                continue
            slim = 4 * g.area / max(g.length, 1) # about its width
            if slim < 2.5:                        # a sliver along a mapped wall
                continue
            box = shapely.minimum_rotated_rectangle(g)
            # most sheds and houses are rectangles: straighten when the cells nearly fill one
            outline = box.buffer(-0.3) if g.area > 0.74 * box.area else g.buffer(0.4).simplify(1.1)
            parts = pointmesh.mesh_building(self.points, outline, self.frame, "", "concrete", shift=(0.0, 0.0))
            if parts:
                out += parts
                self.found.append(outline)
        return out

    def lumps(self) -> list[int]:
        """Solid things that are neither tree nor building, as 2 m columns: flat [x, z, height] in cm."""
        if not self.ok:
            return []
        tall = self.hag >= 1.5
        b = self.n // 2
        def two(m):
            return np.bincount(np.minimum(self.i[m] // 2, b - 1) * b + np.minimum(self.j[m] // 2, b - 1), minlength=b * b).reshape(b, b)
        m = tall & np.isin(self.c, (1, 6))
        leaf, hard = two(tall & np.isin(self.c, (3, 4, 5))), two(m)
        top, low = np.zeros((b, b)), np.full((b, b), 99.0)
        at = (np.minimum(self.i[m] // 2, b - 1), np.minimum(self.j[m] // 2, b - 1))
        np.maximum.at(top, at, self.hag[m])
        np.minimum.at(low, at, self.hag[m])
        # a wire is a few hits all at one height; a wall, tank or mast has many, or hits all the way up
        keep = (top >= LUMP_M) & (top < 60) & (hard > leaf) & ((hard >= 6) | ((hard >= 3) & (top - low > 0.4 * top)))
        if not keep.any():
            return []
        keep &= ~self._near(self.shapes + getattr(self, "found", []), ECHO_M)[1::2, 1::2]
        i, j = np.nonzero(keep)
        h = self.frame.half
        return cm(np.c_[j * 2 + 1 - h, i * 2 + 1 - h, top[i, j]].ravel())
