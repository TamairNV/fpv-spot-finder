"""Derive 1 m obstacle/canopy GeoTIFFs (EPSG:27700) from EA NLP point-cloud LAZ tiles.

Processes one LAZ tile at a time using two-pass chunked `laspy` streaming so peak
RAM stays under ~2 GB (measured ~1.3-1.6 GiB process peak RSS on 5 km tiles with a
50 m neighbour seam buffer).

Supports both LAS 1.4 point format 6 (2021+ Phase 2 tiles, with `withheld` and
`overlap` bit flags) and LAS 1.2 point format 1 (2018-2019 Phase 1 tiles, with
`withheld` bit flag and overlap encoded as ASPRS class 12).

ASPRS classification mapping:
- Excluded (ignored everywhere): 7 (Low Point/Noise), 12 (Overlap), 18 (High Noise),
  plus any point with the `withheld` or `overlap` bit flag set.
- Ground (gridded mean, gap-filled): 2 (Ground), 8 (Model Key-point), 11 (Road Surface).
- Water (valid return, not ground or obstacle): 9 (Water).
- Vegetation: 3 (Low Veg), 4 (Medium Veg), 5 (High Veg) up to `TREE_MAX_HAG_M` (40 m).
  EA class 5 includes wind turbines, cranes, pylons, and telecom masts (observed up to
  125 m); class-5 points above `TREE_MAX_HAG_M`, and all class-5 points in any column
  whose class-5 returns are mostly above `TREE_MAX_HAG_M`, are reclassified as hard
  non-vegetation.
- Hard solid (non-vegetation, non-ground): 6 (Building), 0 (Never Classified, treated
  like 1), 1 (Unclassified: walls, bridges, pylons, wires, chimneys, vehicles), and
  other structural ASPRS classes (10, 13..17, 19), plus tall class-5 masts above 40 m.

Tile seams:
- Pass 1 reads points in a 50 m buffer around `[x0, x1) x (y0, y1]` from neighbouring
  LAZ tiles present in the same directory so coverage dilation and ground gap-filling
  see seamlessly across tile edges, then crops to the exact tile extent.
- Half-open bounds `[x0, x1) x (y0, y1]` prevent boundary points from being
  double-counted across adjacent tiles.

Outputs per tile in `<derived_dir>/<tile>/` (1 m GeoTIFFs, EPSG:27700):
- `canopy_top.tif`  float32 (m), max valid non-ground return minus ground (0 on open
                    ground, NaN outside tile coverage)
- `canopy_base.tif` float32 (m), lowest vegetation return (> 1.0 m, class 5 <= 40 m and
                    excluding mast columns) minus ground (NaN where no vegetation)
- `hard.tif`        uint8 mask (1 where hard solid points >= 1.5 m or mast column,
                    0 where covered and not hard, nodata 255 outside tile coverage)
- `veg_density.tif` float32 (0..1 fraction), vegetation returns (> 1.0 m HAG, class 5
                    <= 40 m and excluding mast columns) divided by all valid returns
                    in the column (NaN outside tile coverage)
- `open_under.tif`  float32 (m), clear vertical room from 0.5 m up to the lower of
                    `canopy_base` and `hard_base` (lowest hard return >= 0.5 m in the
                    column); 0 only when a hard return is below 2.0 m (wires/bridges
                    above canopy do not zero it); NaN where `canopy_base` is NaN
"""

from __future__ import annotations

import gc
import json
import logging
import math
import re
import resource
import time
from dataclasses import dataclass
from pathlib import Path

import laspy
import numpy as np
import rasterio
from rasterio.fill import fillnodata
from rasterio.transform import from_origin
from scipy.ndimage import distance_transform_edt

from ..config import BNG
from .lidar_laz import TILE_M, bng_to_os_tile, os_tile_bounds

log = logging.getLogger(__name__)

DEFAULT_DERIVED_DIR = Path("/mnt/fpv2tb/lidar-laz/derived")
LAYER_NAMES = ("canopy_top", "canopy_base", "hard", "veg_density", "open_under")
NODATA_U8 = 255

# ASPRS LAS 1.2 / 1.4 classification codes
CLASS_NEVER = 0
CLASS_UNCLASSIFIED = 1
CLASS_GROUND = 2
CLASS_LOW_VEG = 3
CLASS_MED_VEG = 4
CLASS_HIGH_VEG = 5
CLASS_BUILDING = 6
CLASS_LOW_NOISE = 7
CLASS_MODEL_KEY = 8
CLASS_WATER = 9
CLASS_ROAD = 11
CLASS_OVERLAP = 12
CLASS_HIGH_NOISE = 18

