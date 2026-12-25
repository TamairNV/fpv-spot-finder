"""3D scene hazards for FPV spot squares: power lines, barriers, individual trees, and poles.

Builds the "power", "bar", "trees", and "poles" sections of the scene JSON contract
(docs/scene3d-contract.md). All emitted coordinates and heights are whole centimetres
in local axes (x east, z south, y up from frame.ground_min).
"""

from __future__ import annotations

import ast
import logging
import math
import os
import re
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio
import shapely
from rasterio.windows import Window
from scipy import ndimage
from scipy.spatial import cKDTree

from .config import Region
from .scene_frame import Frame, cm
from .sources.lidar_laz import bng_to_os_tile

log = logging.getLogger(__name__)

# ---------------------------------------------------------------- constants

DEFAULT_LAZ_DERIVED = Path("/mnt/fpv2tb/lidar-laz/derived")

BARRIER_CLASSES_OV = {
    "wall": "wall",
    "retaining_wall": "wall",
    "city_wall": "wall",
    "fence": "fence",
    "hedge": "hedge",
}
BARRIER_CLAMP = {
    "wall": (0.6, 4.0),
    "fence": (0.8, 3.0),
    "hedge": (0.8, 5.0),
}
BARRIER_DEFAULT = {
    "wall": 1.5,
    "fence": 1.2,
    "hedge": 1.6,
}

POLE_CLASSES_OV = {
    "street_lamp": "lamp",
    "communication_tower": "mast",
    "mobile_phone_tower": "mast",
    "lighting": "floodlight",
}
POLE_DEFAULTS = {
    "lamp": (6.0, 3.0, 15.0, 2.0),         # default, min, max, search_r
    "mast": (20.0, 8.0, 250.0, 4.0),
    "floodlight": (15.0, 6.0, 45.0, 4.0),
    "chimney": (15.0, 5.0, 150.0, 5.0),
}

TOWER_H_RANGE = (12.0, 60.0)
TOWER_TALL_MAX_M = 250.0
POLE_H_RANGE = (6.0, 14.0)

SUPPORT_SNAP_M = 3.0
WIRE_STEP_M = 8.0
MAX_TREES = 1500
SPIKE_MERGE_CM = 1500  # thin "trees" this close together are one mast
TREE_MIN_H = 2.0
TREE_MIN_R = 0.8
TREE_MAX_R = 9.0

_NUM_RE = re.compile(r"[-+]?\d+(?:\.\d+)?")


def _disk_footprint(r: int) -> np.ndarray:
    y, x = np.ogrid[-r:r + 1, -r:r + 1]
    return (x * x + y * y) <= r * r


_MAX_FOOTPRINTS = {r: _disk_footprint(r) for r in (2, 3, 4, 5)}

# Precomputed disk masks at 0.25 m radius steps for fast stamping and coverage tests.
_PRECOMP_DISKS: dict[int, tuple[int, np.ndarray]] = {}


def _get_disk(rad: float) -> tuple[int, np.ndarray]:
    key = max(3, int(round(rad * 4.0)))
    hit = _PRECOMP_DISKS.get(key)
    if hit is None:
        r = key / 4.0
        ri = int(math.ceil(r))
        yy, xx = np.mgrid[-ri:ri + 1, -ri:ri + 1]
        mask = (yy * yy + xx * xx) <= r * r
        hit = (ri, mask)
        _PRECOMP_DISKS[key] = hit
    return hit


def _disk_window(H: int, W: int, ri_c: int, ci_c: int, rad: float):
    """Return `(y0, y1, x0, x1, disk_bool)` cropped to `[0, H) x [0, W)`."""
    r_pad, full = _get_disk(rad)
    y0_raw, y1_raw = ri_c - r_pad, ri_c + r_pad + 1
    x0_raw, x1_raw = ci_c - r_pad, ci_c + r_pad + 1
    y0, y1 = max(0, y0_raw), min(H, y1_raw)
    x0, x1 = max(0, x0_raw), min(W, x1_raw)
    if y1 <= y0 or x1 <= x0:
        return 0, 0, 0, 0, None
    sub = full[y0 - y0_raw:y1 - y0_raw, x0 - x0_raw:x1 - x0_raw]
    return y0, y1, x0, x1, sub


# ---------------------------------------------------------------- tag parsing


def _parse_tags(raw) -> dict:
    if isinstance(raw, dict):
        return raw
    if not raw or not isinstance(raw, str):
        return {}
    try:
        val = ast.literal_eval(raw)
        return dict(val) if val else {}
    except Exception:
        return {}


def _parse_height_m(tags: dict) -> float | None:
    raw = tags.get("height")
    if raw is None:
        return None
    s = str(raw).strip().lower()
    if not s:
        return None
    m = _NUM_RE.search(s)
    if not m:
        return None
    val = float(m.group(0))
    if not math.isfinite(val) or val <= 0:
        return None
    if "ft" in s or "'" in s:
        val *= 0.3048
    elif "cm" in s:
        val *= 0.01
    return val


def _parse_voltage_v(tags: dict) -> int | None:
    raw = tags.get("voltage")
    if raw is None:
        return None
    s = str(raw).strip().lower()
    if not s or s == "*":
        return None
    nums = [float(x) for x in _NUM_RE.findall(s)]
    if not nums:
        return None
    v = max(nums)
    if "kv" in s and v < 1000:
        v *= 1000.0
    return int(round(v))


def _parse_count_tag(tags: dict, key: str) -> int | None:
    raw = tags.get(key)
    if raw is None:
        return None
    nums = [int(float(x)) for x in _NUM_RE.findall(str(raw))]
    if not nums:
        return None
    return sum(nums)


def _hazard_cm(values, kind: str) -> list[int] | None:
    try:
        return cm(values)
    except ValueError as exc:
        log.warning("Skipping %s hazard: %s", kind, exc)
        return None


# ---------------------------------------------------------------- region cache


@dataclass
class _SupportLayer:
    coords: np.ndarray        # (N, 2) float64 BNG
    kinds: list[str]          # "tower" | "pole"
    tags: list[dict]
    kdtree: cKDTree | None


@dataclass
class _LineLayer:
    geoms: np.ndarray         # object array of LineString
    kinds: list[str]          # "line" | "minor_line"
    tags: list[dict]
    tree: shapely.STRtree | None


@dataclass
class _BarrierLayer:
    geoms: np.ndarray         # object array of LineString
    kinds: list[str]          # "wall" | "fence" | "hedge"
    tags: list[dict]
    tree: shapely.STRtree | None


@dataclass
class _PoleLayer:
    coords: np.ndarray        # (N, 2) float64 BNG
    kinds: list[str]          # "lamp" | "mast" | "floodlight" | "chimney"
    tags: list[dict]
    tree: shapely.STRtree | None


@dataclass
class _RegionCache:
    region: Region
    rasters: dict[str, rasterio.DatasetReader] = field(default_factory=dict)
    supports: _SupportLayer | None = None
    power_lines: _LineLayer | None = None
    ov_barriers: _BarrierLayer | None = None
    osm_barriers: _BarrierLayer | None = None
    buildings_geoms: np.ndarray | None = None
    buildings_tree: shapely.STRtree | None = None
    poles: _PoleLayer | None = None
    cb_handles: OrderedDict[tuple[str, str], rasterio.DatasetReader | None] = field(default_factory=OrderedDict)

    def close(self) -> None:
        for ds in self.rasters.values():
            try:
                ds.close()
            except Exception:
                pass
        self.rasters.clear()
        for ds in self.cb_handles.values():
            if ds is not None:
                try:
                    ds.close()
                except Exception:
                    pass
        self.cb_handles.clear()

    def canopy_base_ds(self, derived_dir: Path, tile_id: str) -> rasterio.DatasetReader | None:
        key = (str(derived_dir), tile_id)
        if key in self.cb_handles:
            self.cb_handles.move_to_end(key)
            return self.cb_handles[key]
        path = derived_dir / tile_id / "canopy_base.tif"
        ds = rasterio.open(path) if path.exists() else None
        self.cb_handles[key] = ds
        if len(self.cb_handles) > 16:
            _, old = self.cb_handles.popitem(last=False)
            if old is not None:
                try:
                    old.close()
                except Exception:
                    pass
        return ds


_CACHE: dict[tuple[str, tuple[int, int, int, int]], _RegionCache] = {}


def clear_cache() -> None:
    """Close cached datasets and clear region caches (mainly for tests)."""
    for rc in _CACHE.values():
        rc.close()
    _CACHE.clear()


def _extract_linestrings(geom: shapely.Geometry) -> list[shapely.LineString]:
    if geom is None or geom.is_empty:
        return []
    gt = geom.geom_type
    if gt == "LineString":
        return [geom]
    if gt == "LinearRing":
        return [shapely.LineString(geom.coords)]
    if gt in ("Polygon", "MultiPolygon"):
        return _extract_linestrings(geom.boundary)
    if gt in ("MultiLineString", "GeometryCollection"):
        out: list[shapely.LineString] = []
        for part in shapely.get_parts(geom):
            out.extend(_extract_linestrings(part))
        return out
    return []


def _osm_tagged_features(df, key: str):
    if df is None or "tags" not in df:
        return
    rows = df[df["tags"].astype(str).str.contains(repr(key), regex=False)]
    for raw, geom in zip(rows["tags"], rows.geometry):
        if geom is not None and not geom.is_empty:
            tags = _parse_tags(raw)
            if key in tags:
                yield geom, tags


def _feature_xy(geom) -> tuple[float, float] | None:
    pt = geom if geom.geom_type == "Point" else geom.centroid
    if pt.is_empty or not (math.isfinite(pt.x) and math.isfinite(pt.y)):
        log.warning("Skipping hazard point with non-finite coordinates")
        return None
    return pt.x, pt.y


def _append_osm_point(xy, kind, tags, coords, kinds, all_tags, overture, radius):
    tree, indices = overture.get(kind, (None, None))
    if tree is not None:
        distance, idx = tree.query(xy)
        if distance <= radius:
            idx = indices[idx]
            previous = all_tags[idx]
            merged = {**tags, **previous}
            for key, parse in (("height", _parse_height_m), ("voltage", _parse_voltage_v)):
                if (parse(tags) or 0) > (parse(previous) or 0):
                    merged[key] = tags[key]
            all_tags[idx] = merged
            return
    coords.append(xy)
    kinds.append(kind)
    all_tags.append(tags)


def _points_by_kind(coords, kinds):
    by_kind = {}
    for i, kind in enumerate(kinds):
        by_kind.setdefault(kind, []).append(i)
    return {kind: (cKDTree([coords[i] for i in indices]), indices) for kind, indices in by_kind.items()}


def _osm_pole_kind(tags: dict, *, area: bool) -> str | None:
    if tags.get("power") in ("tower", "pole"):
        return None   # already represented in the power layer
    man_made = tags.get("man_made")
    if man_made == "chimney":
        return "chimney"
    if man_made not in ("mast", "communications_tower", "tower"):
        return None
    tower_type = tags.get("tower:type")
    if tower_type == "lighting":
        return "floodlight"
    if (man_made == "tower" and not area and tower_type != "communication"
            and (tags.get("building") or tags.get("historic") or tags.get("tourism") == "viewpoint")):
        return None
    return "mast"


def _power_line_segments(lines):
    for line in lines:
        xy = np.asarray(line.coords)[:, :2]
        for a, b in zip(xy[:-1], xy[1:]):
            if np.any(a != b):
                yield shapely.LineString([a, b])


def _uncovered_power_line(line, overture, directions, widths):
    if overture is None:
        return [line]
    segments = list(_power_line_segments([line]))
    osm_idx, ov_idx = overture.query(segments, predicate="dwithin", distance=3.0)
    if not len(osm_idx):
        return [line]
    diffs = shapely.get_point(segments, -1)
    diffs = shapely.get_coordinates(diffs) - shapely.get_coordinates(shapely.get_point(segments, 0))
    unit = diffs / np.hypot(diffs[:, 0], diffs[:, 1])[:, None]
    # Nearby crossings are separate routes. Flat ends keep collinear tails connected.
    aligned = np.abs(np.sum(unit[osm_idx] * directions[ov_idx], axis=1)) >= math.cos(math.radians(15))
    if not aligned.any():
        return [line]
    masks = {}
    for oi, vi in zip(osm_idx[aligned], ov_idx[aligned]):
        masks.setdefault(oi, []).append(widths[vi])
    pieces = [
        seg.difference(shapely.union_all(masks[i])) if i in masks else seg
        for i, seg in enumerate(segments)
    ]
    return _extract_linestrings(shapely.line_merge(shapely.MultiLineString([
        part for piece in pieces for part in _extract_linestrings(piece)
    ])))


