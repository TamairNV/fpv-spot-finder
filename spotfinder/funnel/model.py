"""The ranking: learned from England's published spots, one model for maps only and one with rough heights."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from ..config import Region, lonlat_to_bng
from .areas import BLOCK, block_shape

DRONES = ("freestyle5", "cine5", "cine85")
LEVELS = {1: ("map:",), 2: ("map:", "rough:")}


def matrix(f: dict[str, np.ndarray], level: int) -> tuple[np.ndarray, list[str]]:
    names = sorted(k for k in f if k.startswith(LEVELS[level]))
    return np.stack([f[k].ravel() for k in names], axis=1), names


def load_spots(web_dir: Path, keys) -> np.ndarray:
    """Every published spot as x, y (BNG), and how good it is among its drone's spots (0 worst, 1 best)."""
    out = []
    for d in DRONES:
        rows = [(*s["geometry"]["coordinates"], s["properties"]["score"]) for k in keys
                if (p := Path(web_dir) / k / f"spots_{d}.geojson").exists() for s in json.loads(p.read_text())["features"]]
        if rows:
            a = np.array(rows, dtype=float)
            a[:, 0], a[:, 1] = lonlat_to_bng(a[:, 0], a[:, 1])
            a[:, 2] = a[:, 2].argsort(kind="stable").argsort() / len(a)
            out.append(a)
    return np.concatenate(out)


def target(region: Region, spots: np.ndarray) -> np.ndarray:
    """Per square: 0 without a spot, else 0.2 to 1 by the best one in it."""
    xmin, ymin, xmax, ymax = region.bbox
    h, w = block_shape(region)
    c, r = np.floor((spots[:, 0] - xmin) / BLOCK).astype(int), np.floor((ymax - spots[:, 1]) / BLOCK).astype(int)
    ok = (c >= 0) & (c < w) & (r >= 0) & (r < h)
    y = np.zeros((h, w), dtype="float32")
    np.maximum.at(y, (r[ok], c[ok]), 0.2 + 0.8 * spots[ok, 2])
    return y


def fit(X: np.ndarray, y: np.ndarray):
    from sklearn.ensemble import HistGradientBoostingRegressor

    return HistGradientBoostingRegressor(max_iter=250, learning_rate=0.08, max_leaf_nodes=31, l2_regularization=1.0,
                                         random_state=0).fit(X, y)