EXCLUDED_CLASSES = (CLASS_LOW_NOISE, CLASS_OVERLAP, CLASS_HIGH_NOISE)
GROUND_CLASSES = (CLASS_GROUND, CLASS_MODEL_KEY, CLASS_ROAD)
VEG_LOW_MED_CLASSES = (CLASS_LOW_VEG, CLASS_MED_VEG)
VEG_CLASSES = (CLASS_LOW_VEG, CLASS_MED_VEG, CLASS_HIGH_VEG)
NON_OBSTACLE_CLASSES = (
    CLASS_GROUND,
    CLASS_LOW_NOISE,
    CLASS_MODEL_KEY,
    CLASS_WATER,
    CLASS_ROAD,
    CLASS_OVERLAP,
    CLASS_HIGH_NOISE,
)

# 256-entry lookup tables for fast per-chunk classification masking
_IS_EXCLUDED = np.zeros(256, dtype=bool)
_IS_EXCLUDED[list(EXCLUDED_CLASSES)] = True

_IS_GROUND = np.zeros(256, dtype=bool)
_IS_GROUND[list(GROUND_CLASSES)] = True

_IS_VEG = np.zeros(256, dtype=bool)
_IS_VEG[list(VEG_CLASSES)] = True

_IS_VEG_34 = np.zeros(256, dtype=bool)
_IS_VEG_34[list(VEG_LOW_MED_CLASSES)] = True

_IS_NONGROUND = np.ones(256, dtype=bool)
_IS_NONGROUND[list(NON_OBSTACLE_CLASSES)] = False

# Hard solid classes: class 0 (behaves like 1), 1 (unclassified), 6 (building), plus
# structural ASPRS classes (10, 13..17, 19) — i.e., valid non-ground non-vegetation classes.
_IS_HARD = _IS_NONGROUND & (~_IS_VEG)

CANOPY_BASE_MIN_M = 1.0
TREE_MAX_HAG_M = 40.0       # class-5 points above this (turbines, masts, cranes, pylons) are hard
HARD_MIN_M = 1.5
HARD_BLOCK_MAX_M = 2.0      # open_under is zeroed only when a hard return lies below 2.0 m
OPEN_UNDER_FLOOR_M = 0.5
MAX_VALID_HAG_M = 400.0     # UK tallest mast is 385 m; guards extreme unflagged cloud/bird returns
SEAM_BUFFER_M = 50.0        # buffer read from neighbouring LAZ tiles for seamless edge fill

_OS_PREFIX_RE = re.compile(r"^([A-HJ-Z]{2}\d{4})(?:$|_)", re.IGNORECASE)


@dataclass
class DeriveResult:
    tile_id: str
    out_dir: Path
    status: str  # "ok", "skipped"
    bounds: tuple[float, float, float, float]
    shape: tuple[int, int]
    point_count: int = 0
    elapsed_s: float = 0.0
    rss_mb: float = 0.0               # per-tile peak current VmRSS (honest per-tile memory)
    peak_rss_mb: float = 0.0          # cumulative process ru_maxrss high-water mark
    las_format: str = ""
    neighbours_used: int = 0
    class_counts: dict[int, int] | None = None
    summary: dict[str, float] | None = None


def _current_rss_mb() -> float:
    """Return current process resident memory (VmRSS) in MiB from /proc/self/status."""
    try:
        with open("/proc/self/status") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1]) / 1024.0
    except OSError:
        pass
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0


def infer_bounds(laz_path: Path, header: laspy.LasHeader, res: float = 1.0) -> tuple[float, float, float, float]:
    """Infer BNG `(xmin, ymin, xmax, ymax)` grid bounds for `laz_path`.

    When the filename starts with a 6-char OS tile ID (e.g. `NZ2560`), always take the
    exact 5 km OS grid bounds so stray points cannot grow the grid and coastal slivers
    stay aligned. Otherwise fall back to header extents aligned to float `res` such that
    half-open `[x0, x1) x (y0, y1]` contains every point in the header.
    """
    m = _OS_PREFIX_RE.match(laz_path.stem)
    if m:
        try:
            bx0, by0, bx1, by1 = os_tile_bounds(m.group(1), TILE_M)
            return (float(bx0), float(by0), float(bx1), float(by1))
        except ValueError:
            pass

    minx, miny = float(header.mins[0]), float(header.mins[1])
    maxx, maxy = float(header.maxs[0]), float(header.maxs[1])
    x0 = math.floor(minx / res) * res
    x1 = (math.floor(maxx / res) + 1) * res
    y1 = math.ceil(maxy / res) * res
    y0 = (math.ceil(miny / res) - 1) * res
    if x1 <= x0:
        x1 = x0 + res
    if y1 <= y0:
        y0 = y1 - res
    return (x0, y0, x1, y1)