def _load_region_cache(region: Region, *, power_only=False) -> _RegionCache:
    key = (str(region.cache_dir.resolve()), region.bbox)
    cached = _CACHE.get(key)
    if cached is not None and not power_only:
        return cached

    rc = _RegionCache(region=region)
    cdir = region.cache_dir

    # Open rasters once
    raster_files = {
        "vom": "lidar_vom_1m.tif",
        "chm": "chm_1m.tif",
        "ndsm": "lidar_ndsm_1m.tif",
        "dtm": "lidar_dtm_2m.tif",
        "dtm5": "dtm_5m.tif",
        "bld": "bld_dm_1m.tif",
        "water": "water_1m.tif",
        "ways": "ways_1m.tif",
    }
    for rkey, fname in raster_files.items():
        p = cdir / fname
        if p.exists():
            rc.rasters[rkey] = rasterio.open(p)

    # Load Overture infrastructure once, filtering before parsing tags
    ov_p = cdir / "overture_infrastructure.parquet"
    ov_df = gpd.read_parquet(ov_p) if ov_p.exists() else None
    if ov_df is not None and "tags" not in ov_df:
        ov_df["tags"] = None

    osm_l_p = cdir / "osm_lines.parquet"
    osm_l_df = gpd.read_parquet(osm_l_p) if osm_l_p.exists() else None

    osm_n_p = cdir / "osm_nodes.parquet"
    osm_n_df = gpd.read_parquet(osm_n_p) if osm_n_p.exists() else None
    osm_a_p = cdir / "osm_areas.parquet"
    osm_a_df = gpd.read_parquet(osm_a_p) if osm_a_p.exists() else None
    osm_points = (osm_n_df, osm_a_df)

    # ---- Supports (power_tower, power_pole)
    sup_xy: list[tuple[float, float]] = []
    sup_kinds: list[str] = []
    sup_tags: list[dict] = []
    if ov_df is not None and len(ov_df):
        sub = ov_df[ov_df["class"].isin(("power_tower", "power_pole"))]
        for cls_v, raw_t, geom in zip(sub["class"], sub["tags"], sub.geometry):
            if geom is None or geom.is_empty:
                continue
            xy = _feature_xy(geom)
            if xy is None:
                continue
            sup_xy.append(xy)
            sup_kinds.append("tower" if cls_v == "power_tower" else "pole")
            sup_tags.append(_parse_tags(raw_t))

    ov_supports = _points_by_kind(sup_xy, sup_kinds)
    for df in osm_points:
        for geom, t in _osm_tagged_features(df, "power"):
            pv = t.get("power")
            if pv not in ("tower", "pole"):
                continue
            xy = _feature_xy(geom)
            if xy is not None:
                _append_osm_point(xy, pv, t, sup_xy, sup_kinds, sup_tags, ov_supports, SUPPORT_SNAP_M)

    sup_coords = np.array(sup_xy, dtype=np.float64) if sup_xy else np.zeros((0, 2), dtype=np.float64)
    rc.supports = _SupportLayer(
        coords=sup_coords,
        kinds=sup_kinds,
        tags=sup_tags,
        kdtree=cKDTree(sup_coords) if len(sup_coords) else None,
    )

    # ---- Power lines (exclude cable, underground/underwater, substation busbars/bays)
    pl_geoms: list[shapely.LineString] = []
    pl_kinds: list[str] = []
    pl_tags: list[dict] = []
    if ov_df is not None and len(ov_df):
        sub = ov_df[ov_df["class"].isin(("power_line", "minor_line"))]
        for cls_v, raw_t, geom in zip(sub["class"], sub["tags"], sub.geometry):
            if geom is None or geom.is_empty or geom.geom_type not in ("LineString", "MultiLineString"):
                continue
            t = _parse_tags(raw_t)
            if t.get("power") == "cable" or t.get("location") in ("underground", "underwater"):
                continue
            if t.get("line") in ("busbar", "bay", "substation"):
                continue
            k = "line" if cls_v == "power_line" else "minor_line"
            for ls in _extract_linestrings(geom):
                if not math.isfinite(ls.length):
                    log.warning("Skipping Overture power line with non-finite coordinates")
                elif ls.length >= 1.0:
                    pl_geoms.append(ls)
                    pl_kinds.append(k)
                    pl_tags.append(t)

    ov_segments = list(_power_line_segments(pl_geoms))
    ov_pl_tree = shapely.STRtree(ov_segments) if ov_segments else None
    ov_widths = shapely.buffer(ov_segments, 3.0, cap_style="flat")
    ov_directions = shapely.get_coordinates(shapely.get_point(ov_segments, -1))
    ov_directions -= shapely.get_coordinates(shapely.get_point(ov_segments, 0))
    ov_directions /= np.hypot(ov_directions[:, 0], ov_directions[:, 1])[:, None]
    for geom, t in _osm_tagged_features(osm_l_df, "power"):
        pv = t.get("power")
        if pv not in ("line", "minor_line"):
            continue
        if t.get("location") in ("underground", "underwater"):
            continue
        if t.get("line") in ("busbar", "bay", "substation"):
            continue
        for ls in _extract_linestrings(geom):
            if not math.isfinite(ls.length):
                log.warning("Skipping OSM power line with non-finite coordinates")
                continue
            if ls.length < 1.0:
                continue
            for part in _uncovered_power_line(ls, ov_pl_tree, ov_directions, ov_widths):
                if part.length >= 1.0:
                    pl_geoms.append(part)
                    pl_kinds.append(pv)
                    pl_tags.append(t)

    pl_arr = np.array(pl_geoms, dtype=object) if pl_geoms else np.empty(0, dtype=object)
    rc.power_lines = _LineLayer(
        geoms=pl_arr,
        kinds=pl_kinds,
        tags=pl_tags,
        tree=shapely.STRtree(pl_arr) if len(pl_arr) else None,
    )

    if power_only:
        return rc

    # ---- Barriers (Overture + OSM, kept separate for fast per-square dedup)
    ov_bg: list[shapely.LineString] = []
    ov_bk: list[str] = []
    ov_bt: list[dict] = []
    if ov_df is not None and len(ov_df):
        sub = ov_df[ov_df["class"].isin(BARRIER_CLASSES_OV.keys())]
        for cls_v, raw_t, geom in zip(sub["class"], sub["tags"], sub.geometry):
            if geom is None or geom.is_empty:
                continue
            k = BARRIER_CLASSES_OV[cls_v]
            # Parse tags only if "height" appears in the raw string (fast path)
            t = _parse_tags(raw_t) if (isinstance(raw_t, dict) or (isinstance(raw_t, str) and "height" in raw_t)) else {}
            for ls in _extract_linestrings(geom):
                if ls.length >= 1.5:
                    ov_bg.append(ls)
                    ov_bk.append(k)
                    ov_bt.append(t)
    ov_ba = np.array(ov_bg, dtype=object) if ov_bg else np.empty(0, dtype=object)
    rc.ov_barriers = _BarrierLayer(ov_ba, ov_bk, ov_bt, shapely.STRtree(ov_ba) if len(ov_ba) else None)

    osm_bg: list[shapely.LineString] = []
    osm_bk: list[str] = []
    osm_bt: list[dict] = []
    for geom, t in _osm_tagged_features(osm_l_df, "barrier"):
        k = BARRIER_CLASSES_OV.get(t.get("barrier"))
        if k is None:
            continue
        for ls in _extract_linestrings(geom):
            if ls.length >= 1.5:
                osm_bg.append(ls)
                osm_bk.append(k)
                osm_bt.append(t)
    osm_ba = np.array(osm_bg, dtype=object) if osm_bg else np.empty(0, dtype=object)
    rc.osm_barriers = _BarrierLayer(osm_ba, osm_bk, osm_bt, shapely.STRtree(osm_ba) if len(osm_ba) else None)

    # ---- Buildings (geometry only, for dropping barriers inside footprints)
    bld_p = cdir / "overture_buildings.parquet"
    if bld_p.exists():
        bdf = gpd.read_parquet(bld_p, columns=["geometry"])
        b_arr = bdf.geometry.to_numpy()
        b_ok = np.array([g is not None and not g.is_empty for g in b_arr], dtype=bool)
        b_arr = b_arr[b_ok]
        rc.buildings_geoms = b_arr
        rc.buildings_tree = shapely.STRtree(b_arr) if len(b_arr) else None

    # ---- Poles (lamp, mast, floodlight, chimney)
    p_xy: list[tuple[float, float]] = []
    p_kinds: list[str] = []
    p_tags: list[dict] = []
    if ov_df is not None and len(ov_df):
        sub = ov_df[ov_df["class"].isin(POLE_CLASSES_OV.keys())]
        for cls_v, raw_t, geom in zip(sub["class"], sub["tags"], sub.geometry):
            if geom is None or geom.is_empty:
                continue
            xy = _feature_xy(geom)
            if xy is None:
                continue
            k = POLE_CLASSES_OV[cls_v]
            t = _parse_tags(raw_t) if (isinstance(raw_t, dict) or (isinstance(raw_t, str) and "height" in raw_t)) else {}
            p_xy.append(xy)
            p_kinds.append(k)
            p_tags.append(t)

    ov_poles = _points_by_kind(p_xy, p_kinds)
    for df in osm_points:
        for geom, t in _osm_tagged_features(df, "man_made"):
            k = _osm_pole_kind(t, area=df is osm_a_df)
            if k is None:
                continue
            xy = _feature_xy(geom)
            if xy is not None:
                _append_osm_point(xy, k, t, p_xy, p_kinds, p_tags, ov_poles, 5.0)

    p_coords = np.array(p_xy, dtype=np.float64) if p_xy else np.zeros((0, 2), dtype=np.float64)
    p_geoms = np.array([shapely.Point(x, y) for x, y in p_coords], dtype=object) if len(p_coords) else np.empty(0, dtype=object)
    rc.poles = _PoleLayer(
        coords=p_coords,
        kinds=p_kinds,
        tags=p_tags,
        tree=shapely.STRtree(p_geoms) if len(p_geoms) else None,
    )

    _CACHE[key] = rc
    return rc


# ---------------------------------------------------------------- raster helpers


def _read_window(ds: rasterio.DatasetReader, win: Window, fill) -> np.ndarray:
    """Use the dataset's native block cache for in-bounds windows."""
    nodata = ds.nodata
    if ((nodata is None or nodata == fill or (math.isnan(nodata) and math.isnan(fill)))
            and win.col_off >= 0 and win.row_off >= 0
            and win.col_off + win.width <= ds.width and win.row_off + win.height <= ds.height):
        return ds.read(1, window=win)
    return ds.read(1, window=win, boundless=True, fill_value=fill)


def _read_1m_grid(ds: rasterio.DatasetReader, x0: float, y0: float, size_m: int, fill) -> np.ndarray:
    """Read an exact `(size_m, size_m)` 1 m window aligned to `[x0, x0+size_m) x [y0, y0+size_m)`."""
    col_off = int(round((x0 - ds.bounds.left) / ds.res[0]))
    row_off = int(round((ds.bounds.top - (y0 + size_m)) / ds.res[1]))
    win = Window(col_off, row_off, size_m, size_m)
    return _read_window(ds, win, fill)


def _sample_dtm_asl(rc: _RegionCache, x: np.ndarray, y: np.ndarray, frame: Frame | None = None) -> np.ndarray:
    """Sample bare-earth elevation (m ASL) at BNG `(x, y)` from lidar_dtm_2m, fallback dtm_5m or frame."""
    x_arr = np.asarray(x, dtype=np.float64)
    y_arr = np.asarray(y, dtype=np.float64)
    orig_shape = x_arr.shape
    x1 = x_arr.ravel()
    y1 = y_arr.ravel()
    out = np.full(x1.shape, np.nan, dtype=np.float64)
    if x1.size == 0:
        return out.reshape(orig_shape)

    for rkey in ("dtm", "dtm5"):
        ds = rc.rasters.get(rkey)
        if ds is None:
            continue
        need = ~np.isfinite(out)
        if not need.any():
            break
        xs, ys = x1[need], y1[need]
        rx, ry = ds.res
        cols = np.floor((xs - ds.bounds.left) / rx).astype(np.int64)
        rows = np.floor((ds.bounds.top - ys) / ry).astype(np.int64)
        inb = (cols >= 0) & (cols < ds.width) & (rows >= 0) & (rows < ds.height)
        if not inb.any():
            continue
        c_in, r_in = cols[inb], rows[inb]
        c0, c1 = int(c_in.min()), int(c_in.max()) + 1
        r0, r1 = int(r_in.min()), int(r_in.max()) + 1
        # If points are widely scattered, sample individually instead of reading a huge bounding box
        if (c1 - c0) * (r1 - r0) > 1_000_000:
            vals = np.full(c_in.shape, np.nan, dtype=np.float64)
            for idx_i, (ri, ci) in enumerate(zip(r_in, c_in)):
                v = float(ds.read(1, window=Window(int(ci), int(ri), 1, 1))[0, 0])
                if math.isfinite(v) and v != ds.nodata:
                    vals[idx_i] = v
        else:
            arr = ds.read(1, window=Window(c0, r0, c1 - c0, r1 - r0))
            vals = arr[r_in - r0, c_in - c0].astype(np.float64)
            if ds.nodata is not None and not math.isnan(ds.nodata):
                vals[vals == ds.nodata] = np.nan
        need_idx = np.flatnonzero(need)
        out[need_idx[inb]] = vals

    if frame is not None and not np.isfinite(out).all():
        need = ~np.isfinite(out)
        lx, lz = frame.to_local(x1[need], y1[need])
        out[need] = frame.ground_min + frame.ground_at(lx, lz)
    return out.reshape(orig_shape)


