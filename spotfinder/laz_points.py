"""Stream EA NLP .laz point clouds into spot squares (each 5 km tile read once), with 1 m nDSM fallback."""

from __future__ import annotations

import json
import logging
import math
import os
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

import laspy
import numpy as np
import rasterio
from rasterio.windows import from_bounds

from .config import Region
from .heights import lidar_paths
from .scene_frame import Frame
from .sources.lidar_laz import DEFAULT_RAW_DIR, TILE_M, bng_to_os_tile, os_tile_bounds

log = logging.getLogger(__name__)

# ASPRS classes to drop (Low Noise 7, Overlap 12, High Noise 18)
_DROPPED = np.zeros(256, dtype=bool)
_DROPPED[[7, 12, 18]] = True
_SCENE_FIELDS = (laspy.DecompressionSelection.base() | laspy.DecompressionSelection.Z
                 | laspy.DecompressionSelection.CLASSIFICATION | laspy.DecompressionSelection.FLAGS)


@dataclass
class PointCloud:
    """BNG points extracted for a spot square."""

    x: np.ndarray       # float64 BNG easting (m)
    y: np.ndarray       # float64 BNG northing (m)
    z: np.ndarray       # float32 elevation (m above sea level)
    cls: np.ndarray     # uint8 ASPRS class (2 ground, 3-5 veg, 6 building, 1 unclassified, ...)
    src: str = "laz"    # "laz" | "ndsm" | "none"
    year: int | None = None

    def __len__(self) -> int:
        return int(self.x.shape[0])

    @classmethod
    def empty(cls, src: str = "none", year: int | None = None) -> "PointCloud":
        return cls(
            x=np.empty(0, dtype=np.float64),
            y=np.empty(0, dtype=np.float64),
            z=np.empty(0, dtype=np.float32),
            cls=np.empty(0, dtype=np.uint8),
            src=src,
            year=year,
        )


class PointCloudIndex:
    """Select local bounding boxes while preserving point order for roof fitting."""

    def __init__(self, points: PointCloud):
        self.points = points
        self.order = np.argsort(points.x)
        self.x = points.x[self.order]

    def slice(self, bounds, *, pad: float) -> PointCloud:
        x0, y0, x1, y1 = bounds
        lo = self.x.searchsorted(x0 - pad, side="left")
        hi = self.x.searchsorted(x1 + pad, side="right")
        ids = self.order[lo:hi]
        points = self.points
        y = points.y[ids]
        ids = np.sort(ids[(y >= y0 - pad) & (y <= y1 + pad)])
        return PointCloud(points.x[ids], points.y[ids], points.z[ids], points.cls[ids], points.src, points.year)


def laz_dir(override: Path | str | None = None) -> Path:
    """Resolve the raw LAZ directory (override -> SPOTFINDER_LAZ_DIR -> DEFAULT_RAW_DIR)."""
    if override is not None:
        return Path(override)
    env = os.environ.get("SPOTFINDER_LAZ_DIR")
    return Path(env) if env else DEFAULT_RAW_DIR


def tile_year(laz_path: Path) -> int | None:
    """Read survey year from the sibling `<tile>.json` metadata file, if present."""
    meta = laz_path.with_suffix(".json")
    if not meta.exists():
        return None
    try:
        yr = json.loads(meta.read_text()).get("year")
        return int(yr) if yr is not None and str(yr).strip().isdigit() else None
    except Exception:
        return None


def tiles_for_bounds(bounds: tuple[float, float, float, float]) -> list[str]:
    """Return sorted unique 5 km OS tile IDs intersecting BNG `(xmin, ymin, xmax, ymax)`."""
    x0, y0, x1, y1 = bounds
    tx0 = int(math.floor(x0 / TILE_M)) * TILE_M
    ty0 = int(math.floor(y0 / TILE_M)) * TILE_M
    # Half-open upper bound: a square ending right on a 5 km line doesn't need the next tile
    tx1 = int(math.floor((x1 - 1e-6) / TILE_M)) * TILE_M
    ty1 = int(math.floor((y1 - 1e-6) / TILE_M)) * TILE_M
    out = []
    for ty in range(ty0, ty1 + TILE_M, TILE_M):
        for tx in range(tx0, tx1 + TILE_M, TILE_M):
            out.append(bng_to_os_tile(tx, ty, TILE_M))
    return sorted(set(out))


