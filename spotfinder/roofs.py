"""Fit real 3D roofs from LiDAR point clouds to Overture building footprints (docs/scene3d-contract.md).

Pure geometry and fitting functions: points + footprint + Frame in, scene3d "b" dict(s) out.
"""

from __future__ import annotations

import hashlib
import math
import re
from dataclasses import dataclass
from typing import Callable, Iterable

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio.features
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
from rasterio.transform import from_origin
from scipy.fft import irfft2, next_fast_len, rfft2
from scipy.ndimage import distance_transform_edt, label as cc_label
from scipy.spatial import Delaunay, cKDTree
from shapely.geometry import MultiPolygon, Polygon, box
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

from .laz_points import PointCloud, PointCloudIndex
from .rasterize import CLASS_HEIGHT
from .scene_frame import Frame

MIN_POINTS = 8
MIN_C6_POINTS = 4
MIN_C6_SHARE = 0.25
FLAT_SLOPE_DEG = 4.0
MAX_SLOPE_DEG = 65.0
COMPLEX_RMSE_M = 1.0
MAX_COMPLEX_TRIS = 1500
MIN_PART_AREA_M2 = 1.5

_RUIN_NAME_RE = re.compile(r"\b(ruin|ruins|derelict|abandoned|disused)\b", re.I)
_STONE_NAME_RE = re.compile(
    r"\b(church|chapel|castle|cathedral|abbey|priory|monastery|kirk|holy trinity|fort|keep|minster)\b",
    re.I,
)
_GLASS_NAME_RE = re.compile(r"\b(tower|plaza|exchange|centre|center|point|quayside)\b", re.I)

_RUIN_CLASSES = {"ruins", "ruin", "abandoned", "derelict"}
_STONE_CLASSES = {
    "church", "cathedral", "chapel", "castle", "abbey", "priory", "monastery",
    "fort", "keep", "mosque", "synagogue", "temple", "shrine",
}
_METAL_CLASSES = {
    "industrial", "warehouse", "hangar", "factory", "manufacture", "barn",
    "farm_auxiliary", "cowshed", "storage_tank", "silo", "shed", "carport",
    "roof", "static_caravan", "service", "transformer_tower",
}
_TALL_CLASSES = {"apartments", "dormitory", "office", "commercial", "hotel", "hospital", "university"}
_GLASS_CLASSES = {"office", "commercial", "hotel"}
_HOUSE_CLASSES = {
    "house", "detached", "semidetached_house", "terrace", "residential", "bungalow",
    "garage", "garages", "farm", "stable", "school", "college", "pub", "retail",
}


@dataclass(frozen=True)
class Plane:
    """Roof plane z(x, y) = a*(x - x0) + b*(y - y0) + c in BNG metres (z is m above sea level)."""

    a: float
    b: float
    c: float
    x0: float
    y0: float

    def eval(self, x: np.ndarray | float, y: np.ndarray | float) -> np.ndarray:
        return self.a * (np.asarray(x, dtype=np.float64) - self.x0) + self.b * (
            np.asarray(y, dtype=np.float64) - self.y0
        ) + self.c

    @property
    def slope_rad(self) -> float:
        return math.atan(math.hypot(self.a, self.b))

    @property
    def slope_deg(self) -> float:
        return math.degrees(self.slope_rad)


@dataclass
class RoofCandidate:
    roof_type: str       # flat | shed | gable | hip
    wings: list[list[Plane]]  # z(x, y) = max_w min_p p.eval(x, y)
    k_params: int
    rmse: float
    inlier_rmse: float

    def eval(self, x: np.ndarray, y: np.ndarray) -> np.ndarray:
        out = None
        for planes in self.wings:
            z_w = planes[0].eval(x, y)
            for p in planes[1:]:
                z_w = np.minimum(z_w, p.eval(x, y))
            out = z_w if out is None else np.maximum(out, z_w)
        return out


# ------------------------------------------------------------------ material & height estimates


def estimate_building_height(
    poly: Polygon,
    cls: str = "",
    height: float | None = None,
    num_floors: float | None = None,
) -> float:
    """Exact same height estimate as `buildings3d` / `rasterize.building_heights`."""
    h = float(height) if height is not None and not pd.isna(height) else np.nan
    fl = float(num_floors) if num_floors is not None and not pd.isna(num_floors) else np.nan
    if np.isfinite(h) and h > 0:
        est = h
    elif np.isfinite(fl) and fl > 0:
        est = fl * 3.0 + 1.5
    elif cls in CLASS_HEIGHT:
        est = float(CLASS_HEIGHT[cls])
    else:
        area = poly.area
        est = 3.0 if area < 30.0 else (11.0 if area > 3000.0 else 7.0)
    return float(np.clip(est, 2.0, 200.0))


def classify_material(
    cls: str,
    name: str = "",
    area_m2: float = 100.0,
    height_m: float = 7.0,
    num_floors: float | None = None,
    is_ruin: bool = False,
    subtype: str = "",
) -> str:
    """Classify building material from class/name/size only."""
    c = (cls or "").strip().lower()
    st = (subtype or "").strip().lower()
    nm = (name or "").strip()
    fl = float(num_floors) if num_floors is not None and not pd.isna(num_floors) else 0.0

    if is_ruin or c in _RUIN_CLASSES or (nm and _RUIN_NAME_RE.search(nm)):
        return "ruin"
    if c in _STONE_CLASSES or st == "religious" or (nm and _STONE_NAME_RE.search(nm)):
        return "stone"
    if c in _METAL_CLASSES or st == "industrial":
        return "metal"
    if (c in _TALL_CLASSES or st in {"commercial", "medical"}) and (fl > 6 or height_m > 21.0):
        if c in _GLASS_CLASSES or (nm and _GLASS_NAME_RE.search(nm)):
            return "glass"
        return "concrete"
    if c in _HOUSE_CLASSES or st == "residential":
        return "brick"
    if area_m2 <= 250.0 and height_m <= 12.0:
        return "brick"
    if area_m2 <= 1000.0 and height_m <= 18.0:
        return "render"
    return "concrete"


# ------------------------------------------------------------------ registration shift


def estimate_registration_shift(
    footprints: Iterable[Polygon | MultiPolygon],
    points: PointCloud,
    *,
    max_shift: float = 2.5,
    res: float = 0.25,
) -> tuple[float, float]:
    """Estimate `(dx, dy)` metres that LiDAR points are shifted relative to footprints.

    Applying the shift to points lookup uses `x_adj = x - dx`, `y_adj = y - dy` so the
    published building outline stays at the footprint coordinates.
    """
    polys = []
    for g in footprints:
        if g is None or g.is_empty:
            continue
        for part in shapely.get_parts(g):
            if isinstance(part, Polygon) and not part.is_empty and part.area >= 4.0:
                polys.append(part)
    if not polys or len(points) == 0:
        return (0.0, 0.0)

    is_c6 = points.cls == 6
    n_c6 = int(is_c6.sum())
    if n_c6 < 10:
        return (0.0, 0.0)

    bounds = np.array([p.bounds for p in polys], dtype=np.float64)
    pad = max_shift + 2.0
    gx0 = float(bounds[:, 0].min()) - pad
    gy0 = float(bounds[:, 1].min()) - pad
    gx1 = float(bounds[:, 2].max()) + pad
    gy1 = float(bounds[:, 3].max()) + pad

    w = int(math.ceil((gx1 - gx0) / res))
    h = int(math.ceil((gy1 - gy0) / res))
    if w < 4 or h < 4:
        return (0.0, 0.0)
    # Keep grid reasonable if footprints span a large area
    if w * h > 3_000_000:
        res = max(res, math.sqrt((gx1 - gx0) * (gy1 - gy0) / 2_000_000))
        w = int(math.ceil((gx1 - gx0) / res))
        h = int(math.ceil((gy1 - gy0) / res))

    # Filter points to grid bounds
    in_g = (points.x >= gx0) & (points.x < gx0 + w * res) & (points.y >= gy0) & (points.y < gy0 + h * res)
    m6 = in_g & is_c6
    if int(m6.sum()) < 10:
        return (0.0, 0.0)

    # Rasterize footprints with row 0 = gy0 (positive y up) using negative-e transform?
    # Simpler: standard north-up transform from_origin(gx0, gy0 + h*res, res, res) then flipud so row increases with +y!
    gy1_exact = gy0 + h * res
    tr = from_origin(gx0, gy1_exact, res, res)
    fp_north_up = rasterio.features.rasterize(
        ((p, 1) for p in polys), out_shape=(h, w), transform=tr, fill=0, dtype=np.uint8
    )
    F = fp_north_up[::-1].astype(np.float32)

    P = np.zeros((h, w), dtype=np.float32)
    ix6 = np.clip(np.floor((points.x[m6] - gx0) / res).astype(np.int32), 0, w - 1)
    iy6 = np.clip(np.floor((points.y[m6] - gy0) / res).astype(np.int32), 0, h - 1)
    P[iy6, ix6] = 1.0  # binary cell presence so flightline density strips cannot pull huge roofs

    # Ground points (class 2) penalize placing footprints on open ground
    m2 = in_g & (points.cls == 2)
    if m2.any():
        G = np.zeros((h, w), dtype=np.float32)
        ix2 = np.clip(np.floor((points.x[m2] - gx0) / res).astype(np.int32), 0, w - 1)
        iy2 = np.clip(np.floor((points.y[m2] - gy0) / res).astype(np.int32), 0, h - 1)
        G[iy2, ix2] = 1.0
        P -= 0.35 * G

    max_pix = int(math.ceil(max_shift / res))
    fh = next_fast_len(h + 2 * max_pix, real=True)
    fw = next_fast_len(w + 2 * max_pix, real=True)

    # Cross-correlation S[dy, dx] = sum F[y, x] * P[y + dy, x + dx]
    f_hat = rfft2(F.astype(np.float64), s=(fh, fw))
    p_hat = rfft2(P.astype(np.float64), s=(fh, fw))
    corr = irfft2(np.conj(f_hat) * p_hat, s=(fh, fw))

    # Extract [-max_pix, +max_pix] window
    offs = np.arange(-max_pix, max_pix + 1)
    win = corr[np.ix_(offs % fh, offs % fw)]

    # Mask outside circular max_shift and add tiny L2 regularizer to break flat ties toward (0, 0)
    dy_m = offs[:, None] * res
    dx_m = offs[None, :] * res
    r2 = dx_m * dx_m + dy_m * dy_m
    zero_val = float(win[max_pix, max_pix])
    scale = max(1.0, abs(zero_val))
    penalized = win - (1e-4 * scale) * r2
    penalized = np.where(r2 <= (max_shift + 1e-6) ** 2, penalized, -np.inf)

    best_flat = int(np.argmax(penalized))
    bi, bj = divmod(best_flat, win.shape[1])
    best_val = float(win[bi, bj])

    # Require meaningful improvement over zero shift to avoid noise drift
    min_gain = max(3.0, 0.012 * max(1.0, float(np.sum(P > 0))))
    if best_val - zero_val < min_gain:
        return (0.0, 0.0)

    # Sub-grid parabolic refinement along x and y
    sub_x = 0.0
    if 0 < bj < win.shape[1] - 1:
        v0, v1, v2 = float(win[bi, bj - 1]), float(win[bi, bj]), float(win[bi, bj + 1])
        denom = v0 - 2.0 * v1 + v2
        if denom < -1e-9:
            sub_x = float(np.clip(0.5 * (v0 - v2) / denom, -0.5, 0.5))

    sub_y = 0.0
    if 0 < bi < win.shape[0] - 1:
        v0, v1, v2 = float(win[bi - 1, bj]), float(win[bi, bj]), float(win[bi + 1, bj])
        denom = v0 - 2.0 * v1 + v2
        if denom < -1e-9:
            sub_y = float(np.clip(0.5 * (v0 - v2) / denom, -0.5, 0.5))

    dx = float(np.clip((offs[bj] + sub_x) * res, -max_shift, max_shift))
    dy = float(np.clip((offs[bi] + sub_y) * res, -max_shift, max_shift))
    return (round(dx, 3), round(dy, 3))


# ------------------------------------------------------------------ geometry utilities


def _clean_ring_short_edges(coords: list[tuple[float, float]], min_edge: float = 0.30) -> list[tuple[float, float]]:
    """Remove vertices creating edges shorter than `min_edge` m while keeping >= 3 distinct vertices."""
    pts = list(coords[:-1]) if len(coords) > 1 and coords[0] == coords[-1] else list(coords)
    if len(pts) <= 4:
        return pts
    kept = [pts[0]]
    for p in pts[1:]:
        if math.hypot(p[0] - kept[-1][0], p[1] - kept[-1][1]) >= min_edge:
            kept.append(p)
    while len(kept) > 3 and math.hypot(kept[0][0] - kept[-1][0], kept[0][1] - kept[-1][1]) < min_edge:
        kept.pop()
    return kept if len(kept) >= 3 else pts


def simplify_footprint(poly: Polygon, min_edge: float = 0.30) -> Polygon | None:
    """Simplify footprint edges under ~0.3 m while preserving courtyards and topology."""
    if poly.is_empty or poly.area < MIN_PART_AREA_M2:
        return None
    p = poly if poly.is_valid else shapely.make_valid(poly)
    if not isinstance(p, Polygon):
        parts = [g for g in shapely.get_parts(p) if isinstance(g, Polygon) and g.area >= MIN_PART_AREA_M2]
        if not parts:
            return None
        p = max(parts, key=lambda g: g.area)
    p = p.simplify(0.20, preserve_topology=True)
    if not isinstance(p, Polygon) or p.is_empty or p.area < MIN_PART_AREA_M2:
        return None
    ext = _clean_ring_short_edges(list(p.exterior.coords), min_edge=min_edge)
    holes = []
    for hole in p.interiors:
        hc = _clean_ring_short_edges(list(hole.coords), min_edge=min_edge)
        if len(hc) >= 3:
            hp = Polygon(hc)
            if hp.is_valid and hp.area >= 2.0:
                holes.append(hc)
    cand = Polygon(ext, holes)
    if not cand.is_valid:
        cand = shapely.make_valid(cand)
        if not isinstance(cand, Polygon):
            parts = [g for g in shapely.get_parts(cand) if isinstance(g, Polygon) and g.area >= MIN_PART_AREA_M2]
            if not parts:
                return None
            cand = max(parts, key=lambda g: g.area)
    if cand.area < MIN_PART_AREA_M2:
        return None
    return orient(cand, sign=1.0)


def _dominant_wall_angles(poly: Polygon) -> tuple[float, list[float]]:
    """Return `(primary_long_axis_rad, unique_wall_angles_rad)` modulo pi.

    `primary_long_axis_rad` is aligned with the longest edge direction of the principal OBB.
    """
    coords = np.asarray(poly.exterior.coords, dtype=np.float64)
    dx = np.diff(coords[:, 0])
    dy = np.diff(coords[:, 1])
    lengths = np.hypot(dx, dy)
    keep = lengths > 0.25
    if not keep.any():
        return 0.0, [0.0, math.pi / 2]
    dx, dy, lengths = dx[keep], dy[keep], lengths[keep]
    angles = np.mod(np.arctan2(dy, dx), math.pi)

    # Principal orthogonal frame modulo pi/2
    s4 = float(np.sum(lengths * np.sin(4.0 * angles)))
    c4 = float(np.sum(lengths * np.cos(4.0 * angles)))
    phi = 0.25 * math.atan2(s4, c4)
    phi = phi % (math.pi / 2)

    # Orient phi along the longer span of the footprint
    u = coords[:, 0] * math.cos(phi) + coords[:, 1] * math.sin(phi)
    v = -coords[:, 0] * math.sin(phi) + coords[:, 1] * math.cos(phi)
    if (v.max() - v.min()) > (u.max() - u.min()):
        phi = (phi + math.pi / 2) % math.pi

    # Cluster additional wall angles (for hexagonal / diagonal / irregular footprints)
    total_len = float(lengths.sum())
    clusters: list[tuple[float, float]] = [(phi, 0.0), ((phi + math.pi / 2) % math.pi, 0.0)]
    for ang, ln in sorted(zip(angles, lengths), key=lambda t: -t[1]):
        matched = False
        for i, (ca, cl) in enumerate(clusters):
            diff = abs(((ang - ca + math.pi / 2) % math.pi) - math.pi / 2)
            if diff < math.radians(8.0):
                clusters[i] = (ca, cl + float(ln))
                matched = True
                break
        if not matched and ln >= 0.12 * total_len:
            clusters.append((float(ang), float(ln)))

    extra = [a for a, ln in clusters[2:] if ln >= 0.15 * total_len]
    all_angles = [phi, (phi + math.pi / 2) % math.pi, *extra[:2]]
    return phi, all_angles


def _project_uv(x: np.ndarray, y: np.ndarray, x0: float, y0: float, phi: float) -> tuple[np.ndarray, np.ndarray]:
    dx = x - x0
    dy = y - y0
    c, s = math.cos(phi), math.sin(phi)
    return dx * c + dy * s, -dx * s + dy * c