def _sample_ndsm_max(rc: _RegionCache, sx: float, sy: float, rad_m: float, exclude_vom: bool = False) -> float | None:
    ds = rc.rasters.get("ndsm")
    if ds is None:
        return None
    r_px = int(math.ceil(rad_m))
    c0 = int(math.floor(sx - ds.bounds.left)) - r_px
    r0 = int(math.floor(ds.bounds.top - sy)) - r_px
    side = 2 * r_px + 1
    win = Window(c0, r0, side, side)
    a = _read_window(ds, win, 255)
    ok = a != 255
    if not ok.any():
        return None
    # Restrict to circle of radius rad_m
    yy, xx = np.mgrid[0:side, 0:side]
    px = ds.bounds.left + c0 + xx + 0.5
    py = ds.bounds.top - (r0 + yy + 0.5)
    ok &= ((px - sx) ** 2 + (py - sy) ** 2) <= (rad_m + 0.5) ** 2
    if exclude_vom and "vom" in rc.rasters:
        vds = rc.rasters["vom"]
        vc0 = int(math.floor(sx - vds.bounds.left)) - r_px
        vr0 = int(math.floor(vds.bounds.top - sy)) - r_px
        va = _read_window(vds, Window(vc0, vr0, side, side), 255)
        ok &= ~((va != 255) & (va >= 10))  # exclude VOM vegetation >= 2.5 m
    if not ok.any():
        return None
    return float(a[ok].max()) * 0.25


# ---------------------------------------------------------------- power lines


def _clip_polyline_3d(pts: np.ndarray, half: float) -> list[np.ndarray]:
    """Liang-Barsky clip a 3D polyline `(N, 3)` `[x, y, z]` to `[-half, +half]` on `(x, z)`."""
    if len(pts) < 2:
        return []
    eps = 1e-9
    out_chains: list[list[np.ndarray]] = []
    cur: list[np.ndarray] = []

    for i in range(len(pts) - 1):
        p0, p1 = pts[i], pts[i + 1]
        dx = float(p1[0] - p0[0])
        dz = float(p1[2] - p0[2])
        t0, t1 = 0.0, 1.0
        clipped = True
        for p, q in (
            (-dx, p0[0] + half),
            (dx, half - p0[0]),
            (-dz, p0[2] + half),
            (dz, half - p0[2]),
        ):
            if abs(p) < eps:
                if q < 0.0:
                    clipped = False
                    break
            else:
                r = q / p
                if p < 0.0:
                    if r > t1:
                        clipped = False
                        break
                    if r > t0:
                        t0 = r
                else:
                    if r < t0:
                        clipped = False
                        break
                    if r < t1:
                        t1 = r
        if not clipped or t1 <= t0 + 1e-9:
            if len(cur) >= 2:
                out_chains.append(cur)
            cur = []
            continue

        q0 = p0 + t0 * (p1 - p0)
        q1 = p0 + t1 * (p1 - p0)
        if not cur:
            cur = [q0, q1]
        else:
            # Continue current chain if q0 matches previous endpoint
            if math.hypot(q0[0] - cur[-1][0], q0[2] - cur[-1][2]) < 1e-4:
                cur.append(q1)
            else:
                if len(cur) >= 2:
                    out_chains.append(cur)
                cur = [q0, q1]
        if t1 < 1.0 - 1e-9:
            if len(cur) >= 2:
                out_chains.append(cur)
            cur = []

    if len(cur) >= 2:
        out_chains.append(cur)

    res: list[np.ndarray] = []
    for ch in out_chains:
        arr = np.asarray(ch, dtype=np.float64)
        # Drop zero-length clipped corners
        seg_len = float(np.sum(np.hypot(np.diff(arr[:, 0]), np.diff(arr[:, 2]))))
        if seg_len > 1e-6:
            res.append(arr)
    return res


def _default_support_height(kind: str, voltage_v: int | None) -> float:
    if voltage_v is not None:
        if voltage_v >= 200_000:
            return 46.0
        if voltage_v >= 100_000:
            return 27.0
        if voltage_v >= 20_000:
            return 14.0
        if voltage_v >= 6_000:
            return 9.0
    return 27.0 if kind == "tower" else 8.0


def _index_points(points: dict | None) -> dict | None:
    """Return a view of `points` sorted by `x` for O(log N + k) x-range slicing."""
    if points is None:
        return None
    px = np.asarray(points["x"], dtype=np.float64)
    if len(px) == 0:
        return None
    order = np.argsort(px, kind="mergesort")
    return {
        "x": px[order],
        "y": np.asarray(points["y"], dtype=np.float64)[order],
        "z": np.asarray(points["z"], dtype=np.float64)[order],
        "cls": np.asarray(points["cls"], dtype=np.uint8)[order],
    }


def _slice_points_x(pts: dict, xlo: float, xhi: float):
    px = pts["x"]
    i0 = int(np.searchsorted(px, xlo, side="left"))
    i1 = int(np.searchsorted(px, xhi, side="right"))
    return px[i0:i1], pts["y"][i0:i1], pts["z"][i0:i1], pts["cls"][i0:i1]


def _measure_support_height(
    rc: _RegionCache,
    sx: float,
    sy: float,
    g_asl: float,
    kind: str,
    voltage_v: int | None,
    points: dict | None,
    mapped_height: float | None = None,
) -> tuple[float, bool]:
    """Return `(height_m, is_estimated)` for a tower or pole."""
    h_lo, h_hi = TOWER_H_RANGE if kind == "tower" else POLE_H_RANGE
    if kind == "tower" and voltage_v is not None:
        # Guard against 1 m nDSM/LAZ hitting only a lower leg of a tall transmission pylon
        if voltage_v >= 200_000:
            h_lo = max(h_lo, 28.0)
        elif voltage_v >= 100_000:
            h_lo = max(h_lo, 18.0)
    rad = 4.5 if kind == "tower" else 4.0

    # 1. Raw points if available near the support
    if points is not None:
        px, py, pz, pc = _slice_points_x(points, sx - rad, sx + rad)
        if len(px):
            m = np.abs(py - sy) <= rad
            if m.any():
                d2 = (px[m] - sx) ** 2 + (py[m] - sy) ** 2
                # Non-ground structural/high returns (EA classifies lattice pylons as 1 or 5)
                valid_cls = np.isin(pc[m], (0, 1, 5, 6, 14))
                m2 = (d2 <= rad * rad) & valid_cls
                if m2.any():
                    hags = pz[m][m2] - g_asl
                    hags = np.sort(hags[np.isfinite(hags)])
                    if len(hags):
                        # Reject an isolated high return. Above the ordinary tower range,
                        # require a second return near the peak even with a sparse point cloud.
                        corroborated = np.r_[False, np.diff(hags) <= 3.0]
                        if kind == "tower":
                            tall = hags[corroborated & (hags > h_hi) & (hags <= TOWER_TALL_MAX_M)]
                            if len(tall) and tall[-1] >= (mapped_height or 0):
                                return float(tall[-1]), False
                        top = hags[-2] if len(hags) >= 3 and not corroborated[-1] else hags[-1]
                        if h_lo <= top <= h_hi and top >= (mapped_height or 0):
                            return float(top), False

    # 2. Region 1 m nDSM
    nd_h = _sample_ndsm_max(rc, sx, sy, 4.0, exclude_vom=(kind == "pole"))
    if nd_h is not None and h_lo <= nd_h <= h_hi and nd_h >= (mapped_height or 0):
        return nd_h, False

    if mapped_height is not None:
        return mapped_height, True
    return _default_support_height(kind, voltage_v), True


def _span_wire_layout(
    is_tower_span: bool,
    voltage_v: int | None,
    cables_tag: int | None,
    circuits_tag: int | None,
    h_min: float,
) -> tuple[list[tuple[float, int]], list[float], bool]:
    """Return `(phase_specs, default_deltas, has_earth)`.

    `phase_specs` is a list of `(lateral_offset_m, tier_index)`.
    `default_deltas` is the vertical drop below tower top (m) for each tier index.
    """
    if not is_tower_span:
        d0 = max(0.3, 0.05 * h_min)
        if cables_tag == 1:
            return [(0.0, 0)], [d0], False
        if cables_tag == 2:
            return [(-0.5, 0), (0.5, 0)], [d0], False
        return [(-0.7, 0), (0.0, 0), (0.7, 0)], [d0], False

    # Tower span
    if cables_tag == 1:
        return [(0.0, 0)], [max(0.5, 0.08 * h_min)], False

    # Determine whether double-circuit (6 phases = 3 per side) or single-circuit (3 phases)
    double_circuit = True
    if circuits_tag == 1 or cables_tag == 3:
        double_circuit = False
    elif voltage_v is not None and voltage_v <= 66_000 and cables_tag is None and circuits_tag is None and h_min < 20.0:
        double_circuit = False

    if not double_circuit:
        if h_min < 18.0:
            # 66/33 kV wood/steel H-frame or portal: 3 wires horizontal
            return [(-1.6, 0), (0.0, 0), (1.6, 0)], [max(0.5, 0.08 * h_min)], False
        # Single-circuit lattice tower: 3 staggered vertical tiers + earth wire
        dx = 3.2 if (voltage_v or 0) >= 100_000 else 2.2
        deltas = [min(0.14 * h_min, 0.55 * h_min), min(0.30 * h_min, 0.58 * h_min), min(0.46 * h_min, 0.60 * h_min)]
        return [(-dx, 0), (dx, 1), (-dx, 2)], deltas, True

    # Double-circuit UK lattice pylon: 3 phases per side + earth wire at peak
    if (voltage_v or 0) >= 350_000:
        raw_d = (8.0, 17.5, 26.0)
        dxs = (7.0, 8.8, 7.5)
    elif (voltage_v or 0) >= 200_000:
        raw_d = (6.5, 14.5, 22.0)
        dxs = (5.5, 6.8, 5.8)
    elif (voltage_v or 0) >= 100_000:
        raw_d = (4.0, 8.5, 13.0)
        dxs = (3.5, 4.3, 3.8)
    else:
        raw_d = (0.14 * h_min, 0.30 * h_min, 0.46 * h_min)
        dxs = (2.5, 3.2, 2.8)

    # Cap drops proportionally if tower is shorter than nominal so wires never dive into the ground
    scale = min(1.0, (0.58 * h_min) / max(raw_d[-1], 1e-3))
    deltas = [d * scale for d in raw_d]
    specs: list[tuple[float, int]] = []
    for tier, dx in enumerate(dxs):
        specs.append((-dx, tier))
        specs.append((dx, tier))
    return specs, deltas, True