def extract_tile_squares(
    laz_path: Path,
    squares: dict[str, tuple[float, float, float, float]],
    *,
    tile_bounds: tuple[float, float, float, float] | None = None,
    chunk_size: int = 2_000_000,
) -> tuple[dict[str, PointCloud], int | None]:
    """Stream `laz_path` once in chunks and collect points inside each BNG `(xmin, ymin, xmax, ymax)` square.

    Drops ASPRS classes 7, 12, 18 and withheld/overlap bit flags. If `tile_bounds` is given,
    enforces half-open `[tx0, tx1) x (ty0, ty1]` so adjacent tiles never double-count seam points.
    """
    yr = tile_year(laz_path)
    if not squares:
        return {}, yr

    # Compute union bbox of all wanted squares (clamped to tile_bounds if provided)
    ux0 = min(b[0] for b in squares.values())
    uy0 = min(b[1] for b in squares.values())
    ux1 = max(b[2] for b in squares.values())
    uy1 = max(b[3] for b in squares.values())
    if tile_bounds is not None:
        ux0 = max(ux0, tile_bounds[0])
        uy0 = max(uy0, tile_bounds[1])
        ux1 = min(ux1, tile_bounds[2])
        uy1 = min(uy1, tile_bounds[3])

    if ux1 <= ux0 or uy1 <= uy0:
        return {sid: PointCloud.empty(src="laz", year=yr) for sid in squares}, yr

    # Coarse 20 m occupancy mask over union bbox when extracting multiple squares
    use_mask = len(squares) > 1
    cell_m = 20.0
    if use_mask:
        nx = max(1, int(math.ceil((ux1 - ux0) / cell_m)))
        ny = max(1, int(math.ceil((uy1 - uy0) / cell_m)))
        occ = np.zeros((ny, nx), dtype=bool)
        for bx0, by0, bx1, by1 in squares.values():
            c0 = max(0, int(math.floor((bx0 - ux0) / cell_m)))
            c1 = min(nx, int(math.ceil((bx1 - ux0) / cell_m)))
            r0 = max(0, int(math.floor((by0 - uy0) / cell_m)))
            r1 = min(ny, int(math.ceil((by1 - uy0) / cell_m)))
            if c1 > c0 and r1 > r0:
                occ[r0:r1, c0:c1] = True

    acc: dict[str, list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]]] = {
        sid: [] for sid in squares
    }
    sq_items = list(squares.items())

    # LAS 1.4 formats 6+ have separate compressed streams. Older formats
    # still decode all fields, so keep their normal backend fallback.
    with laspy.open(laz_path, decompression_selection=_SCENE_FIELDS) as reader:
        hdr = reader.header
        dims = set(hdr.point_format.dimension_names)
        has_withheld = "withheld" in dims
        has_overlap = "overlap" in dims
        sx, sy, sz = float(hdr.scales[0]), float(hdr.scales[1]), float(hdr.scales[2])
        ox, oy, oz = float(hdr.offsets[0]), float(hdr.offsets[1]), float(hdr.offsets[2])

        ix0 = int(math.floor((ux0 - ox) / sx))
        ix1 = int(math.ceil((ux1 - ox) / sx))
        iy0 = int(math.floor((uy0 - oy) / sy))
        iy1 = int(math.ceil((uy1 - oy) / sy))

        for chunk in reader.chunk_iterator(chunk_size):
            X = chunk.X
            Y = chunk.Y
            m = (X >= ix0) & (X <= ix1)
            if not m.any():
                continue
            m &= (Y >= iy0) & (Y <= iy1)
            if not m.any():
                continue

            idx = np.flatnonzero(m)
            x = X[idx] * sx + ox
            y = Y[idx] * sy + oy

            if tile_bounds is not None:
                tb_m = (
                    (x >= tile_bounds[0]) & (x < tile_bounds[2])
                    & (y > tile_bounds[1]) & (y <= tile_bounds[3])
                )
                if not tb_m.any():
                    continue
                idx = idx[tb_m]
                x = x[tb_m]
                y = y[tb_m]

            if use_mask:
                cc = np.clip(np.floor((x - ux0) / cell_m).astype(np.int32), 0, nx - 1)
                rr = np.clip(np.floor((y - uy0) / cell_m).astype(np.int32), 0, ny - 1)
                mm = occ[rr, cc]
                if not mm.any():
                    continue
                idx = idx[mm]
                x = x[mm]
                y = y[mm]

            cl = np.asarray(chunk.classification[idx], dtype=np.uint8)
            ok = ~_DROPPED[cl]
            if has_withheld:
                ok &= ~np.asarray(chunk.withheld[idx], dtype=bool)
            if has_overlap:
                ok &= ~np.asarray(chunk.overlap[idx], dtype=bool)
            if not ok.any():
                continue

            idx = idx[ok]
            x = x[ok]
            y = y[ok]
            cl = cl[ok]
            z = (chunk.Z[idx] * sz + oz).astype(np.float32)

            cx0, cx1 = float(x.min()), float(x.max())
            cy0, cy1 = float(y.min()), float(y.max())

            if len(sq_items) == 1:
                sid, (bx0, by0, bx1, by1) = sq_items[0]
                sm = (x >= bx0) & (x <= bx1) & (y >= by0) & (y <= by1)
                if sm.any():
                    acc[sid].append((x[sm], y[sm], z[sm], cl[sm]))
            else:
                for sid, (bx0, by0, bx1, by1) in sq_items:
                    if cx1 < bx0 or cx0 > bx1 or cy1 < by0 or cy0 > by1:
                        continue
                    sm = (x >= bx0) & (x <= bx1) & (y >= by0) & (y <= by1)
                    if sm.any():
                        acc[sid].append((x[sm], y[sm], z[sm], cl[sm]))

    out: dict[str, PointCloud] = {}
    for sid, parts in acc.items():
        if parts:
            out[sid] = PointCloud(
                x=np.concatenate([p[0] for p in parts]),
                y=np.concatenate([p[1] for p in parts]),
                z=np.concatenate([p[2] for p in parts]),
                cls=np.concatenate([p[3] for p in parts]),
                src="laz",
                year=yr,
            )
        else:
            out[sid] = PointCloud.empty(src="laz", year=yr)
    return out, yr