def _plane_from_uv(au: float, av: float, c: float, x0: float, y0: float, phi: float) -> Plane:
    cp, sp = math.cos(phi), math.sin(phi)
    a = au * cp - av * sp
    b = au * sp + av * cp
    return Plane(a=float(a), b=float(b), c=float(c), x0=float(x0), y0=float(y0))


# ------------------------------------------------------------------ point filtering & outliers


class _RoofOutliers:
    """Reuse neighbour filtering when the raw and simplified outline select the same points."""

    def __init__(self):
        self.previous = None

    def keep(self, x, y, z, is_ruin):
        if self.previous is not None:
            last_x, last_y, last_z, mask = self.previous
            if np.array_equal(x, last_x) and np.array_equal(y, last_y) and np.array_equal(z, last_z):
                return mask
        mask = _reject_local_outliers(x, y, z, is_ruin=is_ruin)
        self.previous = x, y, z, mask
        return mask


def _select_roof_points(
    poly: Polygon,
    points: PointCloud,
    frame: Frame,
    shift: tuple[float, float],
    *,
    is_ruin: bool = False,
    outliers: _RoofOutliers | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, int, np.ndarray]:
    """Select registration-adjusted roof points `(x, y, z, cls)` inside shrunk footprint + metadata.

    Returns shifted BNG x/y, z, the class-6 count and heights above ground.
    """
    empty = np.empty(0, dtype=np.float64)
    if len(points) == 0:
        return empty, empty, empty, 0, empty

    # Shrink footprint 0.5 m to keep off walls; relax for tiny sheds
    inner = poly.buffer(-0.5)
    if inner.is_empty or inner.area < 4.0:
        inner = poly.buffer(-0.25)
    if inner.is_empty or inner.area < 2.0:
        inner = poly

    dx_s, dy_s = shift
    bx0, by0, bx1, by1 = inner.bounds
    in_bb = (
        (points.x >= bx0 + dx_s) & (points.x <= bx1 + dx_s)
        & (points.y >= by0 + dy_s) & (points.y <= by1 + dy_s)
    )
    if not in_bb.any():
        return empty, empty, empty, 0, empty

    cls_sub = points.cls[in_bb]
    # Keep class 6 + class 1; strictly reject vegetation (3-5) and ground (2) for simple roof fitting
    valid_cls = (cls_sub == 6) | (cls_sub == 1)
    if not valid_cls.any():
        return empty, empty, empty, 0, empty

    px = points.x[in_bb][valid_cls] - dx_s
    py = points.y[in_bb][valid_cls] - dy_s
    pz = points.z[in_bb][valid_cls].astype(np.float64)
    pc = cls_sub[valid_cls]

    inside = shapely.contains_xy(inner, px, py)
    if not inside.any():
        return empty, empty, empty, 0, empty

    px, py, pz, pc = px[inside], py[inside], pz[inside], pc[inside]

    # Height above local ground filter (rejects ground clutter misclassified as class 1)
    lx, lz = frame.to_local(px, py)
    g_pts = frame.ground_at(lx, lz).astype(np.float64) + float(frame.ground_min)
    min_h = 0.5 if is_ruin else 1.2
    hag = pz - g_pts
    h_ok = (hag >= min_h) & (hag <= 250.0)
    px, py, pz, pc = px[h_ok], py[h_ok], pz[h_ok], pc[h_ok]
    hag = hag[h_ok]
    if len(px) == 0:
        return empty, empty, empty, 0, empty

    # When class 6 is abundant on a normal building, drop class-1 points far outside the class-6
    # elevation envelope (backyard fences, facade/window hits, cars, aerials).
    if not is_ruin:
        m6 = pc == 6
        n6 = int(m6.sum())
        if n6 >= 12 and n6 >= 0.5 * len(pc):
            z6 = pz[m6]
            lo6 = float(np.percentile(z6, 5)) - 0.8
            hi6 = float(np.percentile(z6, 95)) + 0.8
            c1_ok = m6 | ((pz >= lo6) & (pz <= hi6))
            px, py, pz, pc = px[c1_ok], py[c1_ok], pz[c1_ok], pc[c1_ok]
            hag = hag[c1_ok]

    # Local spatial outlier rejection (drops vertical facade hits, chimneys/aerials, and isolated spikes
    # while preserving true multi-level towers and steep roofs)
    if len(px) >= 8:
        if outliers is None:
            keep = _reject_local_outliers(px, py, pz, is_ruin=is_ruin)
        else:
            keep = outliers.keep(px, py, pz, is_ruin)
        px, py, pz, pc = px[keep], py[keep], pz[keep], pc[keep]
        hag = hag[keep]

    n_c6 = int((pc == 6).sum())
    return px, py, pz, n_c6, hag