def _fit_span_sag(
    u: np.ndarray,
    w: np.ndarray,
    L: float,
    n_tiers: int,
    h_max: float,
    allow_slope: bool = True,
) -> tuple[float, list[float], float, float] | None:
    """Robustly fit common parabolic sag `S` and vertical tier offsets `deltas` below tower-top chord.

    Model: `-w_i = delta_{k(i)} - slope * (u_i - 0.5) + 4 * S * u_i * (1 - u_i)`
    where `w_i = z_i - ((1 - u_i) * z_top0 + u_i * z_top1)`.

    Returns `(sag_m, sorted_deltas_m, slope_m, rmse_m)` or None if no reliable wire signal.
    """
    min_pts = 10 if n_tiers > 1 else 8
    if len(u) < min_pts:
        return None
    if float(u.max() - u.min()) < 0.25:
        return None

    u4 = 4.0 * u * (1.0 - u)
    s_min = max(0.15, 0.002 * L)
    s_max = max(2.0, 0.08 * L)
    max_delta = max(4.0, 0.72 * h_max)
    min_sep = 2.2 if n_tiers > 1 else 1.5

    def _score(sag_try: float) -> tuple[float, list[float]]:
        off = -w - sag_try * u4
        ok = (off >= -3.0) & (off <= max_delta)
        if int(ok.sum()) < min_pts:
            return -1.0, []
        vals = off[ok]
        lo, hi = float(vals.min()), float(vals.max())
        if hi - lo < 0.3:
            return float(len(vals)), [float(np.median(vals))]
        edges = np.arange(lo - 0.5, hi + 1.0, 0.25)
        hist, _ = np.histogram(vals, bins=edges)
        sm = np.convolve(hist, np.array([0.25, 0.75, 1.0, 0.75, 0.25]), mode="same")
        modes: list[float] = []
        used = np.zeros_like(sm, dtype=bool)
        sep_bins = max(1, int(round(min_sep / 0.25)))
        for _ in range(n_tiers):
            cand = np.where(~used, sm, -1.0)
            pk = int(np.argmax(cand))
            if cand[pk] < 3.0:
                break
            c_val = 0.5 * (edges[pk] + edges[pk + 1])
            near = vals[np.abs(vals - c_val) <= 0.75]
            if len(near) >= 3:
                modes.append(float(np.median(near)))
            used[max(0, pk - sep_bins):min(len(used), pk + sep_bins + 1)] = True
        if not modes:
            return -1.0, []
        dists = np.min(np.abs(vals[:, None] - np.array(modes)[None, :]), axis=1)
        score = float(np.sum(np.exp(-0.5 * (dists / 0.45) ** 2)))
        return score, sorted(modes)

    best_score = -1.0
    best_s = None
    best_modes: list[float] = []
    grid = np.linspace(s_min, s_max, 64)
    for S in grid:
        sc, modes = _score(float(S))
        if sc > best_score:
            best_score, best_s, best_modes = sc, float(S), modes

    if best_s is None or not best_modes:
        return None

    step = (s_max - s_min) / 63.0
    for S in np.linspace(max(s_min, best_s - step), min(s_max, best_s + step), 21):
        sc, modes = _score(float(S))
        if sc > best_score:
            best_score, best_s, best_modes = sc, float(S), modes

    # Assign inliers to nearest mode and refine by linear least squares
    off = -w - best_s * u4
    m_arr = np.array(best_modes, dtype=np.float64)
    nearest_k = np.argmin(np.abs(off[:, None] - m_arr[None, :]), axis=1)
    resid = np.abs(off - m_arr[nearest_k])
    inliers = resid <= 1.0
    if int(inliers.sum()) < min_pts:
        return None

    u_in = u[inliers]
    if float(u_in.max() - u_in.min()) < 0.25:
        return None
    # Require points distributed across at least 3 distinct 10%-of-span bins
    if len(np.unique(np.floor(u_in * 10.0).astype(int))) < 3:
        return None

    uk = nearest_k[inliers]
    keep_modes = [k for k in range(len(best_modes)) if int((uk == k).sum()) >= 3]
    if not keep_modes:
        return None
    remap = {old: new for new, old in enumerate(keep_modes)}
    mask2 = np.isin(uk, keep_modes)
    idx_in = np.flatnonzero(inliers)[mask2]
    uk2 = np.array([remap[int(k)] for k in uk[mask2]], dtype=np.int64)
    M = len(keep_modes)

    use_slope = allow_slope and float(u[idx_in].max() - u[idx_in].min()) >= 0.45
    n_cols = M + (2 if use_slope else 1)
    A = np.zeros((len(idx_in), n_cols), dtype=np.float64)
    A[np.arange(len(idx_in)), uk2] = 1.0
    A[:, M] = u4[idx_in]
    if use_slope:
        A[:, M + 1] = -(u[idx_in] - 0.5)
    b = -w[idx_in]
    sol, *_ = np.linalg.lstsq(A, b, rcond=None)
    deltas = sol[:M].tolist()
    sag = float(sol[M])
    slope = float(sol[M + 1]) if use_slope else 0.0
    if abs(slope) > 25.0:
        # Refit without slope if wildly unconstrained
        sol2, *_ = np.linalg.lstsq(A[:, :M + 1], b, rcond=None)
        deltas = sol2[:M].tolist()
        sag = float(sol2[M])
        slope = 0.0

    # Check RMSE on inliers
    pred = np.array([deltas[k] for k in uk2]) + sag * u4[idx_in] - slope * (u[idx_in] - 0.5)
    rmse = float(np.sqrt(np.mean((pred - b) ** 2)))
    if not (s_min <= sag <= s_max) or rmse > 0.75:
        return None
    return sag, sorted(deltas), slope, rmse


def _align_fitted_deltas(fitted: list[float], defaults: list[float]) -> list[float]:
    """Map 1..K fitted tier drops onto the `len(defaults)` expected tiers."""
    n = len(defaults)
    if len(fitted) == n:
        return fitted
    if n == 1:
        return [fitted[0]]
    if len(fitted) == 1:
        # Shift all default tiers rigidly so the closest tier matches the fitted value
        k = int(np.argmin([abs(d - fitted[0]) for d in defaults]))
        shift = fitted[0] - defaults[k]
        return [max(0.5, d + shift) for d in defaults]
    # len(fitted) == 2 and n == 3: match the 2 fitted tiers to their closest default pair
    best_pair = None
    best_err = float("inf")
    for i, j in ((0, 1), (0, 2), (1, 2)):
        err = abs(fitted[0] - defaults[i]) + abs(fitted[1] - defaults[j])
        if err < best_err:
            best_err = err
            best_pair = (i, j)
    out = list(defaults)
    i, j = best_pair
    out[i], out[j] = fitted[0], fitted[1]
    if best_pair == (0, 1):
        out[2] = fitted[1] + (fitted[1] - fitted[0])
    elif best_pair == (1, 2):
        out[0] = max(0.5, fitted[0] - (fitted[1] - fitted[0]))
    else:
        out[1] = 0.5 * (fitted[0] + fitted[1])
    return sorted(out)