def _find_neighbours(
    laz_path: Path,
    tile_bounds: tuple[float, float, float, float],
    buf_bounds: tuple[float, float, float, float],
) -> list[Path]:
    """Find neighbouring `.laz` files in `laz_path.parent` intersecting `buf_bounds`."""
    raw_dir = laz_path.parent
    if not raw_dir.exists():
        return []

    m = _OS_PREFIX_RE.match(laz_path.stem)
    if m:
        x0, y0, x1, y1 = tile_bounds
        if abs((x1 - x0) - TILE_M) < 1e-6 and abs((y1 - y0) - TILE_M) < 1e-6:
            out: list[Path] = []
            for dx in (-TILE_M, 0, TILE_M):
                for dy in (-TILE_M, 0, TILE_M):
                    if dx == 0 and dy == 0:
                        continue
                    try:
                        nb_id = bng_to_os_tile(x0 + dx, y0 + dy, TILE_M)
                    except ValueError:
                        continue
                    cand = raw_dir / f"{nb_id}.laz"
                    if cand.exists() and cand.resolve() != laz_path.resolve():
                        out.append(cand)
            return out

    bx0, by0, bx1, by1 = buf_bounds
    out = []
    self_resolved = laz_path.resolve()
    for cand in sorted(raw_dir.glob("*.laz")):
        if cand.resolve() == self_resolved:
            continue
        try:
            with laspy.open(cand) as r:
                h = r.header
                if h.maxs[0] >= bx0 and h.mins[0] < bx1 and h.maxs[1] > by0 and h.mins[1] <= by1:
                    out.append(cand)
        except Exception:
            continue
    return out


def _valid_chunk_mask(
    chunk: laspy.ScaleAwarePointRecord,
    has_withheld: bool,
    has_overlap: bool,
) -> tuple[np.ndarray, np.ndarray]:
    """Return `(classification_u8, valid_mask)` excluding noise/overlap classes and withheld/overlap flags."""
    cl = np.asarray(chunk.classification, dtype=np.uint8)
    ok = ~_IS_EXCLUDED[cl]
    if has_withheld:
        ok &= ~np.asarray(chunk.withheld, dtype=bool)
    if has_overlap:
        ok &= ~np.asarray(chunk.overlap, dtype=bool)
    return cl, ok