def ndsm_points(region: Region | None, frame: Frame, pad_m: float = 5.0) -> PointCloud:
    """Fallback pseudo-points at 1 m from `lidar_ndsm_1m.tif` (z = nDSM + ground), same schema as LAZ."""
    if region is None:
        return PointCloud.empty(src="none", year=None)
    lp = lidar_paths(region)
    if not lp or "ndsm" not in lp:
        return PointCloud.empty(src="none", year=None)

    x0, y0, x1, y1 = frame.bounds
    bx0, by0, bx1, by1 = x0 - pad_m, y0 - pad_m, x1 + pad_m, y1 + pad_m
    with rasterio.open(lp["ndsm"]) as nd:
        win = from_bounds(bx0, by0, bx1, by1, nd.transform).round_offsets().round_lengths()
        h_raw = nd.read(1, window=win, boundless=True, fill_value=255)
        tr = nd.window_transform(win)
        p_raw = None
        if "porosity" in lp:
            with rasterio.open(lp["porosity"]) as por:
                p_raw = por.read(1, window=win, boundless=True, fill_value=255)

    valid = h_raw != 255
    if not valid.any():
        return PointCloud.empty(src="none", year=None)

    rows, cols = np.nonzero(valid)
    hm = h_raw[rows, cols].astype(np.float32) / 4.0
    # Pixel centres in BNG
    xs = tr.c + (cols.astype(np.float64) + 0.5) * tr.a
    ys = tr.f + (rows.astype(np.float64) + 0.5) * tr.e

    lx, lz = frame.to_local(xs, ys)
    g_masl = frame.ground_at(lx, lz).astype(np.float32) + np.float32(frame.ground_min)
    out = (xs < x0) | (xs > x1) | (ys < y0) | (ys > y1)
    dtm = lp["ndsm"].parent / "lidar_dtm_2m.tif"
    if out.any() and dtm.exists():               # the frame's ground stops at its edge
        with rasterio.open(dtm) as d:
            win = from_bounds(bx0, by0, bx1, by1, d.transform).round_offsets().round_lengths()
            g = d.read(1, window=win, boundless=True, fill_value=np.nan if d.nodata is None else d.nodata).astype(np.float32)
            t, nodata = d.window_transform(win), d.nodata
        r = np.clip(((ys - t.f) / t.e).astype(int), 0, g.shape[0] - 1)
        c = np.clip(((xs - t.c) / t.a).astype(int), 0, g.shape[1] - 1)
        q = g[r, c]
        ok = out & np.isfinite(q) & (q > -100) & (q < 2000) & ((q != nodata) if nodata is not None else True)
        g_masl[ok] = q[ok]
    zs = (hm + g_masl).astype(np.float32)

    is_tree = np.zeros(len(hm), dtype=bool)
    if p_raw is not None:
        pv = p_raw[rows, cols]
        is_tree = (pv != 255) & ((pv.astype(np.float32) / 4.0) > 0.5 * hm) & (hm > 3.0)

    cls = np.where(is_tree, 5, np.where(hm >= 1.5, 6, 2)).astype(np.uint8)
    return PointCloud(x=xs, y=ys, z=zs, cls=cls, src="ndsm", year=None)


def _merge_clouds(clouds: list[PointCloud], src: str, years: list[int]) -> PointCloud:
    non_empty = [c for c in clouds if len(c) > 0]
    year = max(years) if years else None
    if not non_empty:
        return PointCloud.empty(src=src, year=year)
    if len(non_empty) == 1:
        c = non_empty[0]
        return PointCloud(x=c.x, y=c.y, z=c.z, cls=c.cls, src=src, year=year)
    return PointCloud(
        x=np.concatenate([c.x for c in non_empty]),
        y=np.concatenate([c.y for c in non_empty]),
        z=np.concatenate([c.z for c in non_empty]),
        cls=np.concatenate([c.cls for c in non_empty]),
        src=src,
        year=year,
    )