def _extract_span_wire_points(
    rc: _RegionCache,
    points: dict,
    p0: np.ndarray,
    p1: np.ndarray,
    L: float,
    max_t: float,
    min_hag: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return `(u, t_cross, z_asl)` for candidate wire returns along span `p0 -> p1`."""
    xlo, xhi = min(p0[0], p1[0]) - max_t - 1.0, max(p0[0], p1[0]) + max_t + 1.0
    ylo, yhi = min(p0[1], p1[1]) - max_t - 1.0, max(p0[1], p1[1]) + max_t + 1.0
    px, py, pz, pc = _slice_points_x(points, xlo, xhi)
    if len(px) == 0:
        return np.empty(0), np.empty(0), np.empty(0)
    m = (py >= ylo) & (py <= yhi) & np.isin(pc, (1, 5, 14))
    if not m.any():
        return np.empty(0), np.empty(0), np.empty(0)

    cx, cy, cz, cc = px[m], py[m], pz[m], pc[m]
    ux, uy = (p1[0] - p0[0]) / L, (p1[1] - p0[1]) / L
    dx, dy = cx - p0[0], cy - p0[1]
    sa = dx * ux + dy * uy
    tc = -dx * uy + dy * ux
    m2 = (sa >= 0.08 * L) & (sa <= 0.92 * L) & (np.abs(tc) <= max_t)
    if not m2.any():
        return np.empty(0), np.empty(0), np.empty(0)

    cx, cy, cz, cc, sa, tc = cx[m2], cy[m2], cz[m2], cc[m2], sa[m2], tc[m2]
    g = _sample_dtm_asl(rc, cx, cy)
    # If DTM missing (e.g. synthetic test without DTM), estimate ground from class-2 points in corridor
    if np.isnan(g).any():
        m_g = (py >= ylo) & (py <= yhi) & (pc == 2)
        g_fb = float(np.median(pz[m_g])) if m_g.any() else float(np.min(pz))
        g = np.where(np.isnan(g), g_fb, g)
    hag = cz - g

    keep = (hag >= min_hag) & np.isin(cc, (1, 14))

    # EA NLP occasionally classifies open-field pylon wires as class 5: include cls=5 ONLY where
    # VOM confirms zero vegetation in a 3x3 neighbourhood and there is no building.
    c5 = (cc == 5) & (hag >= max(min_hag, 10.0))
    if c5.any() and "vom" in rc.rasters:
        vds = rc.rasters["vom"]
        vx, vy = cx[c5], cy[c5]
        vr = np.floor(vds.bounds.top - vy).astype(np.int64)
        vc = np.floor(vx - vds.bounds.left).astype(np.int64)
        inb = (vr >= 1) & (vr < vds.height - 1) & (vc >= 1) & (vc < vds.width - 1)
        if inb.any():
            r0, r1 = int(vr[inb].min()) - 1, int(vr[inb].max()) + 2
            c0, c1 = int(vc[inb].min()) - 1, int(vc[inb].max()) + 2
            if (r1 - r0) * (c1 - c0) <= 2_000_000:
                va = vds.read(1, window=Window(c0, r0, c1 - c0, r1 - r0))
                non_veg = (va != 255) & (va == 0)
                # Erode non_veg by 1 pixel so trees within 1 m are excluded
                open_ground = ndimage.binary_erosion(non_veg, structure=np.ones((3, 3), bool))
                ok_c5 = open_ground[vr[inb] - r0, vc[inb] - c0]
                if "bld" in rc.rasters:
                    bds = rc.rasters["bld"]
                    ba = bds.read(1, window=Window(c0, r0, c1 - c0, r1 - r0))
                    ok_c5 &= (ba[vr[inb] - r0, vc[inb] - c0] == 0)
                c5_idx = np.flatnonzero(c5)
                keep[c5_idx[inb]] |= ok_c5

    return sa[keep] / L, tc[keep], cz[keep]


def _wire_clearance(voltage: int | None, is_tower_span: bool) -> float:
    if voltage is None:
        return 7.6 if is_tower_span else 5.2
    for limit, clearance in ((33_000, 5.2), (132_000, 6.7), (275_000, 7.0)):
        if voltage <= limit:
            return clearance
    return 7.6


def _grid_crossings(start: float, delta: float, origin: float, step: float, lo: float, hi: float):
    if delta == 0:
        return np.empty(0)
    a, b = sorted(((start + lo * delta - origin) / step, (start + hi * delta - origin) / step))
    edges = origin + step * np.arange(math.ceil(a), math.floor(b) + 1)
    return np.clip((edges - start) / delta, lo, hi)


def _clear_estimated_wire(
    rc: _RegionCache, frame: Frame | None, a: np.ndarray, b: np.ndarray, us: np.ndarray,
    chord: np.ndarray, sag: float, clearance: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Limit sag against every terrain cell the visible wire crosses."""
    sag_shape = 4 * us * (1 - us)
    dx, dy = b - a
    lo, hi = 0.0, 1.0
    bounds = frame.bounds if frame else (-np.inf, -np.inf, np.inf, np.inf)
    for start, delta, low, high in zip(a, (dx, dy), bounds[:2], bounds[2:]):
        if delta == 0:
            if start < low or start > high:
                return us, chord - sag * sag_shape
        else:
            entry, exit = sorted(((low - start) / delta, (high - start) / delta))
            lo, hi = max(lo, entry), min(hi, exit)
    if hi <= lo:
        return us, chord - sag * sag_shape

    # The wire is rendered as straight segments. Split those at terrain grid edges
    # to compare the lowest point in each segment-cell intersection with that cell.
    grids = [(frame.bounds[0], frame.bounds[3], frame.res, frame.res)] if frame else []
    grids.extend((ds.bounds.left, ds.bounds.top, *ds.res)
                 for key in ("dtm", "dtm5") if (ds := rc.rasters.get(key)) is not None)
    cuts = [[lo, hi], us[(us > lo) & (us < hi)]]
    for gx, gy, rx, ry in grids:
        cuts.extend((_grid_crossings(a[0], dx, gx, rx, lo, hi),
                     _grid_crossings(a[1], dy, gy, ry, lo, hi)))
    edges = np.unique(np.concatenate(cuts))
    mids = (edges[:-1] + edges[1:]) * 0.5
    bx, by = a[0] + mids * dx, a[1] + mids * dy
    terrain = _sample_dtm_asl(rc, bx, by)
    road_extra = 0
    if frame:
        row, col = frame.cell_indices(*frame.to_local(bx, by))
        terrain = np.fmax(frame.ground[row, col] + frame.ground_min, terrain)
        if clearance == 5.2:
            road_extra = 0.6 * (frame.cls[row, col] == 2)
    required = terrain + clearance + road_extra + 0.01  # allow for centimetre rounding
    required = np.where(np.isfinite(required), required, -np.inf)
    floor = np.maximum(np.r_[-np.inf, required], np.r_[required, -np.inf])
    chord_at_edges = np.interp(edges, us, chord)
    if np.any(chord_at_edges < floor):
        # A straight chord cannot clear this terrain. Keep the warning visible
        # over the obstruction, with attachments retained wherever they can clear.
        if (lo == 0.0 and chord_at_edges[0] < floor[0]) or (hi == 1.0 and chord_at_edges[-1] < floor[-1]):
            log.warning("Estimated wire attachment needs extra terrain clearance near %s", tuple(a))
        return edges, np.maximum(chord_at_edges, floor)

    sag_at_edges = np.interp(edges, us, sag_shape)
    interior = sag_at_edges > 0
    if interior.any():
        sag = min(sag, np.min((chord_at_edges[interior] - floor[interior]) / sag_at_edges[interior]))
    return us, chord - sag * sag_shape


@dataclass
class _PowerNetwork:
    supports: dict
    directions: dict
    voltages: dict
    spans: list


def _power_network(rc, bounds) -> _PowerNetwork:
    """Keep both ends of every span that could reach the requested files."""
    pl, sup = rc.power_lines, rc.supports
    area = shapely.STRtree([shapely.box(x - 20, y - 20, u + 20, v + 20) for x, y, u, v in bounds])
    virtual = {}
    seen = set()
    support_info: dict[tuple, dict] = {}
    support_dirs: dict[tuple, list[tuple[float, float]]] = {}
    support_volts: dict[tuple, list[int]] = {}
    spans_to_build: list[tuple[tuple, tuple, str, dict, np.ndarray, np.ndarray, float]] = []

    def _register_vertex(pt: np.ndarray, line_kind: str, line_tags: dict) -> tuple[tuple, np.ndarray]:
        if sup is not None and sup.kdtree is not None:
            d, idx = sup.kdtree.query(pt)
            if d <= 4:
                idx = int(idx)
                skey = ("sup", idx)
                sxy = sup.coords[idx]
                if skey not in support_info:
                    support_info[skey] = {
                        "xy": sxy,
                        "kind": sup.kinds[idx],
                        "tags": sup.tags[idx],
                        "real": True,
                    }
                return skey, sxy
        # OSM tails and Overture ends can miss each other by a few metres.
        i, j = np.floor(pt / 4).astype(int)
        for x in range(i - 1, i + 2):
            for y in range(j - 1, j + 2):
                for key in virtual.get((x, y), ()):
                    xy = support_info[key]["xy"]
                    if math.dist(pt, xy) <= 4:
                        return key, xy
        skey = ("virt", *pt)
        virtual.setdefault((i, j), []).append(skey)
        if skey not in support_info:
            volt = _parse_voltage_v(line_tags)
            vkind = "tower" if (line_kind == "line" and (volt is None or volt >= 66_000)) else "pole"
            support_info[skey] = {
                "xy": pt.copy(),
                "kind": vkind,
                "tags": {},
                "real": False,
            }
        return skey, pt

    if pl is not None and pl.tree is not None:
        for li in np.unique(pl.tree.query(area.geometries, predicate="intersects")[1]):
            ls = pl.geoms[li]
            lkind = pl.kinds[li]
            ltags = pl.tags[li]
            volt = _parse_voltage_v(ltags)
            coords = np.asarray(ls.coords, dtype=np.float64)[:, :2]
            if len(coords) < 2:
                continue
            for i in range(len(coords) - 1):
                p0_raw, p1_raw = coords[i], coords[i + 1]
                if not len(area.query(shapely.LineString([p0_raw, p1_raw]), predicate="intersects")):
                    continue
                k0, p0 = _register_vertex(p0_raw, lkind, ltags)
                k1, p1 = _register_vertex(p1_raw, lkind, ltags)
                L = float(math.hypot(p1[0] - p0[0], p1[1] - p0[1]))
                edge = tuple(sorted((k0, k1)))
                if edge in seen or L < 1 or (L < 8 and "virt" in (k0[0], k1[0])):
                    continue
                seen.add(edge)
                # Direction in local axes: dx = +dE, dz = -dN
                dx_loc = (p1[0] - p0[0]) / L
                dz_loc = -(p1[1] - p0[1]) / L
                support_dirs.setdefault(k0, []).append((dx_loc, dz_loc))
                support_dirs.setdefault(k1, []).append((dx_loc, dz_loc))
                if volt is not None:
                    support_volts.setdefault(k0, []).append(volt)
                    support_volts.setdefault(k1, []).append(volt)
                spans_to_build.append((k0, k1, lkind, ltags, p0, p1, L))

    # Also include any real support inside the square even if its line was outside/unmapped
    if sup is not None and len(sup.coords):
        hits = area.query(shapely.points(sup.coords), predicate="intersects")[0]
        for idx in np.unique(hits):
            skey = ("sup", int(idx))
            if skey not in support_info:
                support_info[skey] = {
                    "xy": sup.coords[int(idx)],
                    "kind": sup.kinds[int(idx)],
                    "tags": sup.tags[int(idx)],
                    "real": True,
                }

    supports = {k: v for k, v in support_info.items() if v["real"] or k in support_dirs}
    return _PowerNetwork(supports, support_dirs, support_volts, spans_to_build)


YARD_M, YARD_OTHERS, GANTRY_M = 30.0, 2, 11.0


def _switchyard(support_info: dict) -> set:
    """The bends of the wires inside a substation. The map has no pylon there, and they stand far closer together than pylons do:
    low steel frames in truth, which would otherwise be a forest of tall pylons."""
    keys = list(support_info)
    if not keys:
        return set()
    xy = np.array([support_info[k]["xy"] for k in keys], dtype=float)
    near = [len(q) - 1 for q in cKDTree(xy).query_ball_point(xy, YARD_M)]
    return {k for k, n in zip(keys, near) if n >= YARD_OTHERS and not support_info[k]["real"] and support_info[k]["kind"] == "tower"}


def _fit_power(rc, network, points_at, frame=None):
    """Fit in BNG metres and absolute heights. Only local builds use preview terrain."""
    support_info, spans_to_build = network.supports, network.spans
    yard = _switchyard(support_info)
    # Resolve ground & height for every referenced support (inside OR outside the square)
    skeys = list(support_info.keys())
    s_xs = np.array([support_info[k]["xy"][0] for k in skeys], dtype=np.float64)
    s_ys = np.array([support_info[k]["xy"][1] for k in skeys], dtype=np.float64)
    g_asls = _sample_dtm_asl(rc, s_xs, s_ys, frame=frame)

    for skey, g_asl in zip(skeys, g_asls):
        info = support_info[skey]
        sx, sy = float(info["xy"][0]), float(info["xy"][1])
        if not math.isfinite(g_asl):
            log.warning("Skipping power support with non-finite ground at %s", info["xy"])
            del support_info[skey]
            continue
        volts = network.voltages.get(skey, [])
        tag_v = _parse_voltage_v(info["tags"])
        if tag_v is not None:
            volts = volts + [tag_v]
        volt_max = max(volts) if volts else None
        h_m, is_est = _measure_support_height(
            rc, sx, sy, float(g_asl), info["kind"], volt_max, points_at(info["xy"], info["xy"]), _parse_height_m(info["tags"]),
        )
        if skey in yard:
            h_m, is_est = GANTRY_M, True
        info["ground"] = float(g_asl)
        info["h"] = h_m
        info["est"] = is_est
        info["voltage"] = volt_max

    # Compare like supports along the route, never the nearest parallel line.
    neighbours = {k: set() for k in support_info}
    for a, b, *_ in spans_to_build:
        if a in neighbours and b in neighbours:
            neighbours[a].add(b)
            neighbours[b].add(a)
    heights = {k: v["h"] for k, v in support_info.items()}
    for skey, info in support_info.items():
        near = neighbours[skey]
        peers = near.union(*(neighbours[k] for k in near)) - {skey} - yard if skey not in yard else set()
        same = [heights[k] for k in peers if support_info[k]["kind"] == info["kind"]]
        if len(same) >= 2:
            typical = float(np.median(same))
            # Two disagreeing neighbours cannot tell us which one is wrong.
            agree = sum(abs(h - typical) < .2 * typical for h in same)
            if agree >= 2 and abs(info["h"] - typical) > max(3, .35 * typical):
                mapped = _parse_height_m(info["tags"]) or 0
                info.update(h=max(mapped, typical), est=True)
        info["top"] = info["ground"] + info["h"]
        info["tiers"] = {}
        info["layout"] = []
        dirs = network.directions.get(skey, [])
        if dirs:
            # Align vectors to same hemisphere before averaging so opposing tangents don't cancel
            ref_dx, ref_dz = dirs[0]
            sum_dx = sum_dz = 0.0
            for dx_i, dz_i in dirs:
                if dx_i * ref_dx + dz_i * ref_dz < 0.0:
                    dx_i, dz_i = -dx_i, -dz_i
                sum_dx += dx_i
                sum_dz += dz_i
            mag = math.hypot(sum_dx, sum_dz)
            if mag > 1e-9:
                tx, tz = sum_dx / mag, sum_dz / mag
                angle = math.atan2(tz, tx)
                # In BNG (east = +x, north = -z): tangent is (tx, -tz), perpendicular is (tz, tx)
                info["perp_bng"] = (tz, tx)
            else:
                angle = 0.0
                info["perp_bng"] = None
        else:
            angle = 0.0
            info["perp_bng"] = None
        info["angle"] = angle

    # Keep the same side when the next source way runs backwards.
    visited = set()
    for root in neighbours:
        if root in visited:
            continue
        stack = [root]
        visited.add(root)
        while stack:
            parent = stack.pop()
            for key in sorted(neighbours[parent] - visited):
                t = support_info[key]
                if np.dot(t["perp_bng"], support_info[parent]["perp_bng"]) < 0:
                    t["perp_bng"] = tuple(-v for v in t["perp_bng"])
                visited.add(key)
                stack.append(key)

    spans = []
    for k0, k1, lkind, ltags, p0, p1, L in spans_to_build:
        if k0 not in support_info or k1 not in support_info:
            continue
        s0, s1 = support_info[k0], support_info[k1]
        is_tower_span = (s0["kind"] == "tower" or s1["kind"] == "tower")
        volt = _parse_voltage_v(ltags) or max(s0["voltage"] or 0, s1["voltage"] or 0) or None
        if k0 in yard or k1 in yard:          # three wires side by side, low down
            volt, ltags = 33_000, {"cables": "3"}
        clearance = _wire_clearance(volt, is_tower_span)
        cables_tag = _parse_count_tag(ltags, "cables")
        circuits_tag = _parse_count_tag(ltags, "circuits")
        h_min = min(s0["h"], s1["h"])
        h_max = max(s0["h"], s1["h"])

        phase_specs, default_deltas, has_earth = _span_wire_layout(
            is_tower_span, volt, cables_tag, circuits_tag, h_min
        )
        max_dx = max((abs(dx) for dx, _ in phase_specs), default=1.0)
        y_top0, y_top1 = s0["top"], s1["top"]

        # Fit sag from LiDAR points when provided
        fitted_phase = None
        fitted_earth = None
        points = points_at(p0, p1) if L >= 15 else None
        if points is not None:
            min_hag = 6.0 if is_tower_span else 4.0
            u_w, t_w, z_w = _extract_span_wire_points(rc, points, p0, p1, L, max_dx + 3.5, min_hag)
            if len(u_w) >= 8:
                w_all = z_w - ((1 - u_w) * y_top0 + u_w * y_top1)
                # Separate phase points from earth-wire candidates on double-circuit pylons
                if has_earth and max_dx >= 3.0:
                    ph_m = np.abs(t_w) >= 2.2
                    ew_m = np.abs(t_w) < 2.2
                else:
                    ph_m = np.ones(len(u_w), dtype=bool)
                    ew_m = np.zeros(len(u_w), dtype=bool)
                if int(ph_m.sum()) >= 8:
                    fitted_phase = _fit_span_sag(
                        u_w[ph_m], w_all[ph_m], L, len(default_deltas), h_max, allow_slope=True
                    )
                if has_earth and int(ew_m.sum()) >= 6:
                    # Earth wire sits near tower peak (delta ~ 0..3 m)
                    ew_fit = _fit_span_sag(u_w[ew_m], w_all[ew_m], L, 1, 6.0, allow_slope=True)
                    if ew_fit is not None and abs(ew_fit[1][0]) <= 3.0:
                        fitted_earth = ew_fit

        if fitted_phase is not None:
            sag_m, raw_deltas, slope_m, _rmse = fitted_phase
            deltas = _align_fitted_deltas(raw_deltas, default_deltas)
            phase_est = False
        else:
            sag_m = (0.03 if is_tower_span else 0.015) * L
            deltas = default_deltas
            slope_m = 0.0
            phase_est = True

        # Agree the dimensions before drawing either span. Measured drops
        # take precedence over estimates from the other side of a joint.
        wires = [(dx, tier, sag_m, phase_est) for dx, tier in phase_specs]
        for support, sign in ((s0, 1), (s1, -1)):
            if len(phase_specs) > len(support["layout"]):
                support["layout"] = phase_specs
            for tier, drop in enumerate(deltas):
                width = max(abs(dx) for dx, t in phase_specs if t == tier)
                support["tiers"].setdefault(tier, []).append((phase_est, drop + sign * slope_m / 2, width))
        if has_earth:
            sag = fitted_earth[0] if fitted_earth else (0.025 * L if phase_est else .85 * sag_m)
            wires.append((0, -1, sag, not fitted_earth))
        spans.append((s0, s1, L, lkind, wires, clearance))

    for info in support_info.values():
        arms = {}
        for tier in sorted({tier for _, tier in info["layout"]}):
            samples = info["tiers"][tier]
            measured = [d for est, d, w in samples if not est]
            drop = float(np.median(measured or [d for _, d, _ in samples]))
            drop = min(.6 * info["h"], max(.2, drop))
            arms[tier] = (info["top"] - drop, max(w for _, _, w in samples))
        info["arms"] = arms

    def attachments(s, wires):
        # Match common slots first. At a change from horizontal to stacked
        # phases, give the remaining wires distinct free slots.
        slots = [(np.sign(dx), tier) for dx, tier in s["layout"]]
        wanted = [(np.sign(dx), tier) for dx, tier, _, _ in wires]
        spare = [slot for slot in slots if slot not in wanted]
        for side, tier in wanted:
            if tier == -1:
                yield s["xy"], s["top"]
                continue
            if (side, tier) not in slots:
                side, tier = spare.pop(0)
            y, width = s["arms"][tier]
            yield s["xy"] + side * width * np.asarray(s["perp_bng"]), y

    cables = []
    for s0, s1, length, kind, wires, clearance in spans:
        us = np.linspace(0, 1, max(4, math.ceil(length / WIRE_STEP_M)) + 1)
        for (_, _, sag, est), (a, ya), (b, yb) in zip(wires, attachments(s0, wires), attachments(s1, wires)):
            chord = (1 - us) * ya + us * yb
            if est:
                u, y = _clear_estimated_wire(rc, frame, a, b, us, chord, sag, clearance)
                # A high terrain cell must not lift one side of a joint.
                if u[0] == 0:
                    y[0] = ya
                if u[-1] == 1:
                    y[-1] = yb
            else:
                u, y = us, chord - sag * 4 * us * (1 - us)
            xy = a + u[:, None] * (b - a)
            cables.append((kind, np.column_stack([xy, y]), est))

    towers = list(support_info.values())
    return (towers, shapely.STRtree([shapely.Point(t["xy"]) for t in towers]),
            cables, shapely.STRtree([shapely.LineString(p[:, :2]) for _, p, _ in cables]))


def _cut_power(fitted, frame, ground_at=None):
    towers, sites, cables, lines = fitted
    box = shapely.box(*frame.bounds)
    towers_out, cables_out = [], []
    x0, y0, x1, y1 = frame.bounds
    for i in sorted(sites.query(box)):
        t = towers[i]
        if not (x0 <= t["xy"][0] < x1 and y0 <= t["xy"][1] < y1):          # on the line between two squares: one of them has it
            continue
        x, z = cm(frame.to_local(*t["xy"]))
        ground = (ground_at or frame.ground_at)(x / 100, z / 100)
        if not np.isfinite(ground):
            continue
        y = cm(ground)
        h = cm(t["top"] - frame.ground_min) - y
        if h <= 0:
            continue
        rec = dict(k=t["kind"], x=x, z=z, y=y, h=h, a=round(t["angle"], 6))
        if t["est"] or not t["real"]:
            rec["est"] = 1
        if t["arms"]:
            rec["arms"] = [[cm(level - frame.ground_min) - y, cm(w)] for level, w in t["arms"].values()]
        towers_out.append(rec)
    for i in sorted(lines.query(box)):
        kind, pts, est = cables[i]
        x, z = frame.to_local(pts[:, 0], pts[:, 1])
        local = np.column_stack([x, pts[:, 2] - frame.ground_min, z])
        for chain in _clip_polyline_3d(local, frame.half):
            flat = cm(chain.ravel())
            if flat[:3] == flat[-3:]:
                continue
            rec = dict(k=kind, p=flat)
            if est:
                rec["est"] = 1
            cables_out.append(rec)
    if not towers_out and not cables_out:
        return None
    return {"towers": towers_out, "cables": cables_out}


def _build_power(rc, frame, points):
    network = _power_network(rc, [frame.bounds])
    return _cut_power(_fit_power(rc, network, lambda a, b: points, frame), frame)


# ---------------------------------------------------------------- barriers


def _sample_barrier_height(
    line: shapely.LineString,
    kind: str,
    tags: dict,
    ndsm: np.ndarray | None,
    vom: np.ndarray | None,
    bld_m: np.ndarray | None,
    x0: float,
    y1: float,
) -> float:
    h_lo, h_hi = BARRIER_CLAMP[kind]
    if ndsm is not None:
        H, W = ndsm.shape
        length = line.length
        n_samp = max(3, int(math.ceil(length)))
        dists = np.linspace(0.0, length, n_samp)
        pts = shapely.line_interpolate_point(line, dists)
        xs = shapely.get_x(pts)
        ys = shapely.get_y(pts)
        cols = np.clip(np.floor(xs - x0).astype(np.int64), 0, W - 1)
        rows = np.clip(np.floor(y1 - ys).astype(np.int64), 0, H - 1)

        # Evaluate valid non-tree, non-building nDSM values within 1 m (3x3 pixel window) at each sample
        vom_cut = 5.5 if kind == "hedge" else 2.5
        elev_vals: list[float] = []
        valid_steps = 0
        for ri, ci in zip(rows, cols):
            r0, r1 = max(0, int(ri) - 1), min(H, int(ri) + 2)
            c0, c1 = max(0, int(ci) - 1), min(W, int(ci) + 2)
            sub_nd = ndsm[r0:r1, c0:c1]
            ok = sub_nd != 255
            if bld_m is not None:
                ok &= ~bld_m[r0:r1, c0:c1]
            if vom is not None:
                sub_v = vom[r0:r1, c0:c1]
                ok &= ~((sub_v != 255) & (sub_v * 0.25 >= vom_cut))
            if not ok.any():
                continue
            valid_steps += 1
            # Peak non-tree height within 1 m of this point along the barrier
            h_loc = float(sub_nd[ok].max()) * 0.25
            if h_loc >= 0.4:
                elev_vals.append(h_loc)

        # Require enough along-line LiDAR hits so a thin wire fence isn't sized from 1 stray bush
        if len(elev_vals) >= max(3, int(math.ceil(0.25 * max(valid_steps, 1)))):
            med = float(np.median(elev_vals))
            return float(np.clip(med, h_lo, h_hi))

    tag_h = _parse_height_m(tags)
    if tag_h is not None:
        return float(np.clip(tag_h, h_lo, h_hi))
    return BARRIER_DEFAULT[kind]


def _build_barriers(rc: _RegionCache, frame: Frame) -> list[dict] | None:
    ov_b = rc.ov_barriers
    osm_b = rc.osm_barriers
    if (ov_b is None or ov_b.tree is None) and (osm_b is None or osm_b.tree is None):
        return None

    x0, y0, x1, y1 = frame.bounds
    size_i = int(round(frame.size_m))
    sq_box = shapely.box(x0, y0, x1, y1)

    candidates: list[tuple[shapely.LineString, str, dict]] = []
    ov_clipped: list[shapely.LineString] = []
    if ov_b is not None and ov_b.tree is not None:
        for idx in ov_b.tree.query(sq_box, predicate="intersects"):
            g = shapely.clip_by_rect(ov_b.geoms[idx], x0, y0, x1, y1)
            for ls in _extract_linestrings(g):
                if ls.length >= 2.0:
                    candidates.append((ls, ov_b.kinds[idx], ov_b.tags[idx]))
                    ov_clipped.append(ls)

    if osm_b is not None and osm_b.tree is not None:
        osm_hits = osm_b.tree.query(sq_box, predicate="intersects")
        ov_buf = shapely.union_all(ov_clipped).buffer(2.0) if ov_clipped and len(osm_hits) else None
        if ov_buf is not None:
            shapely.prepare(ov_buf)
        for idx in osm_hits:
            g = shapely.clip_by_rect(osm_b.geoms[idx], x0, y0, x1, y1)
            if ov_buf is not None and ov_buf.intersects(g):
                g = g.difference(ov_buf)
            for ls in _extract_linestrings(g):
                if ls.length >= 2.0:
                    candidates.append((ls, osm_b.kinds[idx], osm_b.tags[idx]))

    if not candidates:
        return None

    # Subtract building footprints
    bld_union = None
    if rc.buildings_tree is not None and rc.buildings_geoms is not None:
        b_idx = rc.buildings_tree.query(sq_box, predicate="intersects")
        if len(b_idx):
            bld_union = shapely.union_all(rc.buildings_geoms[b_idx])
            shapely.prepare(bld_union)

    # Load 1 m nDSM, VOM, and building raster for the square once
    ndsm = _read_1m_grid(rc.rasters["ndsm"], x0, y0, size_i, 255) if "ndsm" in rc.rasters else None
    vom = _read_1m_grid(rc.rasters["vom"], x0, y0, size_i, 255) if "vom" in rc.rasters else None
    bld_r = (_read_1m_grid(rc.rasters["bld"], x0, y0, size_i, 0) > 0) if "bld" in rc.rasters else None

    out: list[dict] = []
    for ls, kind, tags in candidates:
        geom = ls.difference(bld_union) if bld_union is not None and bld_union.intersects(ls) else ls
        for part in _extract_linestrings(geom):
            simp = part.simplify(0.3, preserve_topology=False)
            if simp.is_empty or simp.length < 2.0:
                continue
            coords = np.asarray(simp.coords, dtype=np.float64)
            if len(coords) < 2:
                continue
            h_m = _sample_barrier_height(simp, kind, tags, ndsm, vom, bld_r, x0, y1)
            lx, lz = frame.to_local(coords[:, 0], coords[:, 1])
            pts_2d = np.empty(len(lx) * 2, dtype=np.float64)
            pts_2d[0::2] = lx
            pts_2d[1::2] = lz
            encoded = _hazard_cm(np.r_[h_m, pts_2d], kind)
            if encoded is not None:
                out.append({"k": kind, "h": encoded[0], "p": encoded[1:]})

    return out if out else None


# ---------------------------------------------------------------- trees


def _load_canopy_base_grid(rc: _RegionCache, x0: float, y0: float, size_i: int) -> np.ndarray | None:
    """Stitch `canopy_base.tif` (float32 m, NaN nodata) for the square from 1..4 5 km OS tiles."""
    derived_dir = Path(os.environ.get("SPOTFINDER_LAZ_DERIVED") or DEFAULT_LAZ_DERIVED)
    if not derived_dir.is_dir():
        return None
    x1, y1 = x0 + size_i, y0 + size_i
    tiles = {
        bng_to_os_tile(x0, y0),
        bng_to_os_tile(x1 - 0.01, y0),
        bng_to_os_tile(x0, y1 - 0.01),
        bng_to_os_tile(x1 - 0.01, y1 - 0.01),
    }
    out = np.full((size_i, size_i), np.nan, dtype=np.float32)
    any_found = False
    for tid in sorted(tiles):
        ds = rc.canopy_base_ds(derived_dir, tid)
        if ds is None:
            continue
        any_found = True
        col_off = int(round((x0 - ds.bounds.left) / ds.res[0]))
        row_off = int(round((ds.bounds.top - y1) / ds.res[1]))
        part = _read_window(ds, Window(col_off, row_off, size_i, size_i), np.nan)
        fill = np.isnan(out) & np.isfinite(part)
        if fill.any():
            out[fill] = part[fill]
    return out if any_found else None


def _thin_trees_to_cap(
    trees: list[list],
    max_trees: int,
    dist_closed: np.ndarray,
) -> list[list]:
    """Thin interior trees down to `max_trees`, keeping standalone/edge trees and growing neighbours."""
    H, W = dist_closed.shape
    n = len(trees)
    coords = np.array([[t[0], t[1]] for t in trees], dtype=np.float64)
    rads = np.array([t[3] for t in trees], dtype=np.float64)

    kd_all = cKDTree(coords)
    d2, _ = kd_all.query(coords, k=min(2, n))
    nn_dist = d2[:, 1] if n > 1 else np.full(n, np.inf)
    r_idx = np.clip(np.floor(coords[:, 0]).astype(np.int64), 0, H - 1)
    c_idx = np.clip(np.floor(coords[:, 1]).astype(np.int64), 0, W - 1)
    d_cl = dist_closed[r_idx, c_idx]
    # Keep every tree that stands alone or sits on the canopy edge
    protected = (d_cl <= 2.5) | (nn_dist > rads + 4.0)

    n_drop = n - max_trees
    keep = np.ones(n, dtype=bool)
    dropped: list[int] = []

    # Deterministic spatial hash to break equal-radius ties uniformly across the square
    shash = ((r_idx * 73856093) ^ (c_idx * 19349663)) & 0xFFFF

    # Spatially-inhibited multi-pass thinning of interior trees so drops never cluster into a hole
    interior_pool = np.flatnonzero(~protected)
    if len(interior_pool) > 0 and n_drop > 0:
        # Sort by rounded radius ascending, then spatial hash
        sort_key = np.lexsort((shash[interior_pool], np.round(rads[interior_pool] * 2.0)))
        interior_order = interior_pool[sort_key]
        # Build neighbor lists within max inhibition radius once
        inhibit_r = max(3.5, float(np.median(rads[interior_pool])) * 1.8)
        for factor in (1.0, 0.7, 0.4, 0.0):
            if len(dropped) >= n_drop:
                break
            rad_lim = inhibit_r * factor
            blocked = np.zeros(n, dtype=bool)
            for idx in interior_order:
                if len(dropped) >= n_drop:
                    break
                if not keep[idx] or blocked[idx]:
                    continue
                keep[idx] = False
                dropped.append(int(idx))
                if rad_lim > 0.0:
                    nbs = kd_all.query_ball_point(coords[idx], rad_lim)
                    blocked[nbs] = True

    # Only if interior trees alone were not enough, thin smallest protected trees last
    if len(dropped) < n_drop:
        edge_pool = np.flatnonzero(keep & protected)
        sort_key = np.lexsort((shash[edge_pool], np.round(rads[edge_pool] * 2.0)))
        for idx in edge_pool[sort_key]:
            if len(dropped) >= n_drop:
                break
            keep[idx] = False
            dropped.append(int(idx))

    surv_idx = np.flatnonzero(keep)
    if len(surv_idx) == 0:
        return []

    surv_kd = cKDTree(coords[surv_idx])
    k_nb = min(3, len(surv_idx))
    drop_arr = np.array(dropped, dtype=np.int64)
    dists_nb, locs_nb = surv_kd.query(coords[drop_arr], k=k_nb)
    if k_nb == 1:
        dists_nb = dists_nb[:, None]
        locs_nb = locs_nb[:, None]

    for row_i, di in enumerate(drop_arr):
        r_drop = rads[di]
        for j in range(k_nb):
            si = surv_idx[int(locs_nb[row_i, j])]
            dj = float(dists_nb[row_i, j])
            if dj > 12.0:
                continue
            d_cap = float(d_cl[si]) + 0.5 if not protected[si] else rads[si] + 0.35
            need = min(TREE_MAX_R, max(rads[si], min(dj + 0.55 * r_drop, math.hypot(rads[si], 0.85 * r_drop))))
            rads[si] = min(TREE_MAX_R, max(rads[si], min(need, max(rads[si], d_cap))))

    out = []
    for si in surv_idx:
        t = list(trees[si])
        t[3] = float(rads[si])
        out.append(t)
    return out


def _dilate_labels(src: np.ndarray, use8: bool) -> np.ndarray:
    """Fast 4- or 8-connected label propagation using vectorized NumPy max shifts."""
    out = src.copy()
    np.maximum(out[1:, :], src[:-1, :], out=out[1:, :])
    np.maximum(out[:-1, :], src[1:, :], out=out[:-1, :])
    np.maximum(out[:, 1:], src[:, :-1], out=out[:, 1:])
    np.maximum(out[:, :-1], src[:, 1:], out=out[:, :-1])
    if use8:
        np.maximum(out[1:, 1:], src[:-1, :-1], out=out[1:, 1:])
        np.maximum(out[1:, :-1], src[:-1, 1:], out=out[1:, :-1])
        np.maximum(out[:-1, 1:], src[1:, :-1], out=out[:-1, 1:])
        np.maximum(out[:-1, :-1], src[1:, 1:], out=out[:-1, :-1])
    return out


def _marker_watershed(sm: np.ndarray, markers: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Geodesic level-set marker watershed (Meyer flooding) with scipy/numpy (no skimage).

    Floods downward in 1.5 m height slices from `markers` inside `mask`, breaking equal-height
    ties by alternating 4-/8-connected BFS distance rather than marker height or ID.
    """
    H, W = mask.shape
    rows_m, cols_m = np.nonzero(mask)
    if len(rows_m) == 0:
        return np.zeros((H, W), dtype=np.int32)
    mr0, mr1 = int(rows_m.min()), int(rows_m.max()) + 1
    mc0, mc1 = int(cols_m.min()), int(cols_m.max()) + 1

    sub_mask = mask[mr0:mr1, mc0:mc1]
    sub_sm = sm[mr0:mr1, mc0:mc1]
    q = np.where(sub_mask, np.maximum(0, np.floor(sub_sm / 1.5).astype(np.int32)), -1)
    levels = np.unique(q[sub_mask])[::-1]
    lab = markers[mr0:mr1, mc0:mc1].astype(np.int32, copy=True)
    sh, sw = lab.shape
    step = 0
    for lvl in levels:
        elig = sub_mask & (q >= lvl)
        while True:
            unlab = elig & (lab == 0)
            ur = np.flatnonzero(unlab.any(axis=1))
            if not len(ur):
                break
            uc = np.flatnonzero(unlab.any(axis=0))
            r0 = max(0, int(ur[0]) - 1)
            r1 = min(sh, int(ur[-1]) + 2)
            c0 = max(0, int(uc[0]) - 1)
            c1 = min(sw, int(uc[-1]) + 2)
            el_b = elig[r0:r1, c0:c1]
            lb_b = lab[r0:r1, c0:c1]
            src = np.where(el_b, lb_b, 0)
            prop = _dilate_labels(src, use8=(step & 1) == 1)
            fill = unlab[r0:r1, c0:c1] & (prop > 0)
            if not fill.any():
                break
            lb_b[fill] = prop[fill]
            step += 1

    out = np.zeros((H, W), dtype=np.int32)
    out[mr0:mr1, mc0:mc1] = np.where(sub_mask, lab, 0)
    return out


def _build_trees(rc: _RegionCache, frame: Frame, extra: np.ndarray | None = None) -> list[int] | None:
    x0, y0, x1, y1 = frame.bounds
    size_i = int(round(frame.size_m))
    H = W = size_i

    # Canopy source: VOM -> CHM -> preview cls==4
    canopy = np.zeros((H, W), dtype=np.float32)
    valid = np.zeros((H, W), dtype=bool)
    if "vom" in rc.rasters:
        v = _read_1m_grid(rc.rasters["vom"], x0, y0, size_i, 255)
        v_ok = v != 255
        if v_ok.any():
            canopy[v_ok] = v[v_ok].astype(np.float32) * 0.25
            valid |= v_ok
    if not valid.all() and "chm" in rc.rasters:
        ch = _read_1m_grid(rc.rasters["chm"], x0, y0, size_i, 0).astype(np.float32)
        fill = ~valid
        canopy[fill] = ch[fill]
        valid |= True
    if not valid.all():
        # Upsample preview cls==4 height grid to 1 m
        rep = max(1, int(round(frame.res)))
        prev_h = np.where(frame.cls == 4, frame.height, 0.0).astype(np.float32)
        up = np.repeat(np.repeat(prev_h, rep, axis=0), rep, axis=1)[:H, :W]
        fill = ~valid
        canopy[fill] = up[fill]

    if extra is not None:   # trees the laser saw and the vegetation model doesn't have (laserfill.py)
        canopy = np.where(canopy >= TREE_MIN_H, canopy, np.maximum(canopy, extra))

    mask = canopy >= TREE_MIN_H
    if not mask.any():
        return None
    can_area = int(mask.sum())

    # Exclusion mask: no tree centre on building, water, or road centre
    forbidden = np.zeros((H, W), dtype=bool)
    if "bld" in rc.rasters:
        forbidden |= _read_1m_grid(rc.rasters["bld"], x0, y0, size_i, 0) > 0
    if "water" in rc.rasters:
        forbidden |= _read_1m_grid(rc.rasters["water"], x0, y0, size_i, 0) > 0
    if "ways" in rc.rasters:
        forbidden |= _read_1m_grid(rc.rasters["ways"], x0, y0, size_i, 0) == 1
    if not ("bld" in rc.rasters and "water" in rc.rasters and "ways" in rc.rasters):
        rep = max(1, int(round(frame.res)))
        prev_forb = np.isin(frame.cls, (1, 2, 5))
        forbidden |= np.repeat(np.repeat(prev_forb, rep, axis=0), rep, axis=1)[:H, :W]

    # 1. Light Gaussian smoothing
    sm = ndimage.gaussian_filter(np.where(mask, canopy, 0.0), sigma=0.9)

    # 2. Local maxima with height-dependent circular window
    req_r = np.clip(np.floor(1.5 + 0.14 * canopy).astype(np.int32), 2, 5)
    is_max = np.zeros((H, W), dtype=bool)
    for r, fp in _MAX_FOOTPRINTS.items():
        eligible = mask & (req_r == r) & (sm >= 1.2)
        if eligible.any():
            mf = ndimage.maximum_filter(sm, footprint=fp, mode="constant", cval=0.0)
            is_max |= eligible & (sm >= mf - 1e-5)

    plab, n_p = ndimage.label(is_max, structure=np.ones((3, 3), int))
    markers = np.zeros((H, W), dtype=np.int32)
    next_id = 1
    if n_p > 0:
        pr, pc = np.nonzero(plab)
        pids = plab[pr, pc]
        order = np.argsort(pids, kind="mergesort")
        pr, pc, pids = pr[order], pc[order], pids[order]
        starts = np.searchsorted(pids, np.arange(1, n_p + 2))
        for p_idx in range(n_p):
            s0, s1 = int(starts[p_idx]), int(starts[p_idx + 1])
            if s1 <= s0:
                continue
            if s1 - s0 == 1:
                ri, ci = int(pr[s0]), int(pc[s0])
            else:
                r_abs, c_abs = pr[s0:s1], pc[s0:s1]
                vals = canopy[r_abs, c_abs]
                vmax = vals.max()
                best = np.flatnonzero(vals == vmax)
                if len(best) > 1:
                    rm, cm_ = float(r_abs[best].mean()), float(c_abs[best].mean())
                    k = best[int(np.argmin((r_abs[best] - rm) ** 2 + (c_abs[best] - cm_) ** 2))]
                else:
                    k = int(best[0])
                ri, ci = int(r_abs[k]), int(c_abs[k])
            markers[ri, ci] = next_id
            next_id += 1

    # Seed any disconnected canopy component missed by the height-dependent maxima
    comp, n_comp = ndimage.label(mask, structure=np.ones((3, 3), int))
    if n_comp > 0:
        has_seed = np.zeros(n_comp + 1, dtype=bool)
        has_seed[comp[markers > 0]] = True
        missing_ids = np.flatnonzero(~has_seed[1:]) + 1
        if len(missing_ids):
            c_objs = ndimage.find_objects(comp)
            for cid in missing_ids:
                sl = c_objs[cid - 1]
                sub = comp[sl] == cid
                rr, cc = np.nonzero(sub)
                r_abs, c_abs = rr + sl[0].start, cc + sl[1].start
                k = int(np.argmax(canopy[r_abs, c_abs]))
                markers[int(r_abs[k]), int(c_abs[k])] = next_id
                next_id += 1

    if next_id == 1:
        return None

    # 3. Marker watershed via scipy.ndimage level-set flooding (no skimage)
    labels = _marker_watershed(sm, markers, mask)

    closed_mask = ndimage.binary_closing(mask, structure=np.ones((3, 3), bool))
    dist_closed = ndimage.distance_transform_edt(closed_mask)
    dist_raw = ndimage.distance_transform_edt(mask)

    cb_grid = _load_canopy_base_grid(rc, x0, y0, size_i)

    # 4. Extract crown disks from watershed basins (single vectorized grouping pass)
    trees: list[list] = []  # [rc, cc, h_m, r_m, c_m, r_eq]
    covered = np.zeros((H, W), dtype=bool)
    spill_px = 0
    max_spill_px = int(0.125 * can_area)

    lr, lc = np.nonzero(labels > 0)
    if len(lr) == 0:
        return None
    lids = labels[lr, lc]
    order = np.argsort(lids, kind="mergesort")
    lr, lc, lids = lr[order], lc[order], lids[order]
    n_lab = int(lids[-1])
    starts = np.searchsorted(lids, np.arange(1, n_lab + 2))

    for tid_idx in range(n_lab):
        s0, s1 = int(starts[tid_idx]), int(starts[tid_idx + 1])
        area = s1 - s0
        if area < 1:
            continue
        r_abs = lr[s0:s1]
        c_abs = lc[s0:s1]
        h_tree = float(canopy[r_abs, c_abs].max())
        if h_tree < TREE_MIN_H:
            continue

        rc_f = float(r_abs.mean()) + 0.5
        cc_f = float(c_abs.mean()) + 0.5
        ri = min(max(int(rc_f), 0), H - 1)
        ci = min(max(int(cc_f), 0), W - 1)
        if forbidden[ri, ci] or not mask[ri, ci]:
            ok = ~forbidden[r_abs, c_abs]
            if not ok.any():
                continue
            r_ok, c_ok = r_abs[ok], c_abs[ok]
            k = int(np.argmin((r_ok + 0.5 - rc_f) ** 2 + (c_ok + 0.5 - cc_f) ** 2))
            ri, ci = int(r_ok[k]), int(c_ok[k])
            rc_f, cc_f = ri + 0.5, ci + 0.5

        r_eq = min(max(math.sqrt(area / math.pi), TREE_MIN_R), TREE_MAX_R)
        d_cl = float(dist_closed[ri, ci])
        if d_cl > max(r_eq + 0.5, 3.0):
            rad = min(max(min(r_eq * 1.18, d_cl + 0.25), TREE_MIN_R), TREE_MAX_R)
        else:
            rad = r_eq
            y0_w, y1_w, x0_w, x1_w, d_w = _disk_window(H, W, ri, ci, rad)
            if d_w is not None:
                tot = int(d_w.sum())
                if tot > 0 and int((d_w & mask[y0_w:y1_w, x0_w:x1_w]).sum()) / tot < 0.74 and rad > TREE_MIN_R:
                    for mult in (0.85, 0.72, 0.58):
                        r_try = max(TREE_MIN_R, rad * mult)
                        y0_w, y1_w, x0_w, x1_w, d_w = _disk_window(H, W, ri, ci, r_try)
                        rad = r_try
                        if d_w is not None:
                            tot_t = int(d_w.sum())
                            if tot_t > 0 and int((d_w & mask[y0_w:y1_w, x0_w:x1_w]).sum()) / tot_t >= 0.76:
                                break

        # Crown underside from canopy_base.tif (25th percentile to resist single-return upper-crown hits)
        c_m = 0.35 * h_tree
        if cb_grid is not None:
            cb_vals = cb_grid[r_abs, c_abs]
            cb_ok = cb_vals[np.isfinite(cb_vals)]
            n_cb = len(cb_ok)
            if n_cb:
                cb_ok.sort()
                c_m = float(cb_ok[n_cb // 4])
        c_m = min(max(c_m, 0.5), 0.85 * h_tree)

        y0_w, y1_w, x0_w, x1_w, d_w = _disk_window(H, W, ri, ci, rad)
        if d_w is not None:
            spill_px += int((d_w & ~mask[y0_w:y1_w, x0_w:x1_w] & ~covered[y0_w:y1_w, x0_w:x1_w]).sum())
            covered[y0_w:y1_w, x0_w:x1_w] |= d_w
        trees.append([rc_f, cc_f, h_tree, rad, c_m, r_eq])

    if not trees:
        return None

    # 5. Gentle radius nudge into adjacent uncovered canopy (respecting spill budget)
    cov_px = int((covered & mask).sum())
    for step in (0.5, 0.5, 0.5):
        if cov_px / can_area >= 0.91:
            break
        for t in trees:
            if t[3] >= min(TREE_MAX_R, t[5] * 1.45 + 1.0):
                continue
            r_try = min(TREE_MAX_R, t[3] + step)
            ri = min(max(int(t[0]), 0), H - 1)
            ci = min(max(int(t[1]), 0), W - 1)
            y0_w, y1_w, x0_w, x1_w, d_w = _disk_window(H, W, ri, ci, r_try)
            if d_w is None:
                continue
            sub_m = mask[y0_w:y1_w, x0_w:x1_w]
            sub_u = ~covered[y0_w:y1_w, x0_w:x1_w]
            new_in = int((d_w & sub_m & sub_u).sum())
            new_out = int((d_w & ~sub_m & sub_u).sum())
            if new_in >= 2 and (new_out == 0 or (new_in >= 2.5 * new_out and spill_px + new_out <= max_spill_px)):
                t[3] = r_try
                covered[y0_w:y1_w, x0_w:x1_w] |= d_w
                cov_px += new_in
                spill_px += new_out

    # 6. Gap-fill remaining uncovered canopy patches >= 4 m^2 (prevent fly-through gaps in woods)
    for _ in range(2):
        if cov_px / can_area >= 0.90:
            break
        uncov = mask & ~covered
        ulab, nu = ndimage.label(uncov)
        if nu == 0:
            break
        added = 0
        patches = []
        for uid, sl in enumerate(ndimage.find_objects(ulab), 1):
            sub = ulab[sl] == uid
            area = int(sub.sum())
            if area >= 4:
                patches.append((area, sl, sub))
        patches.sort(key=lambda p: p[0], reverse=True)
        for area, sl, sub in patches:
            rr, cc = np.nonzero(sub)
            r_abs, c_abs = rr + sl[0].start, cc + sl[1].start
            ok = ~forbidden[r_abs, c_abs]
            if not ok.any():
                continue
            ok_idx = np.flatnonzero(ok)
            u_dist = ndimage.distance_transform_edt(sub)
            score = u_dist[rr[ok_idx], cc[ok_idx]] + 0.3 * dist_closed[r_abs[ok_idx], c_abs[ok_idx]]
            k = ok_idx[int(np.argmax(score))]
            ri, ci = int(r_abs[k]), int(c_abs[k])
            d_r = float(dist_raw[ri, ci])
            r_base = min(max(max(math.sqrt(area / math.pi), d_r), TREE_MIN_R), TREE_MAX_R)
            chosen = None
            for r_try in (r_base, max(TREE_MIN_R, 0.75 * r_base), max(TREE_MIN_R, d_r), TREE_MIN_R):
                y0_w, y1_w, x0_w, x1_w, d_w = _disk_window(H, W, ri, ci, r_try)
                if d_w is None:
                    continue
                sub_m = mask[y0_w:y1_w, x0_w:x1_w]
                sub_u = ~covered[y0_w:y1_w, x0_w:x1_w]
                new_in = int((d_w & sub_m & sub_u).sum())
                new_out = int((d_w & ~sub_m & sub_u).sum())
                if new_in >= 2 and (new_out == 0 or (new_in >= 2.5 * new_out and spill_px + new_out <= max_spill_px)):
                    chosen = (r_try, y0_w, y1_w, x0_w, x1_w, d_w, new_in, new_out)
                    break
            if chosen is None:
                continue
            r_try, y0_w, y1_w, x0_w, x1_w, d_w, new_in, new_out = chosen
            h_fill = float(canopy[r_abs, c_abs].max())
            c_fill = 0.35 * h_fill
            if cb_grid is not None:
                cb_vals = cb_grid[r_abs, c_abs]
                cb_ok = cb_vals[np.isfinite(cb_vals)]
                n_cb = len(cb_ok)
                if n_cb:
                    cb_ok.sort()
                    c_fill = float(cb_ok[n_cb // 4])
            c_fill = min(max(c_fill, 0.5), 0.85 * h_fill)
            covered[y0_w:y1_w, x0_w:x1_w] |= d_w
            cov_px += new_in
            spill_px += new_out
            trees.append([ri + 0.5, ci + 0.5, h_fill, r_try, c_fill, r_try])
            added += 1
        if added == 0:
            break

    # 7. Cap at MAX_TREES by thinning interior while keeping edge/standalone trees & coverage
    if len(trees) > MAX_TREES:
        trees = _thin_trees_to_cap(trees, MAX_TREES, dist_closed)

    if not trees:
        return None

    # Pack flat [x, z, h, r, c, ...] in whole centimetres.
    # Pixel (rc, cc) -> BNG (x0 + cc, y1 - rc) -> local (cc - half, rc - half)
    half = frame.half
    packed = np.asarray(trees, dtype=np.float64)[:, [1, 0, 2, 3, 4]]
    packed[:, :2] -= half
    try:
        return cm(packed.ravel())
    except ValueError:
        out = []
        for row in packed:
            encoded = _hazard_cm(row, "tree")
            if encoded is not None:
                out.extend(encoded)
        return out or None


# ---------------------------------------------------------------- poles


def _build_poles(rc: _RegionCache, frame: Frame, points: dict | None) -> list[dict] | None:
    pl = rc.poles
    if pl is None or pl.tree is None:
        return None

    x0, y0, x1, y1 = frame.bounds
    sq_box = shapely.box(x0, y0, x1, y1)
    idx = pl.tree.query(sq_box, predicate="intersects")
    if not len(idx):
        return None

    out: list[dict] = []
    for i in idx:
        sx, sy = float(pl.coords[i, 0]), float(pl.coords[i, 1])
        if not (x0 <= sx <= x1 and y0 <= sy <= y1):
            continue
        kind = pl.kinds[i]
        tags = pl.tags[i]
        default_h, h_lo, h_hi, search_r = POLE_DEFAULTS[kind]
        tag_h = _parse_height_m(tags)

        h_meas = None
        # 1. Raw points if supplied
        if points is not None:
            px, py, pz, pc = _slice_points_x(points, sx - search_r, sx + search_r)
            if len(px):
                m = np.abs(py - sy) <= search_r
                if m.any():
                    d2 = (px[m] - sx) ** 2 + (py[m] - sy) ** 2
                    # For lamps, exclude class 5 (trees) to avoid picking up overhanging branches
                    valid_cls = np.isin(pc[m], (0, 1, 6)) if kind == "lamp" else np.isin(pc[m], (0, 1, 5, 6))
                    m2 = (d2 <= search_r * search_r) & valid_cls
                    if m2.any():
                        g_asl = float(_sample_dtm_asl(rc, np.array([sx]), np.array([sy]), frame=frame)[0])
                        top = float((pz[m][m2] - g_asl).max())
                        if h_lo <= top <= h_hi:
                            h_meas = top

        # 2. Region 1 m nDSM
        if h_meas is None:
            nd_h = _sample_ndsm_max(rc, sx, sy, search_r, exclude_vom=(kind == "lamp"))
            if nd_h is not None and h_lo <= nd_h <= h_hi:
                h_meas = nd_h

        if h_meas is None and tag_h is None:
            h_final = default_h
        else:
            h_final = max(h_meas or 0, tag_h or 0)
        lx, lz = frame.to_local(sx, sy)
        encoded = _hazard_cm([lx, lz, h_final], kind)
        if encoded is not None:
            x_cm, z_cm, height_cm = encoded
            out.append({"k": kind, "x": x_cm, "z": z_cm, "h": height_cm})

    return out if out else None


def _spikes_to_masts(trees: list[int], poles: list[dict] | None, towers: list[dict]) -> tuple[list[int], list[dict]]:
    """Very tall, very thin "trees" are masts or chimneys the survey labelled vegetation: move them to the poles.

    One mast per clump, at its tallest point, unless a mapped pole or pylon already stands there."""
    t = np.asarray(trees, dtype="int64").reshape(-1, 5)
    spike = (t[:, 2] >= 3000) & (t[:, 3] * 25 < t[:, 2])
    poles = list(poles or [])
    if not spike.any():
        return trees, poles
    known = [p for p in poles if p["k"] != "lamp"]  # a lamp post next to a mast isn't the mast
    taken = [(p["x"], p["z"]) for p in known + towers]
    for x, z, h, _, _ in sorted(t[spike].tolist(), key=lambda r: -r[2]):
        near = [i for i, (a, b) in enumerate(taken) if math.hypot(a - x, b - z) < SPIKE_MERGE_CM]
        if not near:
            poles.append({"k": "mast", "x": x, "z": z, "h": h})
            taken.append((x, z))
        else:
            # a mapped mast whose height was only a guess must not end up shorter than what the laser hit
            for i in near:
                if i < len(known):
                    known[i]["h"] = max(known[i]["h"], h)
    return t[~spike].ravel().tolist(), poles


# ---------------------------------------------------------------- entry point


def pylons_are_not_trees(trees: list[int], towers: list[dict]) -> list[int]:
    """The laser's hits on a big lattice pylon look like a crown: a "tree" inside its legs and over half as tall is the pylon."""
    big = [t for t in towers if t.get("h", 0) >= 2000]
    if not big or not trees:
        return trees
    T = np.asarray(trees).reshape(-1, 5)
    bad = np.zeros(len(T), bool)
    for t in big:
        bad |= (np.hypot(T[:, 0] - t["x"], T[:, 1] - t["z"]) < 650) & (T[:, 2] > max(1500, 0.5 * t["h"]))
    return T[~bad].ravel().tolist()


def build(region: Region, frame: Frame, points: dict | None = None, canopy: np.ndarray | None = None) -> dict:
    """Build 3D scene hazards for one spot square.

    Returns a dict with any non-empty subset of keys: "power", "bar", "trees", "poles".
    """
    rc = _load_region_cache(region)
    pts_idx = _index_points(points)
    out: dict = {}

    power = _build_power(rc, frame, points=pts_idx)
    if power:
        out["power"] = power

    bar = _build_barriers(rc, frame)
    if bar:
        out["bar"] = bar

    trees = _build_trees(rc, frame, canopy)
    poles = _build_poles(rc, frame, points=pts_idx)
    if trees:
        trees, poles = _spikes_to_masts(trees, poles, (power or {}).get("towers", []))
        trees = pylons_are_not_trees(trees, (power or {}).get("towers", []))
    if trees:
        out["trees"] = trees
    if poles:
        out["poles"] = poles

    return out