def _coords_to_rc(
    x: np.ndarray,
    y: np.ndarray,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    width: int,
    height: int,
    res: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Map BNG coordinates inside half-open `[x0, x1) x (y0, y1]` to `(row, col)` and mask."""
    in_box = (x >= x0) & (x < x1) & (y > y0) & (y <= y1)
    if not in_box.any():
        empty = np.empty(0, dtype=np.int32)
        return empty, empty, in_box
    xv = x[in_box]
    yv = y[in_box]
    col = np.floor((xv - x0) / res).astype(np.int32)
    row = np.floor((y1 - yv) / res).astype(np.int32)
    np.clip(col, 0, width - 1, out=col)
    np.clip(row, 0, height - 1, out=row)
    return row, col, in_box


def _fill_ground(ground: np.ndarray, valid: np.ndarray, max_search_dist: int = 150) -> np.ndarray:
    """Fill gaps in the ground grid while skipping work on `~valid` (sea/uncovered) pixels.

    Partitions the tight bounding box of `valid` into 512x512 blocks with a halo of
    `max_search_dist` pixels so open-sea blocks and already-complete blocks do zero work.
    Falls back to EDT only on `valid` pixels still missing ground after `fillnodata`.
    """
    finite = np.isfinite(ground)
    if not finite.any() or not valid.any():
        out = ground.copy()
        out[~valid] = np.nan
        return out

    need_fill = valid & (~finite)
    if not need_fill.any():
        out = ground.copy()
        out[~valid] = np.nan
        return out

    filled = ground.copy()
    filled[~valid] = np.nan
    h, w = ground.shape

    # Crop all work to the tight bounding box of `valid` pixels.
    valid_rows = np.flatnonzero(valid.any(axis=1))
    valid_cols = np.flatnonzero(valid.any(axis=0))
    vr0, vr1 = int(valid_rows[0]), int(valid_rows[-1]) + 1
    vc0, vc1 = int(valid_cols[0]), int(valid_cols[-1]) + 1

    if max_search_dist > 0 and min(vr1 - vr0, vc1 - vc0) >= 3:
        block = 512
        halo = min(int(max_search_dist), max(h, w))
        for br0 in range(vr0, vr1, block):
            br1 = min(br0 + block, vr1)
            for bc0 in range(vc0, vc1, block):
                bc1 = min(bc0 + block, vc1)
                blk_need = need_fill[br0:br1, bc0:bc1]
                if not blk_need.any():
                    continue
                hr0 = max(0, br0 - halo)
                hr1 = min(h, br1 + halo)
                hc0 = max(0, bc0 - halo)
                hc1 = min(w, bc1 + halo)
                sub_fin = finite[hr0:hr1, hc0:hc1]
                if not sub_fin.any():
                    continue
                sub = ground[hr0:hr1, hc0:hc1].copy()
                fillnodata(
                    sub,
                    mask=sub_fin,
                    max_search_distance=float(max_search_dist),
                    smoothing_iterations=1,
                )
                patch = sub[br0 - hr0 : br1 - hr0, bc0 - hc0 : bc1 - hc0]
                dst = filled[br0:br1, bc0:bc1]
                dst[blk_need] = patch[blk_need]

    still_sub = valid[vr0:vr1, vc0:vc1] & np.isnan(filled[vr0:vr1, vc0:vc1])
    if still_sub.any():
        sub_f = filled[vr0:vr1, vc0:vc1]
        sub_nan = np.isnan(sub_f)
        if (~sub_nan).any():
            idx = distance_transform_edt(sub_nan, return_distances=False, return_indices=True)
            sub_f[still_sub] = sub_f[idx[0][still_sub], idx[1][still_sub]]

    filled[~valid] = np.nan
    return filled


def _write_geotiff(
    path: Path,
    arr: np.ndarray,
    x0: float,
    y1: float,
    res: float,
    nodata,
) -> None:
    """Write a compressed single-band EPSG:27700 GeoTIFF atomically via `.part.tif`."""
    h, w = arr.shape
    profile: dict = {
        "driver": "GTiff",
        "width": w,
        "height": h,
        "count": 1,
        "dtype": str(arr.dtype),
        "crs": BNG,
        "transform": from_origin(x0, y1, res, res),
        "compress": "deflate",
        "nodata": nodata,
        "BIGTIFF": "IF_SAFER",
    }
    if w >= 512 and h >= 512:
        profile.update(tiled=True, blockxsize=512, blockysize=512)
    if np.issubdtype(arr.dtype, np.floating):
        profile["predictor"] = 3
    else:
        profile["predictor"] = 2

    tmp = path.with_suffix(".part.tif")
    with rasterio.open(tmp, "w", **profile) as dst:
        dst.write(arr, 1)
    tmp.replace(path)


def is_derived(out_dir: Path, source_laz: Path | None = None) -> bool:
    """True if all five GeoTIFFs exist, are non-empty, and are at least as new as `source_laz`."""
    src_mtime = source_laz.stat().st_mtime if (source_laz is not None and source_laz.exists()) else None
    for name in LAYER_NAMES:
        p = out_dir / f"{name}.tif"
        if not p.exists():
            return False
        st = p.stat()
        if st.st_size == 0:
            return False
        if src_mtime is not None and st.st_mtime < src_mtime:
            return False
    return True


def _read_neighbour_strip(
    nb_path: Path,
    bx0: float,
    by0: float,
    bx1: float,
    by1: float,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    buf_w: int,
    buf_h: int,
    width: int,
    height: int,
    res: float,
    chunk_size: int,
    ground_sum: np.ndarray,
    ground_cnt: np.ndarray,
    any_pt: np.ndarray,
    total_cnt: np.ndarray,
    extra_inner: list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]],
) -> None:
    """Stream points from one neighbouring LAZ tile into the buffered Pass-1 grids.

    Uses raw integer X/Y pre-filtering so >98% of chunks outside the 50 m seam strip
    skip float64 coordinate scaling. Any overlapping points that happen to land inside
    the inner tile `[x0, x1) x (y0, y1]` are also retained for Pass 2.
    """
    with laspy.open(nb_path) as reader:
        hdr = reader.header
        dims = hdr.point_format.dimension_names
        has_withheld = "withheld" in dims
        has_overlap = "overlap" in dims
        sx, sy, _ = hdr.scales
        ox, oy, _ = hdr.offsets
        ix_lo = int(math.floor((bx0 - ox) / sx)) - 2
        ix_hi = int(math.ceil((bx1 - ox) / sx)) + 2
        iy_lo = int(math.floor((by0 - oy) / sy)) - 2
        iy_hi = int(math.ceil((by1 - oy) / sy)) + 2

        for chunk in reader.chunk_iterator(chunk_size):
            rx = np.asarray(chunk.X)
            ry = np.asarray(chunk.Y)
            near = (rx >= ix_lo) & (rx <= ix_hi) & (ry >= iy_lo) & (ry <= iy_hi)
            if not near.any():
                continue
            sub = chunk[near]
            cl, ok = _valid_chunk_mask(sub, has_withheld, has_overlap)
            if not ok.any():
                continue
            x = np.asarray(sub.x, dtype=np.float64)[ok]
            y = np.asarray(sub.y, dtype=np.float64)[ok]
            row, col, in_box = _coords_to_rc(x, y, bx0, by0, bx1, by1, buf_w, buf_h, res)
            if row.size == 0:
                continue
            cl_in = cl[ok][in_box]
            any_pt[row, col] = True

            gm = _IS_GROUND[cl_in]
            if gm.any():
                z_in = np.asarray(sub.z, dtype=np.float64)[ok][in_box]
                np.add.at(ground_sum, (row[gm], col[gm]), z_in[gm])
                np.add.at(ground_cnt, (row[gm], col[gm]), 1)

            # Check if any neighbour point actually spills inside the inner half-open tile
            xin = x[in_box]
            yin = y[in_box]
            in_tile = (xin >= x0) & (xin < x1) & (yin > y0) & (yin <= y1)
            if in_tile.any():
                ri, ci, _ = _coords_to_rc(xin[in_tile], yin[in_tile], x0, y0, x1, y1, width, height, res)
                np.add.at(total_cnt, (ri, ci), 1)
                cl_t = cl_in[in_tile]
                ng = _IS_NONGROUND[cl_t]
                if ng.any():
                    z_t = np.asarray(sub.z, dtype=np.float32)[ok][in_box][in_tile]
                    extra_inner.append((ri[ng], ci[ng], z_t[ng], cl_t[ng]))


def derive_tile(
    laz_path: Path,
    derived_dir: Path = DEFAULT_DERIVED_DIR,
    tile_id: str | None = None,
    bounds: tuple[float, float, float, float] | None = None,
    res: float = 1.0,
    chunk_size: int = 2_000_000,
    max_coverage_gap_m: float = 20.0,
    fill_max_dist: int = 150,
    buffer_m: float = SEAM_BUFFER_M,
    overwrite: bool = False,
) -> DeriveResult:
    """Process one LAZ tile into 5 GeoTIFF layers under `<derived_dir>/<tile_id>/`."""
    laz_path = Path(laz_path)
    tid = tile_id or laz_path.stem
    out_dir = Path(derived_dir) / tid
    out_dir.mkdir(parents=True, exist_ok=True)

    with laspy.open(laz_path) as probe:
        hdr = probe.header
        total_pts = int(hdr.point_count)
        las_fmt = f"LAS {hdr.version} fmt {hdr.point_format.id}"
        tile_bounds = bounds if bounds is not None else infer_bounds(laz_path, hdr, res=res)
        dims = hdr.point_format.dimension_names
        has_withheld = "withheld" in dims
        has_overlap = "overlap" in dims

    x0, y0, x1, y1 = (float(v) for v in tile_bounds)
    width = int(round((x1 - x0) / res))
    height = int(round((y1 - y0) / res))
    if width <= 0 or height <= 0:
        raise ValueError(f"Non-positive raster dimensions ({height}x{width}) for {laz_path}")

    if not overwrite and is_derived(out_dir, source_laz=laz_path):
        stats_p = out_dir / "stats.json"
        if stats_p.exists():
            try:
                st = json.loads(stats_p.read_text())
                return DeriveResult(
                    tile_id=tid,
                    out_dir=out_dir,
                    status="skipped",
                    bounds=(x0, y0, x1, y1),
                    shape=(height, width),
                    point_count=int(st.get("point_count", total_pts)),
                    elapsed_s=float(st.get("elapsed_s", 0.0)),
                    rss_mb=float(st.get("rss_mb", 0.0)),
                    peak_rss_mb=float(st.get("peak_rss_mb", 0.0)),
                    las_format=str(st.get("las_format", las_fmt)),
                    neighbours_used=int(st.get("neighbours_used", 0)),
                    class_counts={int(k): int(v) for k, v in st.get("class_counts", {}).items()},
                    summary=st.get("summary"),
                )
            except Exception:
                pass
        return DeriveResult(
            tile_id=tid,
            out_dir=out_dir,
            status="skipped",
            bounds=(x0, y0, x1, y1),
            shape=(height, width),
            point_count=total_pts,
            las_format=las_fmt,
        )

    t0 = time.time()
    pad_px = int(round(buffer_m / res)) if buffer_m > 0 else 0
    pad_m = pad_px * res
    bx0, by0, bx1, by1 = x0 - pad_m, y0 - pad_m, x1 + pad_m, y1 + pad_m
    neighbours = _find_neighbours(laz_path, (x0, y0, x1, y1), (bx0, by0, bx1, by1)) if pad_px > 0 else []
    if not neighbours:
        # No adjacent LAZ tiles on disk -> no need to allocate a padded grid
        pad_px = 0
        bx0, by0, bx1, by1 = x0, y0, x1, y1
    buf_w = width + 2 * pad_px
    buf_h = height + 2 * pad_px

    # --- Pass 1: buffered ground DTM, coverage mask, inner total return count & class histogram ---
    ground_sum = np.zeros((buf_h, buf_w), dtype=np.float64)
    ground_cnt = np.zeros((buf_h, buf_w), dtype=np.uint32)
    any_pt = np.zeros((buf_h, buf_w), dtype=bool)
    total_cnt = np.zeros((height, width), dtype=np.uint32)
    class_hist = np.zeros(256, dtype=np.int64)
    extra_inner: list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]] = []

    with laspy.open(laz_path) as reader:
        for chunk in reader.chunk_iterator(chunk_size):
            cl_all = np.asarray(chunk.classification, dtype=np.uint8)
            class_hist += np.bincount(cl_all, minlength=256)
            cl, ok = _valid_chunk_mask(chunk, has_withheld, has_overlap)
            if not ok.any():
                continue
            x = np.asarray(chunk.x, dtype=np.float64)[ok]
            y = np.asarray(chunk.y, dtype=np.float64)[ok]
            row, col, in_box = _coords_to_rc(x, y, bx0, by0, bx1, by1, buf_w, buf_h, res)
            if row.size == 0:
                continue
            cl_in = cl[ok][in_box]
            any_pt[row, col] = True

            gm = _IS_GROUND[cl_in]
            if gm.any():
                z_in = np.asarray(chunk.z, dtype=np.float64)[ok][in_box]
                np.add.at(ground_sum, (row[gm], col[gm]), z_in[gm])
                np.add.at(ground_cnt, (row[gm], col[gm]), 1)

            # Count all valid returns strictly inside the inner tile `[x0, x1) x (y0, y1]`
            if pad_px == 0:
                np.add.at(total_cnt, (row, col), 1)
            else:
                ri = row - pad_px
                ci = col - pad_px
                in_tile = (ri >= 0) & (ri < height) & (ci >= 0) & (ci < width)
                if in_tile.any():
                    np.add.at(total_cnt, (ri[in_tile], ci[in_tile]), 1)

    for nb_path in neighbours:
        _read_neighbour_strip(
            nb_path,
            bx0, by0, bx1, by1,
            x0, y0, x1, y1,
            buf_w, buf_h, width, height, res, chunk_size,
            ground_sum, ground_cnt, any_pt, total_cnt, extra_inner,
        )

    ground_buf = np.full((buf_h, buf_w), np.nan, dtype=np.float32)
    has_g = ground_cnt > 0
    ground_buf[has_g] = (ground_sum[has_g] / ground_cnt[has_g]).astype(np.float32)
    del ground_sum, ground_cnt, has_g

    if not any_pt.any():
        valid_buf = np.zeros((buf_h, buf_w), dtype=bool)
    elif any_pt.all():
        valid_buf = any_pt
    else:
        dist_any = distance_transform_edt(~any_pt)
        valid_buf = dist_any <= (max_coverage_gap_m / res)
        del dist_any
    del any_pt

    ground_buf = _fill_ground(ground_buf, valid_buf, max_search_dist=fill_max_dist)
    valid_buf &= np.isfinite(ground_buf)
    rss_p1 = _current_rss_mb()

    # Crop seamlessly filled ground and coverage mask back to the exact inner tile
    if pad_px > 0:
        ground = np.ascontiguousarray(ground_buf[pad_px : pad_px + height, pad_px : pad_px + width])
        valid = np.ascontiguousarray(valid_buf[pad_px : pad_px + height, pad_px : pad_px + width])
    else:
        ground = ground_buf
        valid = valid_buf
    del ground_buf, valid_buf

    # --- Pass 2: accumulate the 5 above-ground layers on the exact inner tile ---
    canopy_top = np.where(valid, 0.0, np.nan).astype(np.float32)
    veg34_min_gt1 = np.full((height, width), np.inf, dtype=np.float32)
    c5_le_min_gt1 = np.full((height, width), np.inf, dtype=np.float32)
    c5_le_min_obs = np.full((height, width), np.inf, dtype=np.float32)
    hard_base = np.full((height, width), np.inf, dtype=np.float32)
    veg34_gt1_cnt = np.zeros((height, width), dtype=np.uint16)
    c5_le_gt1_cnt = np.zeros((height, width), dtype=np.uint16)
    c5_above_cnt = np.zeros((height, width), dtype=np.uint16)
    c5_le_cnt = np.zeros((height, width), dtype=np.uint16)
    hard = np.zeros((height, width), dtype=np.uint8)

    def _accumulate_nonground(row: np.ndarray, col: np.ndarray, z_in: np.ndarray, cl_in: np.ndarray) -> None:
        g_pt = ground[row, col]
        good = np.isfinite(g_pt)
        if not good.any():
            return
        if not good.all():
            row = row[good]
            col = col[good]
            z_in = z_in[good]
            cl_in = cl_in[good]
            g_pt = g_pt[good]

        hag = z_in - g_pt
        plausible = hag <= MAX_VALID_HAG_M
        if not plausible.all():
            row = row[plausible]
            col = col[plausible]
            cl_in = cl_in[plausible]
            hag = hag[plausible]
        if row.size == 0:
            return

        # 1. canopy_top: max valid non-ground return minus ground
        np.maximum.at(canopy_top, (row, col), hag)

        # 2. Class 3 & 4 vegetation (> 1.0 m)
        m_v34 = _IS_VEG_34[cl_in] & (hag > CANOPY_BASE_MIN_M)
        if m_v34.any():
            np.add.at(veg34_gt1_cnt, (row[m_v34], col[m_v34]), 1)
            np.minimum.at(veg34_min_gt1, (row[m_v34], col[m_v34]), hag[m_v34])

        # 3. Class 5 (High Veg): split at TREE_MAX_HAG_M (40 m)
        m_c5 = cl_in == CLASS_HIGH_VEG
        if m_c5.any():
            r5, c5, h5 = row[m_c5], col[m_c5], hag[m_c5]
            above = h5 > TREE_MAX_HAG_M
            if above.any():
                # Class-5 points above 40 m are hard non-vegetation (masts/turbines/cranes/pylons)
                ra, ca, ha = r5[above], c5[above], h5[above]
                np.add.at(c5_above_cnt, (ra, ca), 1)
                hard[ra, ca] = 1
                np.minimum.at(hard_base, (ra, ca), ha)
            le = ~above
            if le.any():
                rl, cl_, hl = r5[le], c5[le], h5[le]
                np.add.at(c5_le_cnt, (rl, cl_), 1)
                m_obs = hl >= OPEN_UNDER_FLOOR_M
                if m_obs.any():
                    np.minimum.at(c5_le_min_obs, (rl[m_obs], cl_[m_obs]), hl[m_obs])
                m_gt1 = hl > CANOPY_BASE_MIN_M
                if m_gt1.any():
                    np.add.at(c5_le_gt1_cnt, (rl[m_gt1], cl_[m_gt1]), 1)
                    np.minimum.at(c5_le_min_gt1, (rl[m_gt1], cl_[m_gt1]), hl[m_gt1])

        # 4. Explicit hard classes (0, 1, 6, 10, 13..17, 19)
        m_hcls = _IS_HARD[cl_in]
        if m_hcls.any():
            rh, ch_, hh = row[m_hcls], col[m_hcls], hag[m_hcls]
            m_h15 = hh >= HARD_MIN_M
            if m_h15.any():
                hard[rh[m_h15], ch_[m_h15]] = 1
            m_h05 = hh >= OPEN_UNDER_FLOOR_M
            if m_h05.any():
                np.minimum.at(hard_base, (rh[m_h05], ch_[m_h05]), hh[m_h05])

    with laspy.open(laz_path) as reader:
        for chunk in reader.chunk_iterator(chunk_size):
            cl, ok = _valid_chunk_mask(chunk, has_withheld, has_overlap)
            ok &= _IS_NONGROUND[cl]
            if not ok.any():
                continue
            x = np.asarray(chunk.x, dtype=np.float64)[ok]
            y = np.asarray(chunk.y, dtype=np.float64)[ok]
            row, col, in_box = _coords_to_rc(x, y, x0, y0, x1, y1, width, height, res)
            if row.size == 0:
                continue
            cl_in = cl[ok][in_box]
            z_in = np.asarray(chunk.z, dtype=np.float32)[ok][in_box]
            _accumulate_nonground(row, col, z_in, cl_in)

    for ri, ci, zi, cli in extra_inner:
        _accumulate_nonground(ri, ci, zi, cli)
    del extra_inner

    rss_p2 = _current_rss_mb()
    del ground

    # Reclassify columns whose class-5 returns are mostly above TREE_MAX_HAG_M as hard masts
    mast_col = (c5_above_cnt > 0) & (c5_above_cnt > c5_le_cnt)
    if mast_col.any():
        hard[mast_col] = 1
        hard_base = np.where(mast_col, np.minimum(hard_base, c5_le_min_obs), hard_base)

    # Finalize canopy_base (exclude class-5 returns in mast columns)
    c5_tree_min = np.where(mast_col, np.inf, c5_le_min_gt1)
    canopy_base = np.minimum(veg34_min_gt1, c5_tree_min)
    has_cb = valid & np.isfinite(canopy_base)
    canopy_base = np.where(has_cb, canopy_base, np.nan).astype(np.float32)
    del veg34_min_gt1, c5_le_min_gt1, c5_le_min_obs, c5_tree_min

    # Finalize open_under:
    # Clear room from 0.5 m up to min(canopy_base, hard_base); 0 only when hard_base < 2.0 m.
    # Wires/bridges above the canopy (hard_base >= 2.0 m) do not zero it.
    with np.errstate(invalid="ignore"):
        ceiling = np.minimum(canopy_base, hard_base)
        open_under = np.where(
            has_cb,
            np.where(hard_base < HARD_BLOCK_MAX_M, 0.0, np.maximum(0.0, ceiling - OPEN_UNDER_FLOOR_M)),
            np.nan,
        ).astype(np.float32)
    del hard_base, ceiling

    # Finalize veg_density: fraction in [0, 1] of valid returns that are vegetation > 1 m
    veg_gt1_cnt = veg34_gt1_cnt.astype(np.uint32) + np.where(mast_col, np.uint32(0), c5_le_gt1_cnt.astype(np.uint32))
    del veg34_gt1_cnt, c5_le_gt1_cnt, c5_above_cnt, c5_le_cnt, mast_col
    with np.errstate(divide="ignore", invalid="ignore"):
        veg_density = np.where(
            valid,
            np.where(total_cnt > 0, np.minimum(1.0, veg_gt1_cnt / np.maximum(total_cnt, 1)), 0.0),
            np.nan,
        ).astype(np.float32)
    del veg_gt1_cnt, total_cnt

    # Finalize hard: 0 = covered not hard, 1 = hard, 255 = uncovered/sea nodata
    hard = np.where(valid, hard, NODATA_U8).astype(np.uint8)

    # Write outputs
    _write_geotiff(out_dir / "canopy_top.tif", canopy_top, x0, y1, res, nodata=np.nan)
    _write_geotiff(out_dir / "canopy_base.tif", canopy_base, x0, y1, res, nodata=np.nan)
    _write_geotiff(out_dir / "hard.tif", hard, x0, y1, res, nodata=NODATA_U8)
    _write_geotiff(out_dir / "veg_density.tif", veg_density, x0, y1, res, nodata=np.nan)
    _write_geotiff(out_dir / "open_under.tif", open_under, x0, y1, res, nodata=np.nan)

    valid_px = int(valid.sum())
    cb_px = int(has_cb.sum())
    summary = {
        "valid_frac": round(valid_px / float(width * height), 4),
        "hard_frac": round(float((hard[valid] == 1).mean()) if valid_px else 0.0, 4),
        "canopy_frac": round(cb_px / float(valid_px) if valid_px else 0.0, 4),
        "canopy_top_p95_m": round(float(np.nanpercentile(canopy_top, 95)) if valid_px else 0.0, 2),
        "canopy_base_median_m": round(float(np.nanmedian(canopy_base)) if cb_px else 0.0, 2),
        "open_under_median_m": round(float(np.nanmedian(open_under)) if cb_px else 0.0, 2),
        "open_under_ge2m_frac_of_canopy": round(
            float(np.mean(open_under[has_cb] >= 2.0)) if cb_px else 0.0, 4
        ),
        "veg_density_mean_canopy": round(float(veg_density[has_cb].mean()) if cb_px else 0.0, 3),
    }

    del canopy_top, canopy_base, hard, veg_density, open_under, valid, has_cb
    gc.collect()

    elapsed_s = time.time() - t0
    tile_rss_mb = max(rss_p1, rss_p2)
    peak_rss_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0
    cls_counts = {int(k): int(class_hist[k]) for k in np.nonzero(class_hist)[0]}

    stats_payload = {
        "tile_id": tid,
        "source": str(laz_path),
        "las_format": las_fmt,
        "neighbours_used": len(neighbours),
        "bounds": [x0, y0, x1, y1],
        "shape": [height, width],
        "res_m": res,
        "point_count": total_pts,
        "elapsed_s": round(elapsed_s, 2),
        "rss_mb": round(tile_rss_mb, 1),
        "peak_rss_mb": round(peak_rss_mb, 1),
        "class_counts": cls_counts,
        "summary": summary,
    }
    tmp_stats = out_dir / "stats.json.part"
    tmp_stats.write_text(json.dumps(stats_payload, indent=2) + "\n")
    tmp_stats.replace(out_dir / "stats.json")

    log.info(
        "Derived %s (%s, %dx%d, %.1fM pts, %d nb) in %.1fs (VmRSS %.0f MiB, proc peak %.0f MiB): "
        "hard=%.1f%%, canopy=%.1f%%, open_under>=2m=%.1f%%",
        tid, las_fmt, height, width, total_pts / 1e6, len(neighbours), elapsed_s,
        tile_rss_mb, peak_rss_mb,
        100 * summary["hard_frac"], 100 * summary["canopy_frac"],
        100 * summary["open_under_ge2m_frac_of_canopy"],
    )
    return DeriveResult(
        tile_id=tid,
        out_dir=out_dir,
        status="ok",
        bounds=(x0, y0, x1, y1),
        shape=(height, width),
        point_count=total_pts,
        elapsed_s=elapsed_s,
        rss_mb=tile_rss_mb,
        peak_rss_mb=peak_rss_mb,
        las_format=las_fmt,
        neighbours_used=len(neighbours),
        class_counts=cls_counts,
        summary=summary,
    )


def derive_directory(
    raw_dir: Path,
    derived_dir: Path = DEFAULT_DERIVED_DIR,
    tiles: list[str] | None = None,
    chunk_size: int = 2_000_000,
    overwrite: bool = False,
) -> list[DeriveResult]:
    """Derive all `.laz` tiles in `raw_dir` (or only those listed in `tiles`), one at a time."""
    raw_dir = Path(raw_dir)
    if tiles:
        laz_files = [raw_dir / f"{t.strip()}.laz" for t in tiles if t.strip()]
    else:
        laz_files = sorted(raw_dir.glob("*.laz"))
    results: list[DeriveResult] = []
    for idx, p in enumerate(laz_files, 1):
        if not p.exists():
            log.warning("[%d/%d] Missing LAZ file: %s", idx, len(laz_files), p)
            continue
        log.info("[%d/%d] Deriving %s", idx, len(laz_files), p.name)
        results.append(derive_tile(p, derived_dir=derived_dir, chunk_size=chunk_size, overwrite=overwrite))
    return results
