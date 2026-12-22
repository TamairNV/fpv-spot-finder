"""The square a spot's 3D view shows, and the coordinates its scene file uses (docs/scene3d-contract.md).

Local axes, metres: x = east, z = SOUTH (so north is -z), y = up, above the preview's ground_min. The
ground is read back from the published preview PNG, so roofs and trees stand on exactly the ground the
browser draws."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image


@dataclass
class Frame:
    cx: float            # BNG centre (EPSG:27700)
    cy: float
    size_m: float        # side of the square: 320, or 160 for a bando
    res: float           # metres per preview pixel
    ground_min: float    # metres above sea level at y = 0
    ground: np.ndarray   # (n, n) metres above ground_min; row 0 = north
    height: np.ndarray   # (n, n) metres above ground
    cls: np.ndarray      # (n, n) 0 ground 1 water 2 road 3 path 4 tree 5 building 6 deck 7 hard

    @classmethod
    def from_preview(cls, png: Path, preview: dict, cx: float, cy: float) -> "Frame":
        a = np.asarray(Image.open(png).convert("RGB")).astype("float32")
        r = a[..., 0]
        c = np.where((r >= 5) & (r <= 15), 7, np.round(r / 40)).astype("uint8")
        res = float(preview["res"])
        # write_preview rounds the square's corner to a whole metre: take the true centre from it
        size = float(preview["size"]) * res
        x0, y0 = int(round(cx - size / 2)), int(round(cy - size / 2))
        return cls(x0 + size / 2, y0 + size / 2, size, res, float(preview["ground_min"]),
                   a[..., 2] / 2, a[..., 1] / 4, c)

    @property
    def half(self) -> float:
        return self.size_m / 2

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        """BNG xmin, ymin, xmax, ymax."""
        return self.cx - self.half, self.cy - self.half, self.cx + self.half, self.cy + self.half

    def to_local(self, x, y):
        """BNG -> (x, z)."""
        return np.asarray(x) - self.cx, self.cy - np.asarray(y)

    def to_bng(self, x, z):
        return np.asarray(x) + self.cx, self.cy - np.asarray(z)

    def cell_indices(self, x, z):
        """Preview row and column at local x, z, using the browser's nearest-cell rule."""
        n = self.ground.shape[0]
        j = np.clip(np.floor((np.asarray(x) + self.half) / self.res).astype(int), 0, n - 1)
        i = np.clip(np.floor((np.asarray(z) + self.half) / self.res).astype(int), 0, n - 1)
        return i, j

    def ground_at(self, x, z):
        """Ground (metres above ground_min) at local x, z."""
        return self.ground[self.cell_indices(x, z)]


def cm(v):
    """Metres -> whole centimetres, as plain ints for JSON."""
    with np.errstate(over="ignore"):
        rounded = np.round(np.asarray(v, dtype="float64") * 100)
    if not np.isfinite(rounded).all():
        raise ValueError("non-finite centimetre coordinate or height")
    if ((rounded < -(2 ** 63)) | (rounded >= 2 ** 63)).any():
        raise ValueError("centimetre coordinate or height outside integer range")
    return rounded.astype("int64").tolist()
