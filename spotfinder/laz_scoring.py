"""Optional 50 m scoring features from the EA point-cloud derivatives."""

from __future__ import annotations

from contextlib import ExitStack
from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import from_origin
from rasterio.windows import Window, from_bounds
from scipy import ndimage

from .config import BNG, Region
from .scoring import CELL, soft_cap
from .sources.lidar_laz import TILE_M, bng_to_os_tile

LAYERS = ("canopy_base", "open_under", "veg_density", "hard")
TERMS = ("open", "density", "hard")
ZERO_WEIGHTS = (0.0, 0.0, 0.0)


def _sum_cells(pixels: np.ndarray) -> np.ndarray:
    h, w = pixels.shape
    return pixels.reshape(h // CELL, CELL, w // CELL, CELL).sum(axis=(1, 3), dtype=np.float32)


def _fraction(numerator: np.ndarray, denominator: np.ndarray) -> np.ndarray:
    return np.divide(numerator, denominator, out=np.zeros_like(numerator), where=denominator > 0)


def aggregate(canopy_base, open_under, density, hard, buildings, ways) -> dict[str, np.ndarray]:
    """Aggregate aligned 1 m pixels. NaN canopy base can mean observed open ground."""
    covered = (hard == 0) | (hard == 1)
    canopy = covered & np.isfinite(canopy_base)
    observed_density = covered & np.isfinite(density)
    coverage = _sum_cells(covered)
    canopy_count = _sum_cells(canopy)
    density_count = _sum_cells(observed_density)
    return {
        "coverage": coverage / CELL**2,
        "canopy": canopy_count / CELL**2,
        "open": _fraction(_sum_cells(canopy & (open_under >= 2) & (open_under <= 8)), canopy_count),
        "density_coverage": density_count / CELL**2,
        "density": _fraction(_sum_cells(np.where(observed_density, density, 0)), density_count),
        "hard": _fraction(_sum_cells((hard == 1) & (buildings == 0) & (ways == 0)), coverage),
    }


def load(region: Region, directory: Path) -> dict[str, np.ndarray]:
    """Read only intersecting tiles, in strips of at most 250 m, with zero coverage for gaps."""
    if not directory.is_dir():
        raise ValueError(f"LAZ derivatives directory does not exist: {directory}")
    xmin, ymin, xmax, ymax = region.bbox
    if any(v % CELL for v in region.bbox):
        raise ValueError("LAZ aggregation needs region bounds aligned to the scoring grid")
    shape = region.height // CELL, region.width // CELL
    out = {key: np.zeros(shape, dtype=np.float32)
           for key in ("coverage", "canopy", "open", "density_coverage", "density", "hard")}
    map_layers = ("bld_dm_1m", "ways_1m")
    with ExitStack() as maps:
        map_rasters = None
        for y in range(ymin // TILE_M * TILE_M, ymax, TILE_M):
            for x in range(xmin // TILE_M * TILE_M, xmax, TILE_M):
                tile = directory / bng_to_os_tile(x, y)
                paths = [tile / f"{key}.tif" for key in LAYERS]
                if not all(path.is_file() for path in paths):
                    continue
                if map_rasters is None:
                    map_rasters = [maps.enter_context(rasterio.open(region.cache_dir / f"{key}.tif"))
                                   for key in map_layers]
                    for src in map_rasters:
                        _check_grid(src, xmin, ymax, region.width, region.height)
                with ExitStack() as stack:
                    layers = [stack.enter_context(rasterio.open(path)) for path in paths]
                    for src in layers:
                        _check_grid(src, x, y + TILE_M, TILE_M, TILE_M)
                    left, right = max(x, xmin), min(x + TILE_M, xmax)
                    bottom, top = max(y, ymin), min(y + TILE_M, ymax)
                    cols = slice((left - xmin) // CELL, (right - xmin) // CELL)
                    for north in range(top, bottom, -250):
                        south = max(north - 250, bottom)
                        tile_win = Window(left - x, y + TILE_M - north, right - left, north - south)
                        rows = slice((ymax - north) // CELL, (ymax - south) // CELL)
                        values = [src.read(1, window=tile_win, masked=True)
                                  .filled(255 if key == "hard" else np.nan)
                                  for key, src in zip(LAYERS, layers)]
                        values.extend(src.read(1, window=from_bounds(left, south, right, north, src.transform))
                                      for src in map_rasters)
                        for key, grid in aggregate(*values).items():
                            out[key][rows, cols] = grid
    return out


def _check_grid(src, left, top, width, height):
    if (src.crs is None or src.crs.to_epsg() != int(BNG.split(":")[1])
            or src.transform != from_origin(left, top, 1, 1) or src.shape != (height, width)):
        raise ValueError(f"Expected an aligned 1 m {BNG} grid: {src.name}")


def components(cells: dict[str, np.ndarray], radius: int) -> np.ndarray:
    """Signed terms with no adjustment at unobserved cells. Window means use full area."""
    area = (cells["open"] * cells["canopy"], cells["density"] * cells["density_coverage"],
            cells["hard"] * cells["coverage"])
    # Full strength at 20% open-under area, 30% vegetation return fraction or 4% off-map hard area.
    full = (0.20, 0.30, 0.04)
    scale = (1, -1, -1)
    covered = cells["coverage"] > 0
    terms = [np.clip(ndimage.uniform_filter(a, size=2 * radius + 1, mode="constant") / limit, 0, 1)
             * sign * covered for a, limit, sign in zip(area, full, scale)]
    return np.stack(terms)


def adjustment(terms: np.ndarray, weights: tuple[float, ...]) -> np.ndarray:
    return sum(np.float32(w) * term for w, term in zip(weights, terms))


def scaled_rule(rule: np.ndarray, top: float, delta: np.ndarray | float = 0.0) -> np.ndarray:
    """Adjust the rule slice on its existing reference scale, before the soft cap."""
    return soft_cap(rule / max(top, 1e-6) + delta)