def iter_spot_points(
    region: Region | None,
    spots: dict[str, Frame],
    *,
    laz_root: Path | str | None = None,
    pad_m: float = 5.0,
    chunk_size: int = 2_000_000,
    also: dict[str, tuple[float, float, float, float]] | None = None,
) -> Iterator[tuple[str, PointCloud]]:
    """Yield `(spot_id, PointCloud)` for every spot, streaming each 5 km LAZ tile at most once.
    `also`: BNG boxes to cover besides a spot's own padded square (buildings that reach far out of it).

    Spots with no LAZ tiles on disk fall back to `ndsm_points`. Tiles are visited in row-major
    order so boundary spots spanning adjacent tiles finish promptly and keep peak RAM low.
    """
    root = laz_dir(laz_root)
    tile_to_spots: dict[str, dict[str, tuple[float, float, float, float]]] = defaultdict(dict)
    remaining: dict[str, int] = {}
    missing_tiles: dict[str, list[tuple[float, float, float, float]]] = defaultdict(list)
    no_laz_spots: list[str] = []

    def reach(sid: str) -> float:
        b, a = spots[sid].bounds, (also or {}).get(sid)
        return pad_m if a is None else max(pad_m, b[0] - a[0], b[1] - a[1], a[2] - b[2], a[3] - b[3])

    for sid, frame in spots.items():
        x0, y0, x1, y1 = frame.bounds
        padded = (x0 - pad_m, y0 - pad_m, x1 + pad_m, y1 + pad_m)
        if also and sid in also:
            padded = (*np.minimum(padded[:2], also[sid][:2]).tolist(), *np.maximum(padded[2:], also[sid][2:]).tolist())
        tids = tiles_for_bounds(padded)
        avail = [t for t in tids if (root / f"{t}.laz").exists()]
        if not avail:
            no_laz_spots.append(sid)
            continue
        remaining[sid] = len(avail)
        for t in avail:
            tile_to_spots[t][sid] = padded
        for t in tids:
            if t not in avail:
                missing_tiles[sid].append(os_tile_bounds(t, TILE_M))

    # Spots with no LAZ coverage yield immediately via nDSM fallback
    for sid in no_laz_spots:
        yield sid, ndsm_points(region, spots[sid], pad_m=reach(sid))

    if not tile_to_spots:
        return

    # Sort tiles by (y0, x0) so multi-tile spots release memory quickly
    def _tile_sort_key(tid: str) -> tuple[int, int]:
        bx0, by0, _, _ = os_tile_bounds(tid, TILE_M)
        return (by0, bx0)

    ordered_tiles = sorted(tile_to_spots.keys(), key=_tile_sort_key)
    accum: dict[str, list[PointCloud]] = defaultdict(list)
    years: dict[str, list[int]] = defaultdict(list)

    for tid in ordered_tiles:
        sq_map = tile_to_spots[tid]
        laz_path = root / f"{tid}.laz"
        tbounds = os_tile_bounds(tid, TILE_M)
        log.info("Streaming LAZ tile %s for %d spot(s)", tid, len(sq_map))
        extracted, yr = extract_tile_squares(
            laz_path, sq_map, tile_bounds=tbounds, chunk_size=chunk_size
        )
        for sid, pc in extracted.items():
            accum[sid].append(pc)
            if yr is not None:
                years[sid].append(yr)
            remaining[sid] -= 1
            if remaining[sid] == 0:
                parts = accum.pop(sid)
                spot_years = years.pop(sid, [])
                # If a spot straddled a missing LAZ tile, fill only the missing tile slice from nDSM
                if sid in missing_tiles and region is not None:
                    fb = ndsm_points(region, spots[sid], pad_m=reach(sid))
                    if len(fb) > 0:
                        in_miss = np.zeros(len(fb), dtype=bool)
                        for mx0, my0, mx1, my1 in missing_tiles[sid]:
                            in_miss |= (fb.x >= mx0) & (fb.x < mx1) & (fb.y > my0) & (fb.y <= my1)
                        if in_miss.any():
                            parts.append(
                                PointCloud(
                                    x=fb.x[in_miss], y=fb.y[in_miss],
                                    z=fb.z[in_miss], cls=fb.cls[in_miss],
                                    src="ndsm", year=None,
                                )
                            )
                merged = _merge_clouds(parts, src="laz", years=spot_years)
                if len(merged) == 0:
                    merged = ndsm_points(region, spots[sid], pad_m=reach(sid))
                yield sid, merged