def _reject_local_outliers(x: np.ndarray, y: np.ndarray, z: np.ndarray, *, is_ruin: bool = False) -> np.ndarray:
    """Vectorized outlier filter: drops vertical facade/under-eave returns and small chimney/aerial spikes."""
    n = len(x)
    # If the total Z range fits within the smallest rejection threshold,
    # neither a local maximum nor a neighbouring percentile can reject a point.
    if n < 6 or np.ptp(z) <= (2.8 if is_ruin else 1.35):
        return np.ones(n, dtype=bool)
    coords = np.column_stack((x, y))
    tree = cKDTree(coords)
    k = min(21, n)
    dists, idxs = tree.query(coords, k=k)
    nb_z = z[idxs]  # (n, k), col 0 is self
    keep = np.ones(n, dtype=bool)

    if not is_ruin:
        # 1. Vertical facade / under-eave returns: a roof slope up to 60 deg changes <= 1.1 m over 0.65 m,
        # so any point > 1.8 m below a point within 0.65 m horizontally is a facade/window return.
        max_near = np.where(dists <= 0.65, nb_z, -np.inf).max(axis=1)
        keep &= (max_near - z) <= 1.8

    # 2. Small chimney / vent / aerial spikes and isolated low/high noise (fully vectorized, no NaN slowpath)
    oth_z = nb_z[:, 1:]
    oth_d = dists[:, 1:]
    oth_valid = keep[idxs[:, 1:]]
    cnt = np.sum(oth_valid, axis=1)
    has_any = cnt > 0

    peers = np.sum(oth_valid & (oth_d <= 2.0) & (np.abs(oth_z - z[:, None]) <= 0.8), axis=1)
    s_z = np.sort(np.where(oth_valid, oth_z, np.inf), axis=1)
    rows = np.arange(n)
    m_cols = oth_z.shape[1] - 1
    i80 = np.clip(np.floor(0.8 * np.maximum(cnt - 1, 0)).astype(np.int32), 0, m_cols)
    i50 = np.clip((cnt // 2).astype(np.int32), 0, m_cols)
    p80 = s_z[rows, i80]
    med = s_z[rows, i50]

    if not is_ruin:
        keep &= ~(has_any & ((z - p80) > 1.35) & (peers < 8))
        keep &= ~(has_any & ((med - z) > 1.8) & (peers == 0))
    keep &= ~(has_any & (np.abs(z - med) > 2.8) & (peers < 2))
    return keep


def _wall_base_y(poly: Polygon, frame: Frame) -> float:
    """Lowest ground y (m above ground_min) at the footprint walls."""
    pts = [np.asarray(poly.exterior.coords, dtype=np.float64)]
    for h in poly.interiors:
        pts.append(np.asarray(h.coords, dtype=np.float64))
    arr = np.vstack(pts)
    # Also include edge midpoints so long walls don't miss a dip
    mids = 0.5 * (arr[:-1] + arr[1:])
    all_xy = np.vstack([arr, mids])
    lx, lz = frame.to_local(all_xy[:, 0], all_xy[:, 1])
    return float(np.min(frame.ground_at(lx, lz)))


# ------------------------------------------------------------------ robust plane & shape fitting


def _huber_location(z: np.ndarray, delta: float = 0.20, n_iter: int = 6) -> float:
    mu = float(np.median(z))
    for _ in range(n_iter):
        r = z - mu
        ar = np.abs(r)
        w = np.where(ar <= delta, 1.0, delta / np.maximum(ar, 1e-9))
        mu = float(np.sum(w * z) / np.maximum(np.sum(w), 1e-9))
    return mu


def _huber_line_1d(t: np.ndarray, z: np.ndarray, delta: float = 0.20, n_iter: int = 5) -> tuple[float, float]:
    """Robust Huber IRLS fit of z = s * t + c."""
    if len(t) < 2 or float(np.ptp(t)) < 1e-4:
        return 0.0, _huber_location(z, delta)
    t_mean, z_mean = t.mean(), z.mean()
    dt, dz = t - t_mean, z - z_mean
    scale = 1e-12 * max(1.0, t_mean * t_mean)
    var = np.dot(dt, dt)
    if var <= len(t) * scale:
        return _huber_line_lstsq(t, z, delta, n_iter)
    s = np.dot(dt, dz) / var
    c = z_mean - s * t_mean
    tt, tz = dt * dt, dt * dz
    previous_weights = None
    for _ in range(n_iter):
        ar = np.abs(z - (s * t + c))
        if previous_weights is None and np.all(ar <= delta):
            break
        # The least-squares objective squares the weights applied to each row.
        weights = np.square(delta / np.maximum(ar, delta))
        if previous_weights is not None and np.array_equal(weights, previous_weights):
            break
        total = weights.sum()
        mt = np.dot(weights, dt) / total
        mz = np.dot(weights, dz) / total
        var = np.dot(weights, tt) - total * mt * mt
        if var <= total * scale:
            return _huber_line_lstsq(t, z, delta, n_iter)
        s = (np.dot(weights, tz) - total * mt * mz) / var
        c = (z_mean + mz) - s * (t_mean + mt)
        previous_weights = weights
    return float(s), float(c)


def _huber_line_lstsq(t, z, delta, n_iter):
    """Keep the rank-aware fit for nearly constant coordinates or weights."""
    A = np.column_stack((t, np.ones_like(t)))
    try:
        coef, *_ = np.linalg.lstsq(A, z, rcond=None)
        s, c = float(coef[0]), float(coef[1])
    except np.linalg.LinAlgError:
        return 0.0, float(np.median(z))
    for _ in range(n_iter):
        ar = np.abs(z - (s * t + c))
        w = np.where(ar <= delta, 1.0, delta / np.maximum(ar, 1e-9))
        try:
            coef, *_ = np.linalg.lstsq(A * w[:, None], z * w, rcond=None)
            s, c = float(coef[0]), float(coef[1])
        except np.linalg.LinAlgError:
            break
    return s, c


def _fit_split_sides(t, z, masks):
    """Fit all distinct supported sides of candidate ridges in one batch."""
    counts = masks.sum(axis=1)
    if counts.sum() > 300_000:
        # Keep large roofs from multiplying the fitting workspace by the
        # number of candidate ridges.
        fits = [_huber_line_1d(t[mask], z[mask]) for mask in masks]
        return np.asarray(fits).T
    offsets = np.r_[0, np.cumsum(counts[:-1])]
    group, point = np.nonzero(masks)
    tv, zv = t[point], z[point]

    def sum_side(values):
        return np.add.reduceat(values, offsets)

    tm, zm = sum_side(tv) / counts, sum_side(zv) / counts
    dt, dz = tv - tm[group], zv - zm[group]
    tt, tz = dt * dt, dt * dz
    scale = 1e-12 * np.maximum(1, tm * tm)
    var = sum_side(tt)
    span = np.maximum.reduceat(tv, offsets) - np.minimum.reduceat(tv, offsets)
    fallback = (var <= counts * scale) | (span < 1e-4)
    s = sum_side(tz) / np.where(fallback, 1.0, var)
    c = zm - s * tm
    previous_weights = np.ones(len(tv))
    active = ~fallback
    for _ in range(5):
        weights = np.square(0.20 / np.maximum(np.abs(zv - (s[group] * tv + c[group])), 0.20))
        active &= np.logical_or.reduceat(weights != previous_weights, offsets)
        if not active.any():
            break
        total = sum_side(weights)
        mt = sum_side(weights * dt) / total
        mz = sum_side(weights * dz) / total
        var = sum_side(weights * tt) - total * mt * mt
        fallback |= var <= total * scale
        active &= ~fallback
        updated = (sum_side(weights * tz) - total * mt * mz) / np.where(active, var, 1.0)
        s[active] = updated[active]
        c[active] = (zm + mz - updated * (tm + mt))[active]
        previous_weights = weights
    for i in np.flatnonzero(fallback):
        s[i], c[i] = _huber_line_1d(t[masks[i]], z[masks[i]])
    return s, c


def _huber_plane_2d(
    dx: np.ndarray, dy: np.ndarray, z: np.ndarray, delta: float = 0.20, n_iter: int = 5
) -> tuple[float, float, float]:
    """Robust Huber IRLS fit of z = a*dx + b*dy + c."""
    if len(dx) < 3:
        return 0.0, 0.0, _huber_location(z, delta)
    A = np.column_stack((dx, dy, np.ones_like(dx)))
    try:
        coef, *_ = np.linalg.lstsq(A, z, rcond=None)
        a, b, c = float(coef[0]), float(coef[1]), float(coef[2])
    except np.linalg.LinAlgError:
        return 0.0, 0.0, float(np.median(z))
    for _ in range(n_iter):
        r = z - (a * dx + b * dy + c)
        ar = np.abs(r)
        w = np.where(ar <= delta, 1.0, delta / np.maximum(ar, 1e-9))
        Aw = A * w[:, None]
        try:
            coef, *_ = np.linalg.lstsq(Aw, z * w, rcond=None)
            a, b, c = float(coef[0]), float(coef[1]), float(coef[2])
        except np.linalg.LinAlgError:
            break
    return a, b, c


def _ransac_plane(
    dx: np.ndarray,
    dy: np.ndarray,
    z: np.ndarray,
    rng: np.random.Generator,
    *,
    thresh: float = 0.22,
    n_iter: int = 120,
    max_slope: float = math.tan(math.radians(MAX_SLOPE_DEG)),
) -> tuple[float, float, float, np.ndarray]:
    """Seeded 3-point RANSAC + Huber least-squares refit for a roof plane."""
    n = len(dx)
    if n < 3:
        c = _huber_location(z)
        return 0.0, 0.0, c, np.abs(z - c) <= thresh

    best_score = -1.0
    best_abc = (0.0, 0.0, float(np.median(z)))
    if n_iter > 0:
        # Keep the seeded draws and their order, then score several planes at once.
        ids = np.stack([rng.choice(n, size=3, replace=False) for _ in range(n_iter)], axis=1)
        x, y, zz = dx[ids], dy[ids], z[ids]
        ux, uy, uz = x[1] - x[0], y[1] - y[0], zz[1] - zz[0]
        vx, vy, vz = x[2] - x[0], y[2] - y[0], zz[2] - zz[0]
        nz = ux * vy - uy * vx
        valid = np.flatnonzero(np.abs(nz) >= 0.25)
        a = -(uy[valid] * vz[valid] - uz[valid] * vy[valid]) / nz[valid]
        b = -(uz[valid] * vx[valid] - ux[valid] * vz[valid]) / nz[valid]
        good = np.fromiter((math.hypot(ai, bi) <= max_slope for ai, bi in zip(a, b)), bool, count=len(a))
        valid, a, b = valid[good], a[good], b[good]
        c = zz[0, valid] - a * x[0, valid] - b * y[0, valid]

        # Bound temporary storage for large footprints.
        batch_size = max(1, 131_072 // n)
        for start in range(0, len(a), batch_size):
            batch = slice(start, start + batch_size)
            r = np.abs(z - (a[batch, None] * dx + b[batch, None] * dy + c[batch, None]))
            scores = np.sum(np.maximum(0.0, thresh * thresh - r * r), axis=1)
            scores = np.where(np.isnan(scores), -1.0, scores)
            i = start + int(np.argmax(scores))
            score = float(scores[i - start])
            if score > best_score:
                best_score = score
                best_abc = (float(a[i]), float(b[i]), float(c[i]))

    a, b, c = best_abc
    inl = np.abs(z - (a * dx + b * dy + c)) <= max(thresh, 0.30)
    if int(inl.sum()) >= 4:
        a, b, c = _huber_plane_2d(dx[inl], dy[inl], z[inl])
        if math.hypot(a, b) > max_slope:
            a, b, c = best_abc
    inl = np.abs(z - (a * dx + b * dy + c)) <= max(thresh, 0.30)
    return a, b, c, inl


def _robust_rmse(r: np.ndarray) -> tuple[float, float]:
    """Return `(full_rmse, trimmed_95_rmse)` of residuals `r`."""
    if len(r) == 0:
        return 999.0, 999.0
    ar = np.abs(r)
    full = float(np.sqrt(np.mean(r * r)))
    if len(r) >= 12:
        cut = float(np.percentile(ar, 95))
        trim = ar[ar <= max(cut, 0.15)]
        tr = float(np.sqrt(np.mean(trim * trim))) if len(trim) else full
    else:
        tr = full
    return full, tr


def _bic_score(n: int, rmse: float, k_params: int) -> float:
    sigma_floor = 0.08
    mse = max(rmse * rmse, sigma_floor * sigma_floor)
    return n * math.log(mse) + 1.6 * k_params * math.log(max(n, 10))


def _fit_flat(x: np.ndarray, y: np.ndarray, z: np.ndarray, x0: float, y0: float) -> RoofCandidate:
    c = _huber_location(z, delta=0.25)
    p = Plane(0.0, 0.0, c, x0, y0)
    r = z - c
    full, trim = _robust_rmse(r)
    return RoofCandidate("flat", [[p]], k_params=1, rmse=full, inlier_rmse=trim)


def _fit_shed(
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    x0: float,
    y0: float,
    wall_angles: list[float],
    rng: np.random.Generator,
) -> RoofCandidate | None:
    dx = x - x0
    dy = y - y0
    min_s = math.tan(math.radians(FLAT_SLOPE_DEG))
    max_s = math.tan(math.radians(MAX_SLOPE_DEG))

    best: RoofCandidate | None = None

    def _consider(p: Plane, k: int) -> None:
        nonlocal best
        sl = math.hypot(p.a, p.b)
        if sl < min_s or sl > max_s:
            return
        r = z - p.eval(x, y)
        full, trim = _robust_rmse(r)
        cand = RoofCandidate("shed", [[p]], k_params=k, rmse=full, inlier_rmse=trim)
        if best is None or _bic_score(len(z), cand.inlier_rmse, cand.k_params) < _bic_score(
            len(z), best.inlier_rmse, best.k_params
        ):
            best = cand

    # 1. Wall-normal 1D slopes (strong prior)
    wall_fits = {}
    for wa in wall_angles:
        _, v = _project_uv(x, y, x0, y0, wa)
        s, c = _huber_line_1d(v, z)
        wall_fits[wa] = (s, c)
        if min_s <= abs(s) <= max_s:
            _consider(_plane_from_uv(0.0, s, c, x0, y0, wa), k=2)

    # 2. Free 3-point RANSAC + wall-normal azimuth snap
    a, b, c, _ = _ransac_plane(dx, dy, z, rng)
    sl = math.hypot(a, b)
    if min_s <= sl <= max_s:
        free_p = Plane(a, b, c, x0, y0)
        _consider(free_p, k=3)
        # Snap azimuth if within 12 degrees of any wall normal
        grad_ang = math.atan2(b, a) % math.pi
        for wa in wall_angles:
            norm_ang = (wa + math.pi / 2) % math.pi
            diff = abs(((grad_ang - norm_ang + math.pi / 2) % math.pi) - math.pi / 2)
            if diff <= math.radians(12.0):
                s_snap, c_snap = wall_fits[wa]
                if min_s <= abs(s_snap) <= max_s:
                    _consider(_plane_from_uv(0.0, s_snap, c_snap, x0, y0, wa), k=2)

    return best


def _fit_gable_along_axis(
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    poly: Polygon,
    x0: float,
    y0: float,
    phi: float,
) -> tuple[RoofCandidate, tuple[float, float, float, float, float]] | None:
    """Fit 2-plane gable with ridge along angle `phi`.

    Returns `(candidate, (s1, c1, s2, c2, v_ridge))` in `(u, v)` coordinates where
    `p1(v) = s1*v + c1` (s1 > 0, rises toward ridge from v_min) and
    `p2(v) = -s2*v + c2` (s2 > 0, falls from ridge toward v_max).
    """
    min_s = math.tan(math.radians(FLAT_SLOPE_DEG))
    max_s = math.tan(math.radians(MAX_SLOPE_DEG))
    u, v = _project_uv(x, y, x0, y0, phi)

    ext = np.asarray(poly.exterior.coords, dtype=np.float64)
    _, pv = _project_uv(ext[:, 0], ext[:, 1], x0, y0, phi)
    vmin, vmax = float(pv.min()), float(pv.max())
    span = vmax - vmin
    if span < 1.5:
        return None

    # Candidate ridge positions: uniform grid across central 60% + top-height median
    splits = list(np.linspace(vmin + 0.20 * span, vmax - 0.20 * span, 11))
    top_k = max(3, int(0.15 * len(z)))
    top_v = float(np.median(v[np.argsort(z)[-top_k:]]))
    if vmin + 0.15 * span <= top_v <= vmax - 0.15 * span:
        splits.append(top_v)

    min_side = max(3, int(0.12 * len(z)))
    splits = np.asarray(splits)
    left, right = v <= splits[:, None], v >= splits[:, None]
    nleft, nright = left.sum(axis=1), right.sum(axis=1)
    supported = (nleft >= min_side) & (nright >= min_side)
    if not supported.any():
        return None
    left, right = left[supported], right[supported]
    # Nested sides with equal point counts have identical membership.
    _, left_ids, left_lookup = np.unique(nleft[supported], return_index=True, return_inverse=True)
    _, right_ids, right_lookup = np.unique(nright[supported], return_index=True, return_inverse=True)
    masks = np.concatenate([left[left_ids], right[right_ids]])
    slopes, intercepts = _fit_split_sides(v, z, masks)
    s1s, c1s = slopes[left_lookup], intercepts[left_lookup]
    s2s, c2s = -slopes[len(left_ids) + right_lookup], intercepts[len(left_ids) + right_lookup]

    best_params = None
    best_err = float("inf")
    pitched = (s1s >= min_s) & (s1s <= max_s) & (s2s >= min_s) & (s2s <= max_s)
    for s1, c1, s2, c2 in zip(s1s[pitched], c1s[pitched], s2s[pitched], c2s[pitched]):
        z_hat = np.minimum(s1 * v + c1, -s2 * v + c2)
        _, trim = _robust_rmse(z - z_hat)
        if trim < best_err:
            best_err = trim
            best_params = (s1, c1, s2, c2)

    if best_params is None:
        return None

    s1, c1, s2, c2 = best_params
    # EM alternating assignment & Huber refit
    previous = None
    for _ in range(5):
        z1 = s1 * v + c1
        z2 = -s2 * v + c2
        m1 = z1 <= z2
        m2 = ~m1
        if int(m1.sum()) < min_side or int(m2.sum()) < min_side:
            break
        if previous is not None and np.array_equal(m1, previous):
            break
        ns1, nc1 = _huber_line_1d(v[m1], z[m1])
        ns2_raw, nc2 = _huber_line_1d(v[m2], z[m2])
        ns2 = -ns2_raw
        if not (min_s <= ns1 <= max_s and min_s <= ns2 <= max_s):
            break
        s1, c1, s2, c2 = ns1, nc1, ns2, nc2
        previous = m1

    v_ridge = (c2 - c1) / (s1 + s2)
    if not (vmin + 0.10 * span <= v_ridge <= vmax - 0.10 * span):
        return None

    # Check both planes have real point support
    z1 = s1 * v + c1
    z2 = -s2 * v + c2
    if int((z1 <= z2).sum()) < min_side or int((z2 < z1).sum()) < min_side:
        return None

    full_asym, trim_asym = _robust_rmse(z - np.minimum(z1, z2))
    k_used = 5

    # Try snapping to symmetric pitch (and level eaves if eaves are close)
    deg1 = math.degrees(math.atan(s1))
    deg2 = math.degrees(math.atan(s2))
    best_tuple = (s1, c1, s2, c2, v_ridge)
    best_full, best_trim = full_asym, trim_asym

    # Symmetric pitch keeping v_ridge: z = z_r - s * |v - v_ridge|
    s_sym, zr_sym = _huber_line_1d(-np.abs(v - v_ridge), z)
    if min_s <= s_sym <= max_s:
        c1_sym = zr_sym - s_sym * v_ridge
        c2_sym = zr_sym + s_sym * v_ridge
        f_sym, t_sym = _robust_rmse(z - np.minimum(s_sym * v + c1_sym, -s_sym * v + c2_sym))
        if (abs(deg1 - deg2) <= 6.0 and t_sym <= trim_asym + 0.04) or (t_sym <= trim_asym + 0.025):
            best_tuple = (s_sym, c1_sym, s_sym, c2_sym, v_ridge)
            best_full, best_trim = f_sym, t_sym
            k_used = 4

            # Also try level eaves (centered ridge at v_mid)
            v_mid = 0.5 * (vmin + vmax)
            eave_l = s_sym * vmin + c1_sym
            eave_r = -s_sym * vmax + c2_sym
            if abs(eave_l - eave_r) <= 0.35:
                s_lvl, zr_lvl = _huber_line_1d(-np.abs(v - v_mid), z)
                if min_s <= s_lvl <= max_s:
                    c1_lvl = zr_lvl - s_lvl * v_mid
                    c2_lvl = zr_lvl + s_lvl * v_mid
                    f_lvl, t_lvl = _robust_rmse(z - np.minimum(s_lvl * v + c1_lvl, -s_lvl * v + c2_lvl))
                    if t_lvl <= best_trim + 0.035:
                        best_tuple = (s_lvl, c1_lvl, s_lvl, c2_lvl, v_mid)
                        best_full, best_trim = f_lvl, t_lvl
                        k_used = 3

    s1, c1, s2, c2, v_ridge = best_tuple
    p1 = _plane_from_uv(0.0, s1, c1, x0, y0, phi)
    p2 = _plane_from_uv(0.0, -s2, c2, x0, y0, phi)
    cand = RoofCandidate("gable", [[p1, p2]], k_params=k_used, rmse=best_full, inlier_rmse=best_trim)
    return cand, best_tuple


def _fit_hip_from_gable(
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    poly: Polygon,
    x0: float,
    y0: float,
    phi: float,
    gable_params: tuple[float, float, float, float, float],
) -> RoofCandidate | None:
    """Fit 3-plane (half-hip) and 4-plane (full hip / pyramid) models extending a gable along `phi`."""
    min_s = math.tan(math.radians(FLAT_SLOPE_DEG))
    max_s = math.tan(math.radians(MAX_SLOPE_DEG))
    s1, c1, s2, c2, v_ridge = gable_params
    u, v = _project_uv(x, y, x0, y0, phi)

    ext = np.asarray(poly.exterior.coords, dtype=np.float64)
    pu, pv = _project_uv(ext[:, 0], ext[:, 1], x0, y0, phi)
    umin, umax = float(pu.min()), float(pu.max())
    vmin, vmax = float(pv.min()), float(pv.max())
    u_span = umax - umin
    if u_span < 2.0:
        return None

    z_gable = np.minimum(s1 * v + c1, -s2 * v + c2)
    eave_est = 0.5 * ((s1 * vmin + c1) + (-s2 * vmax + c2))
    s_avg = 0.5 * (s1 + s2)

    min_hip_pts = max(4, int(0.04 * len(z)))

    def _init_hip_end(is_west: bool) -> tuple[float, float] | None:
        # West hip rises in +u from umin: z = sw * u + cw
        # East hip falls in +u toward umax: z = -se * u + ce
        if is_west:
            near = (u - umin) < 0.48 * u_span
            below = near & (z < z_gable - 0.15)
            if int(below.sum()) >= 3:
                sw, cw = _huber_line_1d(u[below], z[below])
                if min_s <= sw <= max_s:
                    return (sw, cw)
            # Also seed symmetric pitch at estimated eave
            return (s_avg, eave_est - s_avg * umin)
        else:
            near = (umax - u) < 0.48 * u_span
            below = near & (z < z_gable - 0.15)
            if int(below.sum()) >= 3:
                se_raw, ce = _huber_line_1d(u[below], z[below])
                se = -se_raw
                if min_s <= se <= max_s:
                    return (se, ce)
            return (s_avg, eave_est + s_avg * umax)

    best_hip: RoofCandidate | None = None

    w_init, e_init = _init_hip_end(True), _init_hip_end(False)
    for use_w, use_e in ((True, True), (True, False), (False, True)):

        cs1, cc1, cs2, cc2 = s1, c1, s2, c2
        sw, cw = w_init if use_w else (0.0, 1e9)
        se, ce = e_init if use_e else (0.0, 1e9)

        valid = True
        previous = None
        for _ in range(6):
            zs = [cs1 * v + cc1, -cs2 * v + cc2]
            if use_w:
                zs.append(sw * u + cw)
            if use_e:
                zs.append(-se * u + ce)
            stack = np.vstack(zs)
            owner = np.argmin(stack, axis=0)
            if previous is not None and np.array_equal(owner, previous):
                break

            # Check support of every plane
            counts = [int(np.sum(owner == i)) for i in range(len(zs))]
            if counts[0] < 4 or counts[1] < 4:
                valid = False
                break
            if any(cnt < min_hip_pts for cnt in counts[2:]):
                valid = False
                break

            ns1, nc1 = _huber_line_1d(v[owner == 0], z[owner == 0])
            ns2_r, nc2 = _huber_line_1d(v[owner == 1], z[owner == 1])
            ns2 = -ns2_r
            if not (min_s <= ns1 <= max_s and min_s <= ns2 <= max_s):
                valid = False
                break
            cs1, cc1, cs2, cc2 = ns1, nc1, ns2, nc2

            idx_p = 2
            if use_w:
                nsw, ncw = _huber_line_1d(u[owner == idx_p], z[owner == idx_p])
                if not (min_s <= nsw <= max_s):
                    valid = False
                    break
                sw, cw = nsw, ncw
                idx_p += 1
            if use_e:
                nse_r, nce = _huber_line_1d(u[owner == idx_p], z[owner == idx_p])
                nse = -nse_r
                if not (min_s <= nse <= max_s):
                    valid = False
                    break
                se, ce = nse, nce
            previous = owner

        if not valid:
            continue

        # Final assignment & sanity check: each hip end must meaningfully improve its own points vs gable!
        zs = [cs1 * v + cc1, -cs2 * v + cc2]
        if use_w:
            zs.append(sw * u + cw)
        if use_e:
            zs.append(-se * u + ce)
        stack = np.vstack(zs)
        owner = np.argmin(stack, axis=0)
        z_pred = stack[owner, np.arange(len(z))]

        z_g_cur = np.minimum(cs1 * v + cc1, -cs2 * v + cc2)
        hip_useful = True
        for hi in range(2, len(zs)):
            hm = owner == hi
            if int(hm.sum()) < min_hip_pts:
                hip_useful = False
                break
            err_gable = float(np.mean(np.abs(z[hm] - z_g_cur[hm])))
            err_hip = float(np.mean(np.abs(z[hm] - z_pred[hm])))
            if err_gable - err_hip < 0.18:
                hip_useful = False
                break
        if not hip_useful:
            continue

        full_r, trim_r = _robust_rmse(z - z_pred)
        planes_free = [
            _plane_from_uv(0.0, cs1, cc1, x0, y0, phi),
            _plane_from_uv(0.0, -cs2, cc2, x0, y0, phi),
        ]
        if use_w:
            planes_free.append(_plane_from_uv(sw, 0.0, cw, x0, y0, phi))
        if use_e:
            planes_free.append(_plane_from_uv(-se, 0.0, ce, x0, y0, phi))
        k_free = 5 + 2 * (int(use_w) + int(use_e))

        # Test symmetric pitch + level eaves snap: z = e + s * min(d_wall_k)
        dists = [v - vmin, vmax - v]
        if use_w:
            dists.append(u - umin)
        if use_e:
            dists.append(umax - u)
        d_in = np.minimum.reduce(dists)
        s_sym, e_sym = _huber_line_1d(d_in, z)
        chosen_planes = planes_free
        chosen_k = k_free
        chosen_full, chosen_trim = full_r, trim_r

        if min_s <= s_sym <= max_s:
            z_sym = e_sym + s_sym * d_in
            f_sym, t_sym = _robust_rmse(z - z_sym)
            if t_sym <= trim_r + 0.045:
                planes_sym = [
                    _plane_from_uv(0.0, s_sym, e_sym - s_sym * vmin, x0, y0, phi),
                    _plane_from_uv(0.0, -s_sym, e_sym + s_sym * vmax, x0, y0, phi),
                ]
                if use_w:
                    planes_sym.append(_plane_from_uv(s_sym, 0.0, e_sym - s_sym * umin, x0, y0, phi))
                if use_e:
                    planes_sym.append(_plane_from_uv(-s_sym, 0.0, e_sym + s_sym * umax, x0, y0, phi))
                chosen_planes = planes_sym
                chosen_k = 4 + (1 if (use_w and use_e) else 0)
                chosen_full, chosen_trim = f_sym, t_sym

        cand = RoofCandidate("hip", [chosen_planes], k_params=chosen_k, rmse=chosen_full, inlier_rmse=chosen_trim)
        if best_hip is None or _bic_score(len(z), cand.inlier_rmse, cand.k_params) < _bic_score(
            len(z), best_hip.inlier_rmse, best_hip.k_params
        ):
            best_hip = cand

    return best_hip


def _fit_simple_candidates(
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    poly: Polygon,
    rng: np.random.Generator,
) -> list[RoofCandidate]:
    """Fit flat, shed, gable, and hip candidates for a single convex/simple footprint."""
    c_pt = poly.centroid
    x0, y0 = float(c_pt.x), float(c_pt.y)
    flat = _fit_flat(x, y, z, x0, y0)
    n = len(z)
    flat_score = _bic_score(n, flat.inlier_rmse, 1)
    if flat_score <= _bic_score(n, 0.0, 2):
        # Higher-parameter models cannot beat the score floor. Still advance the
        # generator as the shed fit would, for subsequent wings or split parts.
        if n >= 3:
            for _ in range(120):
                rng.choice(n, size=3, replace=False)
        return [flat]

    _, wall_angles = _dominant_wall_angles(poly)

    cands: list[RoofCandidate] = [flat]

    shed = _fit_shed(x, y, z, x0, y0, wall_angles, rng)
    if shed is not None:
        cands.append(shed)

    if flat_score <= _bic_score(n, 0.0, 3):
        return cands
    z10, z90 = np.percentile(z, (10, 90)) if n >= 5 else (0.0, 0.0)
    flat_spread = z90 - z10 < 0.45

    def eligible_score(candidate):
        if flat_spread and candidate.inlier_rmse >= flat.inlier_rmse - 0.05:
            return math.inf
        return _bic_score(n, candidate.inlier_rmse, candidate.k_params)

    best_score = min(flat_score, eligible_score(shed)) if shed is not None else flat_score
    gable_floor = _bic_score(n, 0.0, 3)
    hip_floor = _bic_score(n, 0.0, 4)

    # Test gables along primary long axis, secondary short axis, and any extra wall axis
    for ang in wall_angles:
        if best_score <= gable_floor:
            break
        res = _fit_gable_along_axis(x, y, z, poly, x0, y0, ang)
        if res is None:
            continue
        gable_cand, gable_params = res
        cands.append(gable_cand)
        best_score = min(best_score, eligible_score(gable_cand))
        if best_score <= hip_floor:
            continue
        hip_cand = _fit_hip_from_gable(x, y, z, poly, x0, y0, ang, gable_params)
        if hip_cand is not None:
            cands.append(hip_cand)
            best_score = min(best_score, eligible_score(hip_cand))

    return cands


def _select_best_candidate(cands: list[RoofCandidate], n_pts: int, z: np.ndarray) -> RoofCandidate:
    """BIC-like model selection favouring simpler roofs when error is nearly equal."""
    flat = cands[0]
    z_spread = float(np.percentile(z, 90) - np.percentile(z, 10)) if len(z) >= 5 else 0.0

    best = flat
    best_score = _bic_score(n_pts, flat.inlier_rmse, flat.k_params)
    for c in cands[1:]:
        # Don't create slopes on essentially flat roofs
        if z_spread < 0.45 and c.inlier_rmse >= flat.inlier_rmse - 0.05:
            continue
        sc = _bic_score(n_pts, c.inlier_rmse, c.k_params)
        if sc < best_score:
            best_score = sc
            best = c
    return best


# ------------------------------------------------------------------ L/T-shape decomposition


def _decompose_lt_rectangles(poly: Polygon, phi: float) -> list[Polygon]:
    """Decompose a rectilinear L- or T-shaped polygon into 2-3 overlapping axis-aligned wing rectangles."""
    c_pt = poly.centroid
    x0, y0 = float(c_pt.x), float(c_pt.y)
    cp, sp = math.cos(phi), math.sin(phi)

    ext = np.asarray(poly.exterior.coords, dtype=np.float64)
    u, v = _project_uv(ext[:, 0], ext[:, 1], x0, y0, phi)

    # Check rectangularity and concavity first
    obb_area = (float(u.max()) - float(u.min())) * (float(v.max()) - float(v.min()))
    if obb_area <= 0 or poly.area / obb_area > 0.86:
        return []
    if poly.area / max(poly.convex_hull.area, 1e-6) > 0.93:
        return []

    def _cluster_1d(vals: np.ndarray, tol: float = 0.6) -> list[float]:
        s = np.sort(vals)
        groups: list[list[float]] = [[float(s[0])]]
        for val in s[1:]:
            if float(val) - groups[-1][-1] <= tol:
                groups[-1].append(float(val))
            else:
                groups.append([float(val)])
        return [float(np.mean(g)) for g in groups]

    # Collect coordinates of roughly axis-aligned edges
    du = np.diff(u)
    dv = np.diff(v)
    seg_len = np.hypot(du, dv)
    u_coords = [float(u.min()), float(u.max())]
    v_coords = [float(v.min()), float(v.max())]
    for i in range(len(du)):
        if seg_len[i] < 1.2:
            continue
        if abs(du[i]) < 0.25 * seg_len[i]:  # nearly constant u
            u_coords.append(0.5 * float(u[i] + u[i + 1]))
        elif abs(dv[i]) < 0.25 * seg_len[i]:  # nearly constant v
            v_coords.append(0.5 * float(v[i] + v[i + 1]))

    us = _cluster_1d(np.array(u_coords), tol=0.7)
    vs = _cluster_1d(np.array(v_coords), tol=0.7)
    if len(us) < 3 or len(vs) < 3 or len(us) > 5 or len(vs) > 5:
        return []

    def _uv_box_to_bng(ua: float, va: float, ub: float, vb: float) -> Polygon:
        pts = []
        for uu, vv in ((ua, va), (ub, va), (ub, vb), (ua, vb)):
            bx = x0 + uu * cp - vv * sp
            by = y0 + uu * sp + vv * cp
            pts.append((bx, by))
        return Polygon(pts)

    nu, nv = len(us) - 1, len(vs) - 1
    occ = np.zeros((nv, nu), dtype=bool)
    for r in range(nv):
        for c in range(nu):
            cell = _uv_box_to_bng(us[c], vs[r], us[c + 1], vs[r + 1])
            if cell.area > 0 and cell.intersection(poly).area > 0.55 * cell.area:
                occ[r, c] = True

    if occ.all() or not occ.any():
        return []

    # Enumerate all maximal all-True sub-rectangles
    max_rects: list[tuple[float, tuple[int, int, int, int]]] = []
    for r0 in range(nv):
        for r1 in range(r0 + 1, nv + 1):
            for c0 in range(nu):
                for c1 in range(c0 + 1, nu + 1):
                    if not occ[r0:r1, c0:c1].all():
                        continue
                    # Maximal check: cannot expand in any of 4 directions
                    if r0 > 0 and occ[r0 - 1 : r1, c0:c1].all():
                        continue
                    if r1 < nv and occ[r0 : r1 + 1, c0:c1].all():
                        continue
                    if c0 > 0 and occ[r0:r1, c0 - 1 : c1].all():
                        continue
                    if c1 < nu and occ[r0:r1, c0 : c1 + 1].all():
                        continue
                    area = (us[c1] - us[c0]) * (vs[r1] - vs[r0])
                    max_rects.append((area, (c0, r0, c1, r1)))

    # Greedy set cover by area (at most 3 rectangles)
    covered = np.zeros_like(occ)
    chosen: list[Polygon] = []
    for _ in range(3):
        best_r = None
        best_gain = 0.0
        for area, (c0, r0, c1, r1) in max_rects:
            uncov = occ[r0:r1, c0:c1] & (~covered[r0:r1, c0:c1])
            if not uncov.any():
                continue
            gain = 0.0
            for rr in range(r0, r1):
                for cc in range(c0, c1):
                    if uncov[rr - r0, cc - c0]:
                        gain += (us[cc + 1] - us[cc]) * (vs[rr + 1] - vs[rr])
            if gain > best_gain:
                best_gain = gain
                best_r = (c0, r0, c1, r1)
        if best_r is None:
            break
        c0, r0, c1, r1 = best_r
        covered[r0:r1, c0:c1] = True
        chosen.append(_uv_box_to_bng(us[c0], vs[r0], us[c1], vs[r1]))
        if (covered == occ).all():
            break

    if len(chosen) < 2:
        return []
    # Check rectangles cover >= 90% of footprint
    cov_area = unary_union(chosen).intersection(poly).area
    if cov_area < 0.90 * poly.area:
        return []
    return chosen


def _fit_lt_shape(
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    poly: Polygon,
    rng: np.random.Generator,
) -> RoofCandidate | None:
    """Split an L/T footprint into rectangles, fit each wing, and join by maximum."""
    phi, _ = _dominant_wall_angles(poly)
    rects = _decompose_lt_rectangles(poly, phi)
    if len(rects) < 2:
        return None

    wing_planes: list[list[Plane]] = []
    wing_types: list[str] = []
    total_k = 0

    for i, rect in enumerate(rects):
        others = rects[1 - i] if len(rects) == 2 else unary_union([r for j, r in enumerate(rects) if j != i])
        exclusive = rect.difference(others)
        # Prefer points strictly in this wing's non-overlap arm so the valley doesn't skew the slope
        m_ex = shapely.contains_xy(exclusive, x, y) if not exclusive.is_empty else np.zeros(len(x), dtype=bool)
        if int(m_ex.sum()) >= 10:
            mx = m_ex
        else:
            mx = shapely.contains_xy(rect, x, y)
        if int(mx.sum()) < 6:
            return None
        cands = _fit_simple_candidates(x[mx], y[mx], z[mx], rect, rng)
        best_w = _select_best_candidate(cands, int(mx.sum()), z[mx])
        wing_planes.append(best_w.wings[0])
        wing_types.append(best_w.roof_type)
        total_k += best_w.k_params

    # Choose representative simple roof type
    if "hip" in wing_types:
        rtype = "hip"
    elif "gable" in wing_types:
        rtype = "gable"
    elif "shed" in wing_types:
        rtype = "shed"
    else:
        rtype = "flat"

    cand = RoofCandidate(rtype, wing_planes, k_params=total_k, rmse=0.0, inlier_rmse=0.0)
    z_hat = cand.eval(x, y)
    full, trim = _robust_rmse(z - z_hat)
    cand.rmse = full
    cand.inlier_rmse = trim
    return cand


# ------------------------------------------------------------------ multi-level splitting


def _best_exact_1d_cut(axis_vals: np.ndarray, is_hi: np.ndarray, lo_b: float, hi_b: float) -> tuple[float, float | None]:
    """Exact O(N log N) optimal 1D threshold separating `is_hi` from `~is_hi` along `axis_vals`."""
    span = hi_b - lo_b
    if span < 2.0 or len(axis_vals) < 6:
        return 0.0, None
    order = np.argsort(axis_vals)
    sv = axis_vals[order]
    sh = is_hi[order].astype(np.int32)
    n = len(sv)
    tot_hi = int(sh.sum())
    tot_lo = n - tot_hi
    if tot_hi < 4 or tot_lo < 4:
        return 0.0, None

    hi_left = np.cumsum(sh)[:-1]
    lo_left = np.arange(1, n, dtype=np.int32) - hi_left
    hi_right = tot_hi - hi_left
    lo_right = tot_lo - lo_left
    mids = 0.5 * (sv[:-1] + sv[1:])
    valid_cut = (sv[1:] > sv[:-1] + 1e-4) & (mids >= lo_b + 0.10 * span) & (mids <= hi_b - 0.10 * span)
    if not valid_cut.any():
        return 0.0, None

    acc1 = (hi_left + lo_right) / float(n)
    acc2 = (lo_left + hi_right) / float(n)
    best_acc_arr = np.where(valid_cut, np.maximum(acc1, acc2), -1.0)
    bi = int(np.argmax(best_acc_arr))
    return float(best_acc_arr[bi]), float(mids[bi])


def _fill_cell_medians(grid: np.ndarray, cells: np.ndarray, z: np.ndarray) -> None:
    """Write each occupied cell's median, leaving empty cells untouched."""
    order = np.lexsort((z, cells))
    ordered_z = z[order]
    ids, starts, counts = np.unique(cells[order], return_index=True, return_counts=True)
    mid = starts + counts // 2
    medians = ordered_z[mid]
    even = counts % 2 == 0
    medians[even] = (medians[even] + ordered_z[mid[even] - 1]) / 2.0
    medians[np.isnan(ordered_z[starts + counts - 1])] = np.nan
    grid.ravel()[ids] = medians


def _try_multilevel_split(
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    poly: Polygon,
    single_rmse: float,
    rng: np.random.Generator,
) -> list[tuple[Polygon, RoofCandidate]] | None:
    """Detect clean vertical height steps (tower + podium, church + tower, house + 1-storey extension)."""
    if len(z) < 18 or poly.area < 25.0:
        return None
    z_span = float(np.percentile(z, 98) - np.percentile(z, 2))
    if z_span < 2.2 or single_rmse < 0.30:
        return None

    # Rasterize roof points onto a 1.0 m grid inside poly to verify a genuine sharp vertical step
    x0, y0, x1, y1 = poly.bounds
    step = 1.0
    nx = max(2, int(math.ceil((x1 - x0) / step)))
    ny = max(2, int(math.ceil((y1 - y0) / step)))
    if nx * ny > 25000:
        step = max(1.0, math.sqrt((x1 - x0) * (y1 - y0) / 16000.0))
        nx = max(2, int(math.ceil((x1 - x0) / step)))
        ny = max(2, int(math.ceil((y1 - y0) / step)))

    grid_z = np.full((ny, nx), np.nan, dtype=np.float64)
    ci = np.clip(np.floor((x - x0) / step).astype(np.int32), 0, nx - 1)
    ri = np.clip(np.floor((y - y0) / step).astype(np.int32), 0, ny - 1)
    _fill_cell_medians(grid_z, ri * nx + ci, z)

    valid = np.isfinite(grid_z)
    if int(valid.sum()) < 12:
        return None

    # Find best 2-cluster threshold by 1D Otsu / variance reduction (p03..p97 catches towers >= 4% of area)
    vals = grid_z[valid]
    cands_t = np.linspace(float(np.percentile(vals, 3)), float(np.percentile(vals, 97)), 31)
    best_t = None
    best_var = float("inf")
    for t in cands_t:
        lo = vals[vals <= t]
        hi = vals[vals > t]
        if len(lo) < 4 or len(hi) < 4:
            continue
        if float(np.median(hi) - np.median(lo)) < 1.9:
            continue
        v_within = len(lo) * float(np.var(lo)) + len(hi) * float(np.var(hi))
        if v_within < best_var:
            best_var = v_within
            best_t = float(t)

    if best_t is None:
        return None

    high_mask = valid & (grid_z > best_t)
    low_mask = valid & (grid_z <= best_t)

    # Verify this is a SHARP VERTICAL STEP (not a smooth roof slope) by checking boundary jumps!
    jumps = []
    for dr, dc in ((0, 1), (1, 0)):
        a_h = high_mask[: ny - dr, : nx - dc] & low_mask[dr:, dc:]
        b_h = low_mask[: ny - dr, : nx - dc] & high_mask[dr:, dc:]
        if a_h.any():
            jumps.append(np.abs(grid_z[: ny - dr, : nx - dc][a_h] - grid_z[dr:, dc:][a_h]))
        if b_h.any():
            jumps.append(np.abs(grid_z[: ny - dr, : nx - dc][b_h] - grid_z[dr:, dc:][b_h]))
    if not jumps:
        return None
    all_jumps = np.concatenate(jumps)
    if len(all_jumps) < 2 or float(np.median(all_jumps)) < 1.8:
        return None

    # Try clean axis-aligned splits: exact straight cut along u/v, OR embedded/corner rectangular box!
    c_pt = poly.centroid
    cx, cy = float(c_pt.x), float(c_pt.y)
    phi, _ = _dominant_wall_angles(poly)
    cp, sp = math.cos(phi), math.sin(phi)
    u, v = _project_uv(x, y, cx, cy, phi)
    is_hi = z > best_t
    is_lo = ~is_hi

    ext = np.asarray(poly.exterior.coords, dtype=np.float64)
    pu, pv = _project_uv(ext[:, 0], ext[:, 1], cx, cy, phi)
    umin, umax = float(pu.min()), float(pu.max())
    vmin, vmax = float(pv.min()), float(pv.max())
    pad = max(umax - umin, vmax - vmin) + 10.0

    def _uv_box_bng(ua: float, va: float, ub: float, vb: float) -> Polygon:
        return Polygon([
            (cx + uu * cp - vv * sp, cy + uu * sp + vv * cp)
            for uu, vv in ((ua, va), (ub, va), (ub, vb), (ua, vb))
        ])

    split_geoms: list[tuple[float, list[Polygon]]] = []

    # 1. Exact straight cut along u = u_cut or v = v_cut
    for axis_vals, lo_b, hi_b, is_u in ((u, umin, umax, True), (v, vmin, vmax, False)):
        best_acc, best_cut = _best_exact_1d_cut(axis_vals, is_hi, lo_b, hi_b)
        if best_cut is not None and best_acc >= 0.87:
            if is_u:
                g1 = poly.intersection(_uv_box_bng(umin - pad, vmin - pad, best_cut, vmax + pad))
                g2 = poly.intersection(_uv_box_bng(best_cut, vmin - pad, umax + pad, vmax + pad))
            else:
                g1 = poly.intersection(_uv_box_bng(umin - pad, vmin - pad, umax + pad, best_cut))
                g2 = poly.intersection(_uv_box_bng(umin - pad, best_cut, umax + pad, vmax + pad))
            split_geoms.append((best_acc, [g1, g2]))

    # 2. Embedded / corner axis-aligned box for high cluster (tower on podium) OR low cluster (corner extension)
    for mask_c, target in ((is_hi, is_hi), (is_lo, is_lo)):
        if int(mask_c.sum()) >= 6 and int((~mask_c).sum()) >= 6:
            uc0 = float(np.percentile(u[mask_c], 4)) - 0.3
            uc1 = float(np.percentile(u[mask_c], 96)) + 0.3
            vc0 = float(np.percentile(v[mask_c], 4)) - 0.3
            vc1 = float(np.percentile(v[mask_c], 96)) + 0.3
            # Snap near-boundary edges out past poly so we don't leave thin perimeter slivers
            if uc0 - umin < 1.0:
                uc0 = umin - pad
            if umax - uc1 < 1.0:
                uc1 = umax + pad
            if vc0 - vmin < 1.0:
                vc0 = vmin - pad
            if vmax - vc1 < 1.0:
                vc1 = vmax + pad
            in_box = (u >= uc0) & (u <= uc1) & (v >= vc0) & (v <= vc1)
            box_acc = float(np.mean(in_box == target))
            if box_acc >= 0.87:
                tbox = _uv_box_bng(uc0, vc0, uc1, vc1)
                g1 = poly.intersection(tbox)
                g2 = poly.difference(tbox)
                split_geoms.append((box_acc - 0.015, [g1, g2]))

    if not split_geoms:
        return None

    split_geoms.sort(key=lambda t: -t[0])
    min_part_area = 6.0
    for _, raw_parts in split_geoms:
        parts: list[Polygon] = []
        for g in raw_parts:
            for p in shapely.get_parts(g):
                if isinstance(p, Polygon) and p.area >= min_part_area:
                    sp_clean = simplify_footprint(p, min_edge=0.25)
                    if sp_clean is not None and sp_clean.area >= min_part_area:
                        parts.append(sp_clean)
        if len(parts) < 2 or len(parts) > 4:
            continue
        if sum(p.area for p in parts) < 0.88 * poly.area:
            continue

        fitted: list[tuple[Polygon, RoofCandidate]] = []
        se_sum = 0.0
        n_sum = 0
        ok = True
        for pi_idx, p in enumerate(parts):
            pm = shapely.contains_xy(p, x, y)
            if int(pm.sum()) < 6:
                ok = False
                break
            # Determine whether this part is high or low and drop vertical-step bleed points right on the cut
            part_is_hi = float(np.mean(is_hi[pm])) >= 0.5
            others = parts[1 - pi_idx] if len(parts) == 2 else unary_union([p for j, p in enumerate(parts) if j != pi_idx])
            near_cut = shapely.dwithin(shapely.points(x[pm], y[pm]), others, 0.50)
            wrong_side = (is_hi[pm] != part_is_hi)
            clean_local = ~(near_cut & wrong_side)
            if int(clean_local.sum()) >= 6:
                idx_p = np.flatnonzero(pm)[clean_local]
            else:
                idx_p = np.flatnonzero(pm)
            cands = _fit_simple_candidates(x[idx_p], y[idx_p], z[idx_p], p, rng)
            best_c = _select_best_candidate(cands, len(idx_p), z[idx_p])
            if best_c.inlier_rmse > 0.70:
                ok = False
                break
            fitted.append((p, best_c))
            se_sum += (best_c.inlier_rmse ** 2) * len(idx_p)
            n_sum += len(idx_p)

        if ok and n_sum > 0:
            comb_rmse = math.sqrt(se_sum / n_sum)
            if comb_rmse < 0.65 * single_rmse and (single_rmse - comb_rmse) >= 0.20:
                return fitted

    return None


# ------------------------------------------------------------------ half-plane partition & watertight mesh


def _half_plane_poly(p_i: Plane, p_j: Plane, bounds: tuple[float, float, float, float]) -> Polygon | None:
    """Return polygon covering `bounds` where `p_i(x, y) <= p_j(x, y)`."""
    # (a_i - a_j)*(x - x0) + (b_i - b_j)*(y - y0) + (c_i - c_j) <= 0
    # Re-express both planes at the same origin (p_i.x0, p_i.y0)
    x0, y0 = p_i.x0, p_i.y0
    cj_at_i = p_j.a * (x0 - p_j.x0) + p_j.b * (y0 - p_j.y0) + p_j.c
    A = p_i.a - p_j.a
    B = p_i.b - p_j.b
    C = p_i.c - cj_at_i
    norm = math.hypot(A, B)
    bx0, by0, bx1, by1 = bounds
    pad = max(bx1 - bx0, by1 - by0) * 4.0 + 100.0
    if norm < 1e-9:
        return box(bx0 - pad, by0 - pad, bx1 + pad, by1 + pad) if C <= 0 else None

    # Line A*(x - x0) + B*(y - y0) + C = 0; unit normal n = (A, B)/norm points to > 0 side
    nx, ny = A / norm, B / norm
    # Closest point on line to (x0, y0): (x0, y0) - (C/norm) * n
    lx = x0 - (C / norm) * nx
    ly = y0 - (C / norm) * ny
    # Tangent along line: t = (-ny, nx)
    tx, ty = -ny, nx
    L = pad * 2.0
    # Half-plane where n . (p - l) <= 0 lies in the -n direction
    p1 = (lx - tx * L, ly - ty * L)
    p2 = (lx + tx * L, ly + ty * L)
    p3 = (p2[0] - nx * L, p2[1] - ny * L)
    p4 = (p1[0] - nx * L, p1[1] - ny * L)
    return Polygon([p1, p2, p3, p4])


def _partition_convex_wing(poly: Polygon, planes: list[Plane]) -> list[tuple[Polygon, Plane]]:
    """Partition `poly` into exact plane regions R_i = {p_i <= p_j for all j}."""
    if len(planes) == 1:
        return [(poly, planes[0])]
    bounds = poly.bounds
    out: list[tuple[Polygon, Plane]] = []
    for i, pi in enumerate(planes):
        reg = poly
        for j, pj in enumerate(planes):
            if i == j:
                continue
            hp = _half_plane_poly(pi, pj, bounds)
            if hp is None:
                reg = Polygon()
                break
            reg = reg.intersection(hp)
            if reg.is_empty:
                break
        if reg.is_empty:
            continue
        for part in shapely.get_parts(reg):
            if isinstance(part, Polygon) and part.area > 1e-4:
                out.append((part, pi))
    return out


def _partition_candidate(poly: Polygon, cand: RoofCandidate) -> list[tuple[Polygon, Plane]]:
    """Exact polygonal partition of `poly` for `z = max_w min_p p(x, y)`."""
    faces = _partition_convex_wing(poly, cand.wings[0])
    bounds = poly.bounds
    for w_planes in cand.wings[1:]:
        w_faces = _partition_convex_wing(poly, w_planes)
        new_faces: list[tuple[Polygon, Plane]] = []
        for reg_a, pa in faces:
            for reg_b, pb in w_faces:
                ov = reg_a.intersection(reg_b)
                if ov.is_empty or ov.area <= 1e-4:
                    continue
                # Split overlap into {pa >= pb} (i.e. pb <= pa) and {pb >= pa} (i.e. pa <= pb)
                hp_a = _half_plane_poly(pb, pa, bounds)  # pb <= pa -> pa wins
                hp_b = _half_plane_poly(pa, pb, bounds)  # pa <= pb -> pb wins
                if hp_a is not None:
                    ga = ov.intersection(hp_a)
                    for part in shapely.get_parts(ga):
                        if isinstance(part, Polygon) and part.area > 1e-4:
                            new_faces.append((part, pa))
                if hp_b is not None:
                    gb = ov.intersection(hp_b)
                    for part in shapely.get_parts(gb):
                        if isinstance(part, Polygon) and part.area > 1e-4:
                            new_faces.append((part, pb))
        faces = new_faces
    return faces


def _insert_points_on_ring(
    ring_coords: list[tuple[float, float]],
    pts: np.ndarray,
    tol: float = 2e-3,
) -> list[tuple[float, float]]:
    """Insert any point from `pts` lying strictly on an edge of `ring_coords` to prevent T-junctions."""
    n = len(ring_coords)
    if n < 2 or len(pts) == 0:
        return ring_coords
    px, py = pts[:, 0], pts[:, 1]
    out: list[tuple[float, float]] = []
    for i in range(n - 1):
        ax, ay = ring_coords[i]
        bx, by = ring_coords[i + 1]
        out.append((ax, ay))
        dx, dy = bx - ax, by - ay
        len2 = dx * dx + dy * dy
        if len2 < 1e-8:
            continue
        seg_l = math.sqrt(len2)
        t = ((px - ax) * dx + (py - ay) * dy) / len2
        in_seg = (t > tol / seg_l) & (t < 1.0 - tol / seg_l)
        if not in_seg.any():
            continue
        idx = np.flatnonzero(in_seg)
        dist = np.abs((px[idx] - ax) * dy - (py[idx] - ay) * dx) / seg_l
        hit = idx[dist < tol]
        if len(hit) == 0:
            continue
        order = np.argsort(t[hit])
        for h in hit[order]:
            out.append((float(px[h]), float(py[h])))
    out.append(ring_coords[-1])
    return out


def _extract_wall_rings_from_tris(
    verts: list[tuple[int, int, int]],
    tris: list[tuple[int, int, int]],
) -> list[list[int]] | None:
    """Extract oriented wall rings directly from unmatched directed boundary half-edges of roof triangles.

    Returns `[[x, z, y, ...], ...]` (outer CCW first, then CW courtyards) or None if non-manifold.
    """
    edge_counts: dict[tuple[int, int], int] = {}
    for a, b, c in tris:
        for u, v in ((a, b), (b, c), (c, a)):
            edge_counts[(u, v)] = edge_counts.get((u, v), 0) + 1

    # Unmatched boundary half-edges
    nxt: dict[int, list[int]] = {}
    for (u, v), cnt in edge_counts.items():
        rev = edge_counts.get((v, u), 0)
        diff = cnt - rev
        if diff > 0:
            for _ in range(diff):
                nxt.setdefault(u, []).append(v)

    if not nxt:
        return None
    # Strictly manifold check: every boundary vertex has out-degree 1 (or pinch vertex handled cleanly)
    if any(len(vs) != 1 for vs in nxt.values()):
        return None

    adj = {u: vs[0] for u, vs in nxt.items()}
    visited: set[int] = set()
    loops: list[list[int]] = []
    for start in list(adj.keys()):
        if start in visited:
            continue
        cyc = []
        cur = start
        while cur not in visited:
            visited.add(cur)
            cyc.append(cur)
            if cur not in adj:
                return None
            cur = adj[cur]
        if cur != start or len(cyc) < 3:
            return None
        loops.append(cyc)

    # Sort outer ring (positive area seen from above: x east, north = -z) first, courtyards (negative) after
    def _loop_area_above(cyc: list[int]) -> float:
        s = 0.0
        m = len(cyc)
        for i in range(m):
            x0, _, z0 = verts[cyc[i]]
            x1, _, z1 = verts[cyc[(i + 1) % m]]
            s += x0 * (-z1) - x1 * (-z0)
        return 0.5 * s

    scored = [(_loop_area_above(cyc), cyc) for cyc in loops]
    outers = [s for s in scored if s[0] > 0]
    holes = [s for s in scored if s[0] < 0]
    if len(outers) != 1:
        return None

    rings: list[list[int]] = []
    for _, cyc in [outers[0], *sorted(holes, key=lambda t: t[0])]:
        flat: list[int] = []
        for vi in cyc:
            x, y, z = verts[vi]
            flat.extend((x, z, y))
        rings.append(flat)
    return rings


def _boundary_conforming_triangulate(
    poly_bng: Polygon,
    interior_xy: np.ndarray,
    z_eval_fn: Callable[[np.ndarray, np.ndarray], np.ndarray],
    frame: Frame,
    *,
    max_subdiv: int = 5,
) -> tuple[list[tuple[int, int, int]], list[tuple[int, int, int]], list[list[int]]] | None:
    """Build a 100% watertight boundary-conforming Delaunay mesh in integer-cm coordinates."""
    poly_o = orient(poly_bng, sign=1.0)
    half_cm = int(round(frame.half * 100))

    def _to_cm_ring(coords) -> list[tuple[int, int]]:
        pts = []
        xy = np.asarray(coords)[:-1]
        local = (xy - [frame.cx, frame.cy]) * [100.0, -100.0]
        snapped = np.clip(np.rint(local), -half_cm, half_cm).astype(np.int64)
        for xi, zi in snapped.tolist():
            if not pts or pts[-1] != (xi, zi):
                pts.append((xi, zi))
        while len(pts) > 1 and pts[-1] == pts[0]:
            pts.pop()
        return pts

    rings_cm: list[list[tuple[int, int]]] = [_to_cm_ring(poly_o.exterior.coords)]
    if len(rings_cm[0]) < 3:
        return None
    for hole in poly_o.interiors:
        hr = _to_cm_ring(hole.coords)
        if len(hr) >= 3:
            rings_cm.append(hr)

    # Interior vertices snapped to integer cm (keeping only unique points away from boundary vertices)
    bnd_set = {p for r in rings_cm for p in r}
    int_cm: list[tuple[int, int]] = []
    seen_int: set[tuple[int, int]] = set()
    if len(interior_xy) > 0:
        ix = np.clip(np.round((interior_xy[:, 0] - frame.cx) * 100.0).astype(np.int64), -half_cm, half_cm)
        iz = np.clip(np.round((frame.cy - interior_xy[:, 1]) * 100.0).astype(np.int64), -half_cm, half_cm)
        for xi, zi in zip(ix.tolist(), iz.tolist()):
            p = (int(xi), int(zi))
            if p not in bnd_set and p not in seen_int:
                seen_int.add(p)
                int_cm.append(p)

    # Iteratively subdivide any boundary edge missing from Delaunay (Gabriel edge recovery)
    for _ in range(max_subdiv):
        all_pts: list[tuple[int, int]] = []
        pt_to_idx: dict[tuple[int, int], int] = {}
        ring_idx: list[list[int]] = []
        for r in rings_cm:
            ri = []
            for p in r:
                if p not in pt_to_idx:
                    pt_to_idx[p] = len(all_pts)
                    all_pts.append(p)
                ri.append(pt_to_idx[p])
            ring_idx.append(ri)
        for p in int_cm:
            if p not in pt_to_idx:
                pt_to_idx[p] = len(all_pts)
                all_pts.append(p)

        if len(all_pts) < 3:
            return None
        arr = np.array(all_pts, dtype=np.float64)
        # Flip z -> -z so 2D coords are (east, north)
        pts_en = np.column_stack((arr[:, 0], -arr[:, 1]))
        try:
            tri = Delaunay(pts_en)
        except Exception:
            return None

        del_edges: set[tuple[int, int]] = set()
        for a, b, c in tri.simplices:
            ia, ib, ic = int(a), int(b), int(c)
            del_edges.add((ia, ib))
            del_edges.add((ib, ia))
            del_edges.add((ib, ic))
            del_edges.add((ic, ib))
            del_edges.add((ic, ia))
            del_edges.add((ia, ic))

        missing = False
        new_rings: list[list[tuple[int, int]]] = []
        for r, ri in zip(rings_cm, ring_idx):
            nr: list[tuple[int, int]] = []
            m = len(r)
            for i in range(m):
                p0, p1 = r[i], r[(i + 1) % m]
                u, v = ri[i], ri[(i + 1) % m]
                nr.append(p0)
                if (u, v) not in del_edges:
                    mx = (p0[0] + p1[0]) // 2
                    mz = (p0[1] + p1[1]) // 2
                    mid = (mx, mz)
                    if mid != p0 and mid != p1 and mid not in pt_to_idx:
                        nr.append(mid)
                        missing = True
            new_rings.append(nr)
        if not missing:
            break
        rings_cm = new_rings

    # Build cm polygon for exact inside-triangle centroid filter
    poly_cm = Polygon(
        [(p[0], -p[1]) for p in rings_cm[0]],
        [[(p[0], -p[1]) for p in hr] for hr in rings_cm[1:]],
    )
    if not poly_cm.is_valid:
        poly_cm = shapely.make_valid(poly_cm)

    # Filter triangles whose centroids are inside poly_cm and ensure CCW upward winding
    simps = tri.simplices
    p0 = pts_en[simps[:, 0]]
    p1 = pts_en[simps[:, 1]]
    p2 = pts_en[simps[:, 2]]
    cent = (p0 + p1 + p2) / 3.0
    inside = shapely.contains_xy(poly_cm, cent[:, 0], cent[:, 1])
    kept = simps[inside]
    if len(kept) == 0:
        return None

    # Compact to only used vertices and evaluate z
    used = np.unique(kept)
    remap = {int(old): new for new, old in enumerate(used)}
    used_xz = np.array([all_pts[int(i)] for i in used], dtype=np.int64)
    bng_x = frame.cx + used_xz[:, 0] / 100.0
    bng_y = frame.cy - used_xz[:, 1] / 100.0
    z_masl = z_eval_fn(bng_x, bng_y)
    yi = np.round((z_masl - frame.ground_min) * 100.0).astype(np.int64)

    verts: list[tuple[int, int, int]] = [
        (int(used_xz[i, 0]), int(yi[i]), int(used_xz[i, 1])) for i in range(len(used))
    ]
    tris_out: list[tuple[int, int, int]] = []
    for a, b, c in kept:
        ia, ib, ic = remap[int(a)], remap[int(b)], remap[int(c)]
        va, vb, vc = verts[ia], verts[ib], verts[ic]
        # 3D ny = (vb.z - va.z)*(vc.x - va.x) - (vb.x - va.x)*(vc.z - va.z)
        ny = (vb[2] - va[2]) * (vc[0] - va[0]) - (vb[0] - va[0]) * (vc[2] - va[2])
        if ny == 0:
            continue
        if ny < 0:
            ib, ic = ic, ib
        tris_out.append((ia, ib, ic))

    if not tris_out:
        return None
    w_rings = _extract_wall_rings_from_tris(verts, tris_out)
    if w_rings is None:
        return None
    return verts, tris_out, w_rings


def _mesh_from_plane_faces(
    poly_clip: Polygon,
    faces: list[tuple[Polygon, Plane]],
    z_eval_fn: Callable[[np.ndarray, np.ndarray], np.ndarray],
    frame: Frame,
) -> tuple[list[tuple[int, int, int]], list[tuple[int, int, int]], list[list[int]]] | None:
    """Triangulate partitioned planar roof faces cleanly in integer cm and extract exact wall rings."""
    half_cm = int(round(frame.half * 100))

    # Collect all boundary vertices across all faces so adjacent faces share identical edge splits
    all_xy_list = []
    for fp, _ in faces:
        all_xy_list.append(np.asarray(fp.exterior.coords[:-1], dtype=np.float64))
        for h in fp.interiors:
            all_xy_list.append(np.asarray(h.coords[:-1], dtype=np.float64))
    if not all_xy_list:
        return None
    all_xy = np.vstack(all_xy_list)
    # Deduplicate vertices within 1 mm
    uniq_xy = np.unique(np.round(all_xy, 3), axis=0)

    vert_map: dict[tuple[int, int], int] = {}
    verts_xz: list[tuple[int, int]] = []
    tris_raw: list[tuple[int, int, int]] = []

    def _get_vi(ex: float, ny: float) -> int:
        xi = min(half_cm, max(-half_cm, round((ex - frame.cx) * 100.0)))
        zi = min(half_cm, max(-half_cm, round((frame.cy - ny) * 100.0)))
        key = (xi, zi)
        if key not in vert_map:
            vert_map[key] = len(verts_xz)
            verts_xz.append(key)
        return vert_map[key]

    for fp, _ in faces:
        ext_c = _insert_points_on_ring(list(fp.exterior.coords), uniq_xy, tol=3e-3)
        holes_c = [_insert_points_on_ring(list(h.coords), uniq_xy, tol=3e-3) for h in fp.interiors]
        fp_conf = Polygon(ext_c, holes_c)
        if not fp_conf.is_valid:
            fp_conf = fp
        try:
            cdt = shapely.constrained_delaunay_triangles(fp_conf)
        except Exception:
            cdt = shapely.constrained_delaunay_triangles(fp)
        triangle_coords = shapely.get_coordinates(cdt).reshape(-1, 4, 2)
        for coords in triangle_coords[:, :3].tolist():
            ia = _get_vi(coords[0][0], coords[0][1])
            ib = _get_vi(coords[1][0], coords[1][1])
            ic = _get_vi(coords[2][0], coords[2][1])
            if len({ia, ib, ic}) < 3:
                continue
            ax, az = verts_xz[ia]
            bx, bz = verts_xz[ib]
            cx_v, cz_v = verts_xz[ic]
            ny = (bz - az) * (cx_v - ax) - (bx - ax) * (cz_v - az)
            if ny == 0:
                continue
            if ny < 0:
                ib, ic = ic, ib
            tris_raw.append((ia, ib, ic))

    if not tris_raw:
        return None

    # Compact used vertices and evaluate exact height on continuous roof function
    used = sorted({i for t in tris_raw for i in t})
    remap = {old: new for new, old in enumerate(used)}
    used_xz = np.array([verts_xz[i] for i in used], dtype=np.int64)
    bng_x = frame.cx + used_xz[:, 0] / 100.0
    bng_y = frame.cy - used_xz[:, 1] / 100.0
    z_masl = z_eval_fn(bng_x, bng_y)
    yi = np.round((z_masl - frame.ground_min) * 100.0).astype(np.int64)

    verts = [(int(used_xz[i, 0]), int(yi[i]), int(used_xz[i, 1])) for i in range(len(used))]
    tris = [(remap[a], remap[b], remap[c]) for a, b, c in tris_raw]

    w_rings = _extract_wall_rings_from_tris(verts, tris)
    if w_rings is not None and len(w_rings) == 1 + len(poly_clip.interiors):
        return verts, tris, w_rings

    # Rare cm-snapping degeneracy fallback: collect interior crease vertices and run boundary-conforming Delaunay
    poly_bnd = poly_clip.boundary
    well_inside = shapely.distance(poly_bnd, shapely.points(uniq_xy)) > 0.15
    int_arr = uniq_xy[well_inside & shapely.contains_xy(poly_clip, uniq_xy[:, 0], uniq_xy[:, 1])]
    return _boundary_conforming_triangulate(poly_clip, int_arr, z_eval_fn, frame)


# ------------------------------------------------------------------ complex mesh (real points, sharp edges, holes)


def _build_complex_mesh(
    poly_fit: Polygon,
    poly_clip: Polygon,
    points: PointCloud,
    frame: Frame,
    shift: tuple[float, float],
    *,
    is_ruin: bool = False,
) -> tuple[list[tuple[int, int, int]], list[tuple[int, int, int]], list[list[int]], float] | None:
    """Build a sharp median-filtered, adaptively decimated TIN of real points (<= 1500 tris), keeping roof holes."""
    dx_s, dy_s = shift
    x0, y0, x1, y1 = poly_clip.bounds
    bx0, by0, bx1, by1 = x0 - 1.5, y0 - 1.5, x1 + 1.5, y1 + 1.5

    in_bb = (
        (points.x >= bx0 + dx_s) & (points.x <= bx1 + dx_s)
        & (points.y >= by0 + dy_s) & (points.y <= by1 + dy_s)
    )
    if not in_bb.any():
        return None

    # Exclude vegetation (3-5); keep building (6), unclassified (1), and ground (2) so holes stay holes!
    cl = points.cls[in_bb]
    non_veg = (cl == 6) | (cl == 1) | (cl == 2)
    if not non_veg.any():
        return None

    px = points.x[in_bb][non_veg] - dx_s
    py = points.y[in_bb][non_veg] - dy_s
    pz = points.z[in_bb][non_veg].astype(np.float64)
    pc = cl[non_veg]

    inside = shapely.contains_xy(poly_clip, px, py)
    if int(inside.sum()) < 4:
        return None
    px, py, pz, pc = px[inside], py[inside], pz[inside], pc[inside]

    # Choose grid resolution: 0.5 m for bandos if density allows and area reasonable, else 1.0 m
    density = len(px) / max(poly_clip.area, 1.0)
    if is_ruin and density >= 2.2 and poly_clip.area <= 2500.0:
        step = 0.5
    else:
        step = 1.0
    if poly_clip.area / (step * step) > 12000:
        step = max(step, math.sqrt(poly_clip.area / 8000.0))

    nx = max(2, int(math.ceil((x1 - x0) / step)))
    ny = max(2, int(math.ceil((y1 - y0) / step)))
    grid_z = np.full((ny, nx), np.nan, dtype=np.float64)

    # Cell centres
    cx_grid = x0 + (np.arange(nx) + 0.5) * step
    cy_grid = y0 + (np.arange(ny) + 0.5) * step
    gx, gy = np.meshgrid(cx_grid, cy_grid)
    in_poly_grid = shapely.contains_xy(poly_clip, gx, gy)

    # Sharp per-cell median: prefer class 6+1 if >= 2 roof points exist in the cell, else median of all non-veg
    ci = np.clip(np.floor((px - x0) / step).astype(np.int32), 0, nx - 1)
    ri = np.clip(np.floor((py - y0) / step).astype(np.int32), 0, ny - 1)
    cid = ri * nx + ci
    lx_p, lz_p = frame.to_local(px, py)
    g_p = frame.ground_at(lx_p, lz_p).astype(np.float64) + float(frame.ground_min)
    roof = (pc == 6) | ((pc == 1) & (pz >= g_p + 0.5))
    roof_counts = np.bincount(cid[roof], minlength=nx * ny)
    keep = roof | (roof_counts[cid] < (2 if is_ruin else 1))
    _fill_cell_medians(grid_z, cid[keep], pz[keep])

    valid = np.isfinite(grid_z)
    if int(valid.sum()) < 2:
        return None

    # Fill empty interior cells by nearest valid cell (keeps edges sharp without smoothing holes!)
    nan_mask = ~valid
    if nan_mask.any():
        nn_idx = distance_transform_edt(nan_mask, return_distances=False, return_indices=True)
        grid_filled = grid_z[nn_idx[0], nn_idx[1]]
    else:
        grid_filled = grid_z

    def _sample_grid_z(bx: np.ndarray, by: np.ndarray) -> np.ndarray:
        cc = np.clip(np.floor((bx - x0) / step).astype(np.int32), 0, nx - 1)
        rr = np.clip(np.floor((by - y0) / step).astype(np.int32), 0, ny - 1)
        return grid_filled[rr, cc]

    # Sample footprint boundary with adaptive height-aware vertices (keeps sharp height jumps along ruin walls)
    poly_o = orient(poly_clip, sign=1.0)

    def _sample_ring_adaptive(ring_coords) -> list[tuple[float, float]]:
        pts_out: list[tuple[float, float]] = []
        rc = list(ring_coords)
        for i in range(len(rc) - 1):
            ax, ay = rc[i]
            bx, by = rc[i + 1]
            pts_out.append((ax, ay))
            seg_len = math.hypot(bx - ax, by - ay)
            if seg_len <= step * 1.5:
                continue
            n_sub = max(2, int(math.ceil(seg_len / max(step, 1.0))))
            ts = np.linspace(0.0, 1.0, n_sub + 1)
            sx = ax + ts * (bx - ax)
            sy = ay + ts * (by - ay)
            sz_edge = _sample_grid_z(sx, sy)
            # 1D Douglas-Peucker on (t, z) with 0.25 m vertical tolerance
            keep_idx = _dp_1d(ts * seg_len, sz_edge, tol=0.25)
            for ki in keep_idx[1:-1]:
                pts_out.append((float(sx[ki]), float(sy[ki])))
        return pts_out

    ext_pts = _sample_ring_adaptive(poly_o.exterior.coords)
    hole_pts = [_sample_ring_adaptive(h.coords) for h in poly_o.interiors]
    poly_sampled = Polygon(ext_pts, hole_pts)
    if not poly_sampled.is_valid:
        poly_sampled = poly_o

    # Candidate interior grid points strictly inside poly_sampled (away from boundary by >= 0.4*step)
    inner_poly = poly_sampled.buffer(-0.4 * step)
    if inner_poly.is_empty:
        cand_xy = np.empty((0, 2), dtype=np.float64)
        cand_z = np.empty(0, dtype=np.float64)
    else:
        cand_mask = in_poly_grid & valid & shapely.contains_xy(inner_poly, gx, gy)
        cand_xy = np.column_stack((gx[cand_mask], gy[cand_mask]))
        cand_z = grid_z[cand_mask]

    # Greedy VIP point insertion: concentrate vertices where mesh error is highest (sharp ridges/holes),
    # use very few triangles on flat zones, stay strictly under MAX_COMPLEX_TRIS!
    n_bnd = len(ext_pts) + sum(len(h) for h in hole_pts)
    # Euler formula: T <= 2*V_int + V_bnd + 2*H - 2 -> budget interior vertices safely
    max_int_verts = max(0, (MAX_COMPLEX_TRIS - n_bnd - 60) // 2)

    selected_idx: list[int] = []
    if len(cand_xy) > 0 and max_int_verts > 0:
        bnd_xy = np.vstack([
            np.asarray(poly_sampled.exterior.coords[:-1], dtype=np.float64),
            *[np.asarray(h.coords[:-1], dtype=np.float64) for h in poly_sampled.interiors],
        ])
        bnd_z = _sample_grid_z(bnd_xy[:, 0], bnd_xy[:, 1])
        used_mask = np.zeros(len(cand_xy), dtype=bool)
        err_tol = 0.15 if is_ruin else 0.20

        # Batch greedy refinement (up to 30 rounds, fast vectorized barycentric interpolation)
        for _ in range(30):
            if len(selected_idx) >= max_int_verts:
                break
            cur_xy = np.vstack([bnd_xy, cand_xy[selected_idx]]) if selected_idx else bnd_xy
            cur_z = np.concatenate([bnd_z, cand_z[selected_idx]]) if selected_idx else bnd_z
            if len(cur_xy) < 3:
                break
            try:
                dt = Delaunay(cur_xy)
            except Exception:
                break
            rem = np.flatnonzero(~used_mask)
            if len(rem) == 0:
                break
            qxy = cand_xy[rem]
            simp = dt.find_simplex(qxy)
            ok_s = simp >= 0
            if not ok_s.any():
                break
            rem_ok = rem[ok_s]
            s_ok = simp[ok_s]
            # Barycentric coordinates
            T = dt.transform[s_ok, :2]
            r = qxy[ok_s] - dt.transform[s_ok, 2]
            b01 = np.einsum("ijk,ik->ij", T, r)
            b2 = 1.0 - b01[:, 0] - b01[:, 1]
            v_idx = dt.simplices[s_ok]
            z_interp = (
                b01[:, 0] * cur_z[v_idx[:, 0]]
                + b01[:, 1] * cur_z[v_idx[:, 1]]
                + b2 * cur_z[v_idx[:, 2]]
            )
            errs = np.abs(cand_z[rem_ok] - z_interp)
            max_e = float(errs.max())
            if max_e < err_tol:
                break

            # Insert up to batch_k spatially separated top-error points
            batch_k = min(24, max_int_verts - len(selected_idx))
            order_e = np.argsort(errs)[::-1]
            # Remove neighbours of each accepted high-error point in one pass.
            candidates = rem_ok[order_e[errs[order_e] >= err_tol]]
            added: list[int] = []
            min_sep2 = (step * 1.4) ** 2
            while len(candidates) and len(added) < batch_k:
                pt_i = int(candidates[0])
                added.append(pt_i)
                candidates = candidates[1:]
                dist2 = np.sum((cand_xy[candidates] - cand_xy[pt_i]) ** 2, axis=1)
                candidates = candidates[dist2 >= min_sep2]
            if not added:
                added.append(int(rem_ok[order_e[0]]))
            used_mask[added] = True
            selected_idx.extend(added)

    int_final = cand_xy[selected_idx] if selected_idx else np.empty((0, 2), dtype=np.float64)

    # Final boundary-conforming triangulation; enforce hard MAX_COMPLEX_TRIS cap
    mesh = _boundary_conforming_triangulate(poly_sampled, int_final, _sample_grid_z, frame)
    while mesh is not None and len(mesh[1]) > MAX_COMPLEX_TRIS and len(int_final) > 0:
        int_final = int_final[: int(len(int_final) * 0.75)]
        mesh = _boundary_conforming_triangulate(poly_sampled, int_final, _sample_grid_z, frame)
    if mesh is None:
        return None

    verts, tris, w_rings = mesh
    # Compute RMSE of the published complex mesh against actual points
    b_tmp = {
        "v": [c for vt in verts for c in vt],
        "f": [i for t in tris for i in t],
    }
    lx, lz = frame.to_local(px, py)
    y_pred = evaluate_building_roof_y(b_tmp, lx, lz)
    ok_y = np.isfinite(y_pred)
    if ok_y.any():
        y_true = pz[ok_y] - float(frame.ground_min)
        rmse = float(np.sqrt(np.mean((y_true - y_pred[ok_y]) ** 2)))
    else:
        rmse = 0.0
    return verts, tris, w_rings, rmse


def _dp_1d(s: np.ndarray, y: np.ndarray, tol: float) -> list[int]:
    """1D Douglas-Peucker returning kept indices on `(s, y)`."""
    n = len(s)
    if n <= 2:
        return list(range(n))
    keep = np.zeros(n, dtype=bool)
    keep[0] = True
    keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        if b - a <= 1:
            continue
        ds = s[b] - s[a]
        if ds <= 1e-9:
            continue
        t = (s[a + 1 : b] - s[a]) / ds
        y_lin = y[a] + t * (y[b] - y[a])
        err = np.abs(y[a + 1 : b] - y_lin)
        best_rel = int(np.argmax(err))
        if float(err[best_rel]) > tol:
            mid = a + 1 + best_rel
            keep[mid] = True
            stack.append((a, mid))
            stack.append((mid, b))
    return np.flatnonzero(keep).tolist()


# ------------------------------------------------------------------ building assembly & evaluation


def _assemble_building(
    *,
    roof_type: str,
    cls: str,
    subtype: str,
    name: str,
    num_floors: float | None,
    is_ruin: bool,
    poly_clip: Polygon,
    verts: list[tuple[int, int, int]],
    tris: list[tuple[int, int, int]],
    w_rings: list[list[int]],
    frame: Frame,
    err_m: float | None,
    est: bool,
) -> dict:
    base_cm = int(round(_wall_base_y(poly_clip, frame) * 100.0))
    all_vy = [vt[1] for vt in verts]
    wall_ys = [ring[i + 2] for ring in w_rings for i in range(0, len(ring), 3)]
    ridge_cm = int(max(all_vy))
    if roof_type == "flat":
        eave_cm = ridge_cm
    elif roof_type == "complex":
        above = [y for y in wall_ys if y >= base_cm + 50]
        eave_cm = int(round(float(np.percentile(above, 25)))) if above else int(min(wall_ys))
        eave_cm = min(eave_cm, ridge_cm)
    else:
        eave_cm = int(min(wall_ys))
        eave_cm = min(eave_cm, ridge_cm)

    if ridge_cm - base_cm < (20 if is_ruin else 100):
        return None  # the laser saw no building on this outline (gone, or never more than a slab)
    height_m = max(1.0, (ridge_cm - base_cm) / 100.0)
    mat = classify_material(
        cls, name=name, area_m2=poly_clip.area, height_m=height_m,
        num_floors=num_floors, is_ruin=is_ruin, subtype=subtype,
    )

    out: dict = {
        "t": roof_type,
        "k": cls if isinstance(cls, str) else "",
        "m": mat,
        "base": base_cm,
        "eave": eave_cm,
        "ridge": ridge_cm,
    }
    if est:
        out["est"] = 1
    else:
        out["err"] = int(round(max(0.0, err_m or 0.0) * 100.0))
    out["v"] = [int(c) for vt in verts for c in vt]
    out["f"] = [int(i) for t in tris for i in t]
    out["w"] = w_rings
    return out


def _make_flat_estimated(
    poly_clip: Polygon,
    frame: Frame,
    *,
    cls: str,
    subtype: str,
    name: str,
    height: float | None,
    num_floors: float | None,
    is_ruin: bool,
) -> dict | None:
    est_h = estimate_building_height(poly_clip, cls=cls, height=height, num_floors=num_floors)
    coords = np.asarray(poly_clip.exterior.coords, dtype=np.float64)
    lx, lz = frame.to_local(coords[:, 0], coords[:, 1])
    g_vals = frame.ground_at(lx, lz).astype(np.float64)
    roof_y = max(float(np.median(g_vals)) + est_h, float(np.max(g_vals)) + 1.5)
    z_masl = roof_y + float(frame.ground_min)
    p = Plane(0.0, 0.0, z_masl, float(poly_clip.centroid.x), float(poly_clip.centroid.y))
    mesh = _mesh_from_plane_faces(poly_clip, [(poly_clip, p)], lambda ex, ny: np.full_like(ex, z_masl), frame)
    if mesh is None:
        return None
    verts, tris, w_rings = mesh
    return _assemble_building(
        roof_type="flat", cls=cls, subtype=subtype, name=name, num_floors=num_floors,
        is_ruin=is_ruin, poly_clip=poly_clip, verts=verts, tris=tris, w_rings=w_rings,
        frame=frame, err_m=None, est=True,
    )


def _deterministic_seed(poly: Polygon, base_seed: int) -> int:
    c = poly.centroid
    key = f"{base_seed}:{round(c.x, 1)}:{round(c.y, 1)}:{round(poly.area, 1)}".encode()
    return int.from_bytes(hashlib.blake2b(key, digest_size=4).digest(), "little")


SURE_AREA_M2, SURE_PER_M2 = 1000.0, 0.7


def _has_usable_points(
    hag: np.ndarray,
    n_c6: int,
    poly_fit: Polygon,
    src: str,
    *,
    cls: str,
    height: float | None,
    num_floors: float | None,
    is_ruin: bool,
) -> bool:
    """True when footprint has enough valid class-6/1 LiDAR points to measure instead of estimating."""
    if src == "none" or len(hag) < MIN_POINTS:
        return False
    if not (n_c6 >= MIN_C6_POINTS or (n_c6 >= 2 and n_c6 / len(hag) >= MIN_C6_SHARE)):
        return False
    # A big outline covered in building points is as tall as they say, whatever the map thinks (a 45 m stadium
    # mapped as 14 m). Small ones may lie under a bridge deck or a crane.
    sure = poly_fit.area >= SURE_AREA_M2 and n_c6 >= 0.8 * len(hag) and n_c6 >= SURE_PER_M2 * poly_fit.area
    if not is_ruin:
        p90_h = float(np.percentile(hag, 90))
        est_h = estimate_building_height(poly_fit, cls=cls, height=height, num_floors=num_floors)
        mapped = float(height) if height is not None and not pd.isna(height) else np.nan
        if p90_h < 1.5 or (
            not sure and p90_h > max(3.0 * est_h, est_h + 25.0)
            and not (np.isfinite(mapped) and mapped > 0.5 * p90_h)
        ):
            return False
    return True


def _fit_single_polygon(
    poly_raw: Polygon,
    points: PointCloud,
    frame: Frame,
    *,
    cls: str,
    subtype: str,
    name: str,
    height: float | None,
    num_floors: float | None,
    is_ruin: bool,
    shift: tuple[float, float],
    seed: int,
    outliers: _RoofOutliers | None,
) -> list[dict]:
    sq_box = box(*frame.bounds)
    # Fit on padded footprint so border-crossing roofs keep their true ridge/eave geometry
    pad_box = box(
        frame.bounds[0] - 8.0, frame.bounds[1] - 8.0,
        frame.bounds[2] + 8.0, frame.bounds[3] + 8.0,
    )
    poly_fit = simplify_footprint(poly_raw.intersection(pad_box))
    clipped_geom = poly_raw.intersection(sq_box)
    clip_parts = [
        sp for g in shapely.get_parts(clipped_geom)
        if isinstance(g, Polygon)
        for sp in [simplify_footprint(g)]
        if sp is not None
    ]
    if not clip_parts:
        return []
    if poly_fit is None:
        poly_fit = clip_parts[0]

    # Select roof points inside footprint
    px, py, pz, n_c6, hag = _select_roof_points(poly_fit, points, frame, shift, is_ruin=is_ruin, outliers=outliers)

    usable = _has_usable_points(
        hag, n_c6, poly_fit, points.src,
        cls=cls, height=height, num_floors=num_floors, is_ruin=is_ruin,
    )

    if not usable:
        out = []
        for cp_g in clip_parts:
            b = _make_flat_estimated(
                cp_g, frame, cls=cls, subtype=subtype, name=name,
                height=height, num_floors=num_floors, is_ruin=is_ruin,
            )
            if b is not None:
                out.append(b)
        return out

    # Ruins / bandos always use the real-points complex mesh (keeps holes & collapsed roofs!)
    if is_ruin:
        out = []
        for cp_g in clip_parts:
            cmesh = _build_complex_mesh(poly_fit, cp_g, points, frame, shift, is_ruin=True)
            if cmesh is not None:
                verts, tris, w_rings, rmse = cmesh
                out.append(_assemble_building(
                    roof_type="complex", cls=cls, subtype=subtype, name=name, num_floors=num_floors,
                    is_ruin=True, poly_clip=cp_g, verts=verts, tris=tris, w_rings=w_rings,
                    frame=frame, err_m=rmse, est=False,
                ))
            else:
                b = _make_flat_estimated(
                    cp_g, frame, cls=cls, subtype=subtype, name=name,
                    height=height, num_floors=num_floors, is_ruin=True,
                )
                if b is not None:
                    out.append(b)
        return out

    rng = np.random.default_rng(_deterministic_seed(poly_fit, seed))

    # 1. Fit simple candidates (flat, shed, gable, hip) + L/T-shape
    cands = _fit_simple_candidates(px, py, pz, poly_fit, rng)
    lt_cand = _fit_lt_shape(px, py, pz, poly_fit, rng)
    if lt_cand is not None:
        cands.append(lt_cand)
    best = _select_best_candidate(cands, len(pz), pz)

    # 2. Check for clean multi-level building split (tower + podium, church + tower)
    ml_parts = _try_multilevel_split(px, py, pz, poly_fit, best.inlier_rmse, rng)
    if ml_parts is not None:
        out = []
        for part_poly, part_cand in ml_parts:
            part_clip_geom = part_poly.intersection(sq_box)
            for g in shapely.get_parts(part_clip_geom):
                if not isinstance(g, Polygon):
                    continue
                sp = simplify_footprint(g, min_edge=0.25)
                if sp is None:
                    continue
                faces = _partition_candidate(sp, part_cand)
                mesh = _mesh_from_plane_faces(sp, faces, part_cand.eval, frame)
                if mesh is None:
                    continue
                verts, tris, w_rings = mesh
                out.append(_assemble_building(
                    roof_type=part_cand.roof_type, cls=cls, subtype=subtype, name=name,
                    num_floors=num_floors, is_ruin=False, poly_clip=sp,
                    verts=verts, tris=tris, w_rings=w_rings,
                    frame=frame, err_m=part_cand.rmse, est=False,
                ))
        if out:
            return out

    # 3. Complex fallback when best simple fit still has RMSE > 1.0 m
    if best.rmse > COMPLEX_RMSE_M:
        out = []
        for cp_g in clip_parts:
            cmesh = _build_complex_mesh(poly_fit, cp_g, points, frame, shift, is_ruin=False)
            if cmesh is not None:
                verts, tris, w_rings, rmse = cmesh
                out.append(_assemble_building(
                    roof_type="complex", cls=cls, subtype=subtype, name=name, num_floors=num_floors,
                    is_ruin=False, poly_clip=cp_g, verts=verts, tris=tris, w_rings=w_rings,
                    frame=frame, err_m=rmse, est=False,
                ))
        if out:
            return out

    # 4. Clip parametric roof to the square and build exact watertight mesh
    out = []
    for cp_g in clip_parts:
        faces = _partition_candidate(cp_g, best)
        mesh = _mesh_from_plane_faces(cp_g, faces, best.eval, frame)
        if mesh is None:
            continue
        verts, tris, w_rings = mesh
        out.append(_assemble_building(
            roof_type=best.roof_type, cls=cls, subtype=subtype, name=name, num_floors=num_floors,
            is_ruin=False, poly_clip=cp_g, verts=verts, tris=tris, w_rings=w_rings,
            frame=frame, err_m=best.rmse, est=False,
        ))
    return out


def fit_building(
    footprint: Polygon | MultiPolygon,
    points: PointCloud,
    frame: Frame,
    *,
    cls: str = "",
    subtype: str = "",
    name: str = "",
    height: float | None = None,
    num_floors: float | None = None,
    is_ruin: bool = False,
    shift: tuple[float, float] | None = None,
    seed: int = 0,
    _outliers: _RoofOutliers | None = None,
) -> list[dict]:
    """Fit one building footprint (Polygon or MultiPolygon) and return 0+ scene3d 'b' dicts."""
    if footprint is None or footprint.is_empty:
        return []
    parts = [g for g in shapely.get_parts(footprint) if isinstance(g, Polygon) and g.area >= MIN_PART_AREA_M2]
    if not parts:
        return []
    if shift is None:
        shift = estimate_registration_shift(parts, points)
    cls_str = "" if cls is None or (isinstance(cls, float) and math.isnan(cls)) else str(cls)
    sub_str = "" if subtype is None or (isinstance(subtype, float) and math.isnan(subtype)) else str(subtype)
    name_str = "" if name is None or (isinstance(name, float) and math.isnan(name)) else str(name)
    out: list[dict] = []
    for p in parts:
        out.extend(
            _fit_single_polygon(
                p, points, frame, cls=cls_str, subtype=sub_str, name=name_str,
                height=height, num_floors=num_floors, is_ruin=is_ruin, shift=shift, seed=seed, outliers=_outliers,
            )
        )
    return [b for b in out if b is not None]


# ------------------------------------------------------------------ scene-level fitting & evaluation


def _mark_ruin_indices(
    sub_gdf: gpd.GeoDataFrame,
    bando_points: list[tuple[float, float, dict]] | None,
    classes: np.ndarray,
    names: np.ndarray,
) -> set[int]:
    """Identify which rows in `sub_gdf` correspond to ruins/bandos from `bandos.geojson`."""
    ruins: set[int] = set()
    if len(sub_gdf) == 0:
        return ruins
    # Direct class/name tags
    for pos, (cls, name) in enumerate(zip(classes, names)):
        c = str(cls or "").lower()
        nm = str(name or "")
        if c in _RUIN_CLASSES or (nm and _RUIN_NAME_RE.search(nm)):
            ruins.add(pos)

    if not bando_points:
        return ruins

    geoms = sub_gdf.geometry.values
    index = sub_gdf.sindex
    for bx, by, props in bando_points:
        pt = shapely.Point(bx, by)
        near = np.sort(index.query(pt, predicate="dwithin", distance=6.0))
        if not len(near):
            continue
        nearest = int(near[np.argmin(shapely.distance(geoms[near], pt))])
        ruins.add(nearest)
        # If bandos.geojson marks a multi-building ruin cluster (`b > 1`), expand within 20 m
        b_cnt = props.get("b") if isinstance(props, dict) else None
        if b_cnt and int(b_cnt) > 1:
            cluster = {nearest}
            frontier = [nearest]
            while frontier and len(cluster) < int(b_cnt) + 2:
                cur = frontier.pop()
                g_cur = geoms[cur]
                for j in np.sort(index.query(g_cur, predicate="dwithin", distance=22.0)):
                    if j in cluster:
                        continue
                    c_j = str(classes[j] or "").lower()
                    if c_j in _HOUSE_CLASSES:
                        continue
                    cluster.add(j)
                    frontier.append(j)
            ruins |= cluster
    return ruins


def fit_scene_buildings(
    footprints_gdf: gpd.GeoDataFrame,
    points: PointCloud,
    frame: Frame,
    *,
    bando_points: list[tuple[float, float, dict]] | None = None,
    seed: int = 0,
    holdout_frac: float = 0.0,
    use_registration: bool = True,
) -> tuple[list[dict], dict]:
    """Fit all buildings intersecting `frame.bounds`, returning `(buildings_list, stats_dict)`."""
    sq_box = box(*frame.bounds)
    if len(footprints_gdf) == 0:
        return [], {
            "footprints": 0, "buildings": 0, "measured": 0, "measured_footprints": 0, "with_points": 0,
            "measured_pct": 0.0, "measured_of_with_pts_pct": 100.0, "types": {},
            "median_err_cm": None, "p90_err_cm": None, "reg_shift_m": [0.0, 0.0],
        }

    if hasattr(footprints_gdf, "sindex") and footprints_gdf.sindex is not None:
        idx = footprints_gdf.sindex.query(sq_box, predicate="intersects")
        sub = footprints_gdf.iloc[np.sort(idx)]
    else:
        sub = footprints_gdf[footprints_gdf.geometry.intersects(sq_box)]

    if len(sub) == 0:
        return [], {
            "footprints": 0, "buildings": 0, "measured": 0, "measured_footprints": 0, "with_points": 0,
            "measured_pct": 0.0, "measured_of_with_pts_pct": 100.0, "types": {},
            "median_err_cm": None, "p90_err_cm": None, "reg_shift_m": [0.0, 0.0],
        }

    # Optional deterministic holdout split for independent RMSE evaluation
    fit_pts = points
    eval_pts = None
    if holdout_frac > 0.0 and len(points) > 0:
        hrng = np.random.default_rng(seed + 99991)
        is_hold = hrng.random(len(points)) < holdout_frac
        fit_pts = PointCloud(
            x=points.x[~is_hold], y=points.y[~is_hold],
            z=points.z[~is_hold], cls=points.cls[~is_hold],
            src=points.src, year=points.year,
        )
        eval_pts = PointCloud(
            x=points.x[is_hold], y=points.y[is_hold],
            z=points.z[is_hold], cls=points.cls[is_hold],
            src=points.src, year=points.year,
        )

    # Neighbourhood registration shift across all buildings in the square
    shift = estimate_registration_shift(sub.geometry.values, fit_pts) if use_registration else (0.0, 0.0)
    def column(key, default):
        return sub[key].to_numpy() if key in sub else np.full(len(sub), default, dtype=object)

    classes, names = column("class", ""), column("name", "")
    ruin_rows = _mark_ruin_indices(sub, bando_points, classes, names)
    fit_index = PointCloudIndex(fit_pts)
    eval_index = PointCloudIndex(eval_pts) if eval_pts is not None else None
    # Include the 4 m detailed-mesh neighbourhood and shifted roof lookups.
    point_pad = 5.0 + max(abs(shift[0]), abs(shift[1]))

    buildings: list[dict] = []
    n_with_pts = 0
    n_measured_fp = 0
    hold_sq_err_roof = []
    hold_sq_err_box = []

    records = zip(sub.geometry.values, classes, column("subtype", ""), names, column("height", None),
                  column("num_floors", None))
    for pos, (geom, cls, subtype, name, height, num_floors) in enumerate(records):
        if geom is None or geom.is_empty:
            continue
        is_ruin = pos in ruin_rows

        # Track whether this footprint actually has usable LiDAR points (for >=90% measured metric)
        clipped = geom.intersection(sq_box)
        if clipped.is_empty or clipped.area < MIN_PART_AREA_M2:
            continue
        bounds = geom.bounds
        local_points = fit_index.slice(bounds, pad=point_pad)
        outliers = _RoofOutliers()

        # Check raw point availability inside the footprint (shifted)
        p_check = max(shapely.get_parts(geom), key=lambda g: g.area) if isinstance(geom, MultiPolygon) else geom
        cls_s = "" if cls is None or (isinstance(cls, float) and math.isnan(cls)) else str(cls)
        if isinstance(p_check, Polygon):
            _, _, fz, nc6_c, hag = _select_roof_points(
                p_check, local_points, frame, shift, is_ruin=is_ruin, outliers=outliers,
            )
            has_pts = _has_usable_points(
                hag, nc6_c, p_check, local_points.src,
                cls=cls_s, height=height, num_floors=num_floors, is_ruin=is_ruin,
            )
        else:
            has_pts = False
        if has_pts:
            n_with_pts += 1

        bs = fit_building(
            geom, local_points, frame, cls=cls, subtype=subtype, name=name,
            height=height, num_floors=num_floors, is_ruin=is_ruin, shift=shift, seed=seed, _outliers=outliers,
        )
        if not bs:
            continue
        bs = _detail_if_better(bs, geom, clipped, local_points, frame, shift, is_ruin)
        if any("est" not in b for b in bs):
            n_measured_fp += 1
        buildings.extend(bs)

        # Independent held-out evaluation vs flat box (p90 height)
        if eval_index is not None and any("est" not in b for b in bs) and isinstance(p_check, Polygon) and len(fz) >= 4:
            local_eval = eval_index.slice(bounds, pad=point_pad)
            ex, ey, ez, _, _ = _select_roof_points(p_check, local_eval, frame, shift, is_ruin=is_ruin)
            if len(ex) >= 2:
                # Fit-set p90 flat box height (what the old flat box draws)
                p90_y = float(np.percentile(fz, 90)) - float(frame.ground_min)
                lx, lz = frame.to_local(ex, ey)
                y_true = ez - float(frame.ground_min)
                y_roof = np.full(len(ex), np.nan, dtype=np.float64)
                for b in bs:
                    yp = evaluate_building_roof_y(b, lx, lz)
                    m = np.isfinite(yp)
                    y_roof[m] = np.where(np.isnan(y_roof[m]), yp[m], np.maximum(y_roof[m], yp[m]))
                ok = np.isfinite(y_roof)
                if ok.any():
                    hold_sq_err_roof.append((y_true[ok] - y_roof[ok]) ** 2)
                    hold_sq_err_box.append((y_true[ok] - p90_y) ** 2)

    # Summary stats
    type_counts: dict[str, int] = {}
    errs_cm = []
    measured_b = 0
    for b in buildings:
        type_counts[b["t"]] = type_counts.get(b["t"], 0) + 1
        if "est" not in b:
            measured_b += 1
            errs_cm.append(b["err"])

    stats: dict = {
        "footprints": int(len(sub)),
        "buildings": len(buildings),
        "measured": measured_b,
        "measured_footprints": n_measured_fp,
        "with_points": n_with_pts,
        "measured_pct": round(100.0 * measured_b / max(1, len(buildings)), 1),
        "measured_of_with_pts_pct": round(100.0 * n_measured_fp / max(1, n_with_pts), 1) if n_with_pts else 100.0,
        "types": type_counts,
        "median_err_cm": round(float(np.median(errs_cm)), 1) if errs_cm else None,
        "p90_err_cm": round(float(np.percentile(errs_cm, 90)), 1) if errs_cm else None,
        "reg_shift_m": [round(shift[0], 3), round(shift[1], 3)],
    }
    if hold_sq_err_roof:
        hr = np.concatenate(hold_sq_err_roof)
        hb = np.concatenate(hold_sq_err_box)
        stats["holdout_pts"] = int(len(hr))
        stats["holdout_rmse_m"] = round(float(np.sqrt(np.mean(hr))), 3)
        stats["holdout_flatbox_rmse_m"] = round(float(np.sqrt(np.mean(hb))), 3)
    return buildings, stats


DETAIL_ERR_CM = 45      # a simple roof this far off the points gets a second opinion from pointmesh.py...
DETAIL_GAIN = 0.85      # ...which must be clearly closer to win: more surfaces always fit a little better
DETAIL_AREA_M2 = 40.0
HOUSE_M2 = 220.0        # a house: a clean roof reads better than many small pieces, so it takes a bad misfit...
HOUSE_ERR_CM, HOUSE_GAIN = 75, 0.65
# A "complex" roof is a fine sheet laid over the points: close to them because it follows the noise too, and it looks like
# crumpled foil. Real flat surfaces take its place even when they sit this much further off.
DRAPE_SLACK, DRAPE_OK_M, DRAPE_MORE_M = 1.6, 0.5, 0.35
LOST_M, LOST_POINTS = 2.5, 8      # ...but never at the price of a tower, a spire or a missing piece...
FLOOR_SHARE = 0.01      # ...unless the sheet roofs over open ground (a yard, a pitch): then a little may go there, by how much ground opens up
LOW_SHARE = 0.015       # a corner this small may come out too high: nobody sees it next to a crumpled roof
PLANT_M, PLANT_THIN_M, PLANT_POINTS = 4.0, 3.4, 40   # a box (or a narrow stack) no taller or bigger than this on a flat roof isn't lost: rooftops.py measures it and puts it back
FLOOR_NEAR_M = 1.5      # points with bare ground this close by are strays over the yard: the laser can't reach the ground under a tower


def _detail_if_better(bs, geom, clipped, points, frame, shift, is_ruin):
    """Swap a standard roof for the building's real surfaces (pointmesh.py) where that measures better:
    ruins, industry, churches, anything the standard shapes don't fit."""
    if points.src != "laz" or "est" in bs[0] or geom.area < DETAIL_AREA_M2:
        return bs
    small = geom.area < HOUSE_M2 and not is_ruin
    worst = max(b.get("err", 0) for b in bs)
    draped = not is_ruin and any(b["t"] == "complex" for b in bs) and not any("est" in b for b in bs)
    if not (is_ruin or draped or worst > (HOUSE_ERR_CM if small else DETAIL_ERR_CM)):
        return bs
    x0, y0, x1, y1 = geom.bounds
    m = (points.cls == 6) & (points.x > x0 - 3) & (points.x < x1 + 3) & (points.y > y0 - 3) & (points.y < y1 + 3)
    x, y, z = points.x[m] - shift[0], points.y[m] - shift[1], points.z[m]
    m = shapely.contains_xy(clipped.buffer(-0.5), x, y)
    if m.sum() < 12:
        return bs
    from . import pointmesh

    lx, lz = frame.to_local(x[m], y[m])
    y_true = z[m] - frame.ground_min

    def tops(parts):
        top = np.full(len(lx), np.nan)
        for b in parts:
            top = np.fmax(top, evaluate_building_roof_y(b, lx, lz))
        return top

    def off(top):
        # a roof point with no roof under it is a miss too, not a free pass
        return float(np.sqrt(np.mean(np.where(np.isfinite(top), np.clip(top - y_true, -3, 3), 2.0) ** 2)))

    was = tops(bs)
    now = off(was)
    gain = (HOUSE_GAIN if small else DETAIL_GAIN) * now
    held = np.abs(was - y_true) < 1.25
    apart, near = cKDTree(np.c_[lx, lz]).query(np.c_[lx, lz], k=min(7, len(lx)))
    m = (points.cls == 2) & (points.x > x0 - 3) & (points.x < x1 + 3) & (points.y > y0 - 3) & (points.y < y1 + 3)
    gx, gy = points.x[m] - shift[0], points.y[m] - shift[1]
    m = shapely.contains_xy(clipped.buffer(-1.5), gx, gy)
    floor = frame.to_local(gx[m], gy[m])

    def roofed(parts):
        """Which points on the ground inside the outline have a roof drawn over them."""
        over = np.zeros(len(floor[0]), bool)
        for b in parts if len(over) else ():
            over |= np.isfinite(evaluate_building_roof_y(b, *floor))
        return over

    def accept(parts):
        top = tops(parts)
        err = off(top)
        if not draped:
            return err < gain
        if err >= max(gain, min(max(now * DRAPE_SLACK, DRAPE_OK_M), now + DRAPE_MORE_M)):
            return False
        # points along an edge miss by a storey for a few centimetres sideways; a lost tower is a clump of them
        lost = held & ~(np.abs(top - y_true) < LOST_M)
        clump = np.flatnonzero(lost & (np.where(apart < 2.5, lost[near], False).mean(axis=1) > 0.7))
        if len(clump) < LOST_POINTS:
            return True
        spare = max(LOST_POINTS, LOW_SHARE * len(lx), FLOOR_SHARE * np.count_nonzero(roofed(bs) & ~roofed(parts)))
        i, j = cKDTree(np.c_[lx, lz][clump]).query_pairs(2.0, output_type="ndarray").reshape(-1, 2).T
        _, piece = connected_components(coo_matrix((np.ones(len(i)), (i, j)), (len(clump), len(clump))), directed=False)
        # a tower stands above what takes its place, or, where nothing does, above the roof around it: none of those may go
        rest = np.setdiff1d(np.arange(len(lx)), clump)
        d, j = cKDTree(np.c_[lx, lz][rest]).query(np.c_[lx, lz][clump], k=min(12, len(rest)), distance_upper_bound=8.0)
        around = np.nanmedian(np.where(np.isfinite(d), y_true[rest][np.minimum(j, len(rest) - 1)], np.nan), axis=1) if len(rest) > 11 else np.full(len(clump), -np.inf)
        bare = cKDTree(np.c_[floor]).query(np.c_[lx, lz][clump])[0] < FLOOR_NEAR_M if len(floor[0]) else np.zeros(len(clump), bool)
        gone = np.isnan(top[clump])
        tower = np.where(gone, ~bare & ~(y_true[clump] < around + LOST_M), top[clump] < y_true[clump])
        n, high = np.bincount(piece), np.bincount(piece, tower)
        proud = np.where(gone, np.inf, y_true[clump] - top[clump])
        for k in np.flatnonzero(high >= LOST_POINTS):
            at = np.c_[lx, lz][clump[piece == k]]
            wide = min(np.ptp(at @ np.linalg.svd(at - at.mean(0), full_matrices=False)[2].T, axis=0)) > 0.8        # its outermost points aren't in the clump
            if n[k] <= PLANT_POINTS and np.percentile(proud[piece == k], 90) <= (PLANT_M if wide else PLANT_THIN_M):
                n[k] = high[k] = 0
        return n.max() < spare and high.max() < LOST_POINTS

    pts = {"x": points.x, "y": points.y, "z": points.z, "cls": points.cls}
    # pointmesh moves the points onto the outline, roofs.py moves the outline onto the points
    alt = pointmesh.mesh_building(pts, geom, frame, bs[0]["k"], bs[0]["m"], shift=(-shift[0], -shift[1]),
                                  accept=accept, rubble=is_ruin)
    return alt or bs


def evaluate_building_roof_y(b: dict, lx_m: np.ndarray, lz_m: np.ndarray) -> np.ndarray:
    """Evaluate published building roof triangle height y (m above ground_min) at local `(lx_m, lz_m)`."""
    lx = np.asarray(lx_m, dtype=np.float64)
    lz = np.asarray(lz_m, dtype=np.float64)
    out = np.full(lx.shape, np.nan, dtype=np.float64)
    v = b["v"]
    f = b["f"]
    if not v or not f or lx.size == 0:
        return out
    verts = np.asarray(v, dtype=np.float64).reshape(-1, 3) / 100.0
    tris = np.asarray(f, dtype=np.int64).reshape(-1, 3)
    # Fast bbox reject
    vx_min, vx_max = float(verts[:, 0].min()), float(verts[:, 0].max())
    vz_min, vz_max = float(verts[:, 2].min()), float(verts[:, 2].max())
    in_bb = (lx >= vx_min - 1e-4) & (lx <= vx_max + 1e-4) & (lz >= vz_min - 1e-4) & (lz <= vz_max + 1e-4)
    if not in_bb.any():
        return out
    q_idx = np.flatnonzero(in_bb)
    qx, qz = lx[q_idx], lz[q_idx]

    triangle = verts[tris]
    lower, upper = triangle.min(axis=1), triangle.max(axis=1)
    overlaps = ((lower[:, 0] - 1e-4 <= qx.max()) & (upper[:, 0] + 1e-4 >= qx.min())
                & (lower[:, 2] - 1e-4 <= qz.max()) & (upper[:, 2] + 1e-4 >= qz.min()))
    a, b, c = triangle[overlaps].transpose(1, 0, 2)
    lower, upper = lower[overlaps], upper[overlaps]
    u, w = b - a, c - a
    denom = u[:, 0] * w[:, 2] - w[:, 0] * u[:, 2]
    eps = -1e-6
    # Include the fringe admitted by the barycentric tolerance, plus rounding slack.
    pad = (upper - lower) * (-2 * eps) + 1e-4
    lower, upper = lower - pad, upper + pad
    for ti, qi in _triangle_queries(qx, qz, lower, upper, np.abs(denom) >= 1e-10):
        dx, dz = qx[qi] - a[ti, 0], qz[qi] - a[ti, 2]
        s = (dx * w[ti, 2] - w[ti, 0] * dz) / denom[ti]
        t = (u[ti, 0] * dz - dx * u[ti, 2]) / denom[ti]
        inside = (s >= eps) & (t >= eps) & (s + t <= 1.0 - eps)
        # At shared edges the original loop uses the last covering triangle.
        covered, last = np.unique(qi[inside][::-1], return_index=True)
        selected = np.flatnonzero(inside)[::-1][last]
        ti = ti[selected]
        out[q_idx[covered]] = a[ti, 1] + s[selected] * u[ti, 1] + t[selected] * w[ti, 1]
    return out


def _triangle_queries(qx, qz, lower, upper, valid):
    """Yield overlapping triangle/point pairs in triangle order and bounded batches."""
    if len(lower) <= 32:
        batch_size = max(1, 262_144 // len(qx))
        for start in range(0, len(lower), batch_size):
            batch = slice(start, start + batch_size)
            lo, hi = lower[batch], upper[batch]
            ti, qi = np.nonzero(
                valid[batch, None]
                & (qx >= lo[:, 0, None]) & (qx <= hi[:, 0, None])
                & (qz >= lo[:, 2, None]) & (qz <= hi[:, 2, None])
            )
            yield ti + start, qi
        return

    order = np.argsort(qx)
    sorted_x = qx[order]
    lo = sorted_x.searchsorted(lower[:, 0], side="left")
    hi = sorted_x.searchsorted(upper[:, 0], side="right")
    counts = np.where(valid, hi - lo, 0)
    ends = np.r_[0, np.cumsum(counts)]
    start = 0
    while start < len(lower):
        stop = max(start + 1, ends.searchsorted(ends[start] + 131_072, side="right") - 1)
        batch = slice(start, stop)
        ti = np.repeat(np.arange(start, stop), counts[batch])
        offsets = np.repeat(lo[batch] - ends[start:stop], counts[batch])
        qi = order[np.arange(ends[start], ends[stop]) + offsets]
        inside = (qz[qi] >= lower[ti, 2]) & (qz[qi] <= upper[ti, 2])
        yield ti[inside], qi[inside]
        start = stop
