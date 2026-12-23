"""Unit tests for real 3D roofs from LiDAR point clouds (spotfinder.roofs, laz_points, scene3d)."""

from __future__ import annotations

import json
import math
from pathlib import Path

import geopandas as gpd
import laspy
import numpy as np
import pytest
import shapely
from shapely import affinity
from shapely.geometry import Polygon, box

from spotfinder.config import BNG, Region
from spotfinder.laz_points import PointCloud, extract_tile_squares, ndsm_points
from spotfinder.roofs import (
    classify_material,
    estimate_registration_shift,
    evaluate_building_roof_y,
    fit_building,
    fit_scene_buildings,
)
from spotfinder.scene3d import build_scene
from spotfinder.scene_frame import Frame


# ------------------------------------------------------------------ helpers


def make_frame(cx: float = 425000.0, cy: float = 565000.0, size_m: float = 320.0,
               res: float = 2.0, ground_min: float = 10.0, ground_y: float = 2.0) -> Frame:
    n = int(round(size_m / res))
    ground = np.full((n, n), ground_y, dtype=np.float32)
    height = np.zeros((n, n), dtype=np.float32)
    cls = np.zeros((n, n), dtype=np.uint8)
    return Frame(cx=cx, cy=cy, size_m=size_m, res=res, ground_min=ground_min,
                 ground=ground, height=height, cls=cls)


def sample_surface_points(
    poly: Polygon,
    z_fn,
    *,
    spacing: float = 0.6,
    noise_std: float = 0.05,
    cls_code: int = 6,
    shift: tuple[float, float] = (0.0, 0.0),
    seed: int = 42,
    add_ground: bool = True,
    ground_z: float = 12.0,
) -> PointCloud:
    """Generate synthetic noisy LiDAR points over `poly` (shifted by `shift`), optionally with surrounding ground."""
    rng = np.random.default_rng(seed)
    x0, y0, x1, y1 = poly.bounds
    pad = 8.0 if add_ground else 0.5
    xs = np.arange(x0 - pad, x1 + pad, spacing)
    ys = np.arange(y0 - pad, y1 + pad, spacing)
    gx, gy = np.meshgrid(xs, ys)
    px = gx.ravel() + rng.uniform(-0.18, 0.18, gx.size)
    py = gy.ravel() + rng.uniform(-0.18, 0.18, gy.size)

    inside = shapely.contains_xy(poly, px, py)
    rx, ry = px[inside], py[inside]
    rz = np.asarray(z_fn(rx, ry), dtype=np.float64) + rng.normal(0.0, noise_std, len(rx))
    rc = np.full(len(rx), cls_code, dtype=np.uint8)

    if add_ground:
        outside = ~inside
        ox, oy = px[outside], py[outside]
        oz = np.full(len(ox), ground_z, dtype=np.float64) + rng.normal(0.0, 0.03, len(ox))
        oc = np.full(len(ox), 2, dtype=np.uint8)
        all_x = np.concatenate([rx, ox]) + shift[0]
        all_y = np.concatenate([ry, oy]) + shift[1]
        all_z = np.concatenate([rz, oz]).astype(np.float32)
        all_c = np.concatenate([rc, oc])
    else:
        all_x = rx + shift[0]
        all_y = ry + shift[1]
        all_z = rz.astype(np.float32)
        all_c = rc

    return PointCloud(x=all_x, y=all_y, z=all_z, cls=all_c, src="laz", year=2021)


def _signed_area_xz_above(ring_flat: list[int]) -> float:
    """Signed area seen from ABOVE (x east, north = -z up). Positive = CCW, negative = CW."""
    pts = [(ring_flat[i], -ring_flat[i + 1]) for i in range(0, len(ring_flat), 3)]
    n = len(pts)
    s = 0.0
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        s += x0 * y1 - x1 * y0
    return 0.5 * s


def assert_valid_building(b: dict, frame: Frame, *, check_watertight: bool = True) -> None:
    """Validate scene3d contract invariants: types, bounds, upward normals, wall winding, watertightness."""
    required = {"t", "k", "m", "base", "eave", "ridge", "v", "f", "w"}
    assert required.issubset(b.keys()), f"Missing keys: {required - set(b.keys())}"
    assert b["t"] in {"flat", "shed", "gable", "hip", "complex"}
    assert isinstance(b["k"], str)
    assert b["m"] in {"brick", "stone", "render", "concrete", "metal", "glass", "ruin"}

    if "est" in b:
        assert b["est"] == 1
        assert "err" not in b
    else:
        assert "err" in b
        assert isinstance(b["err"], int) and b["err"] >= 0

    for key in ("base", "eave", "ridge"):
        assert isinstance(b[key], int), f"{key} must be int cm"
    assert b["eave"] <= b["ridge"] + 1

    v = b["v"]
    f = b["f"]
    w = b["w"]
    assert len(v) >= 9 and len(v) % 3 == 0
    assert len(f) >= 3 and len(f) % 3 == 0
    assert len(w) >= 1
    assert all(isinstance(c, int) for c in v)
    assert all(isinstance(i, int) for i in f)

    half_cm = int(round(frame.half * 100))
    verts = [(v[i], v[i + 1], v[i + 2]) for i in range(0, len(v), 3)]
    for x, y, z in verts:
        assert -half_cm - 1 <= x <= half_cm + 1, f"vertex x={x} out of square [{-half_cm}, {half_cm}]"
        assert -half_cm - 1 <= z <= half_cm + 1, f"vertex z={z} out of square [{-half_cm}, {half_cm}]"

    # Check upward normals and collect directed half-edges
    half_edges: dict[tuple[tuple[int, int, int], tuple[int, int, int]], int] = {}
    nv = len(verts)
    for k in range(0, len(f), 3):
        ia, ib, ic = f[k], f[k + 1], f[k + 2]
        assert 0 <= ia < nv and 0 <= ib < nv and 0 <= ic < nv
        assert len({ia, ib, ic}) == 3, "Degenerate triangle with repeated vertex"
        a, bv, c = verts[ia], verts[ib], verts[ic]
        # 3D cross product (b - a) x (c - a)
        abx, aby, abz = bv[0] - a[0], bv[1] - a[1], bv[2] - a[2]
        acx, acy, acz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
        ny = abz * acx - abx * acz
        assert ny > 0, f"Triangle normal not pointing up: ny={ny}, tri={(a, bv, c)}"
        for u, wv in ((a, bv), (bv, c), (c, a)):
            half_edges[(u, wv)] = half_edges.get((u, wv), 0) + 1

    # Check wall rings: winding, no repeat of first point, bounds, and exact match with roof boundary
    wall_edges: dict[tuple[tuple[int, int, int], tuple[int, int, int]], int] = {}
    vert_set = set(verts)
    for ri, ring in enumerate(w):
        assert len(ring) >= 9 and len(ring) % 3 == 0
        assert all(isinstance(c, int) for c in ring)
        rpts = [(ring[i], ring[i + 2], ring[i + 1]) for i in range(0, len(ring), 3)]  # (x, y, z)
        assert rpts[0][:1] != rpts[-1][:1] or rpts[0][2] != rpts[-1][2], "Wall ring repeats first point"
        for x, y, z in rpts:
            assert -half_cm - 1 <= x <= half_cm + 1
            assert -half_cm - 1 <= z <= half_cm + 1
            assert (x, y, z) in vert_set, f"Wall vertex {(x, y, z)} missing from roof vertices"
        area = _signed_area_xz_above(ring)
        if ri == 0:
            assert area > 0, f"Outer wall ring must be CCW from above, got signed area {area}"
        else:
            assert area < 0, f"Courtyard ring {ri} must be CW from above, got signed area {area}"
        m = len(rpts)
        for i in range(m):
            e = (rpts[i], rpts[(i + 1) % m])
            wall_edges[e] = wall_edges.get(e, 0) + 1

    if check_watertight:
        # Unmatched boundary half-edges of roof triangles must match wall edges exactly!
        boundary_edges: dict[tuple[tuple[int, int, int], tuple[int, int, int]], int] = {}
        for (u, wv), cnt in half_edges.items():
            rev = half_edges.get((wv, u), 0)
            if cnt > rev:
                boundary_edges[(u, wv)] = cnt - rev
        assert boundary_edges == wall_edges, (
            f"Roof boundary != wall rings: only_roof={set(boundary_edges) - set(wall_edges)}, "
            f"only_wall={set(wall_edges) - set(boundary_edges)}"
        )


def _measure_roof_pitch_deg(b: dict) -> list[float]:
    """Return unique face pitch angles (degrees) from non-flat triangles weighted by area."""
    v = b["v"]
    f = b["f"]
    verts = np.array(v, dtype=np.float64).reshape(-1, 3) / 100.0
    pitches = []
    for k in range(0, len(f), 3):
        a, bv, c = verts[f[k]], verts[f[k + 1]], verts[f[k + 2]]
        n = np.cross(bv - a, c - a)
        norm = np.linalg.norm(n)
        if norm < 1e-6:
            continue
        cos_t = np.clip(n[1] / norm, -1.0, 1.0)
        deg = math.degrees(math.acos(cos_t))
        area = 0.5 * norm
        if area > 0.5:
            pitches.append(deg)
    return pitches


# ------------------------------------------------------------------ roof fitting tests


def test_flat_roof():
    frame = make_frame(ground_min=10.0, ground_y=2.0)  # ground = 12 m asl
    poly = box(frame.cx - 6, frame.cy - 4, frame.cx + 6, frame.cy + 4)
    pts = sample_surface_points(poly, lambda x, y: np.full_like(x, 19.5), noise_std=0.06, seed=1)
    out = fit_building(poly, pts, frame, cls="commercial")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "flat"
    assert abs(b["eave"] / 100.0 - 9.5) < 0.3
    assert abs(b["ridge"] / 100.0 - 9.5) < 0.3
    assert max(_measure_roof_pitch_deg(b)) < 1.0


def test_shallow_slope_snaps_to_flat():
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    poly = box(frame.cx - 6, frame.cy - 4, frame.cx + 6, frame.cy + 4)
    slope = math.tan(math.radians(2.5))
    pts = sample_surface_points(poly, lambda x, y: 18.0 + slope * (y - frame.cy), noise_std=0.05, seed=2)
    out = fit_building(poly, pts, frame, cls="commercial")
    assert len(out) == 1
    assert_valid_building(out[0], frame)
    assert out[0]["t"] == "flat"


def test_shed_roof():
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    poly = box(frame.cx - 6, frame.cy - 4, frame.cx + 6, frame.cy + 4)
    true_pitch = 18.0
    s = math.tan(math.radians(true_pitch))
    # Eave at south (y = cy - 4) = 17.0 m asl -> y_local = 7.0 m; ridge at north (y = cy + 4) = 17 + 8*s
    eave_true = 7.0
    ridge_true = 7.0 + 8.0 * s
    pts = sample_surface_points(
        poly, lambda x, y: 17.0 + s * (y - (frame.cy - 4)), noise_std=0.06, seed=3
    )
    out = fit_building(poly, pts, frame, cls="industrial")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "shed"
    assert abs(b["eave"] / 100.0 - eave_true) < 0.3
    assert abs(b["ridge"] / 100.0 - ridge_true) < 0.3
    pitches = _measure_roof_pitch_deg(b)
    assert abs(np.median(pitches) - true_pitch) < 3.0


@pytest.mark.parametrize("angle_deg", [0.0, 32.0])
def test_gable_roof(angle_deg: float):
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    base_poly = box(frame.cx - 7, frame.cy - 4, frame.cx + 7, frame.cy + 4)
    poly = affinity.rotate(base_poly, angle_deg, origin=(frame.cx, frame.cy))
    true_pitch = 33.0
    s = math.tan(math.radians(true_pitch))
    eave_true = 6.0   # local y -> 16.0 m asl
    ridge_true = eave_true + 4.0 * s  # 8.598 m

    rad = math.radians(angle_deg)
    ca, sa = math.cos(rad), math.sin(rad)

    def z_gable(x, y):
        dx = x - frame.cx
        dy = y - frame.cy
        v = -dx * sa + dy * ca
        return 10.0 + ridge_true - s * np.abs(v)

    pts = sample_surface_points(poly, z_gable, noise_std=0.06, seed=10 + int(angle_deg))
    out = fit_building(poly, pts, frame, cls="house")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "gable"
    assert b["m"] == "brick"
    assert abs(b["eave"] / 100.0 - eave_true) < 0.3
    assert abs(b["ridge"] / 100.0 - ridge_true) < 0.3
    pitches = _measure_roof_pitch_deg(b)
    assert all(abs(p - true_pitch) < 3.0 for p in pitches)
    # Gable walls must include the ridge-end vertices (so outer ring has >= 6 points!)
    assert len(b["w"][0]) // 3 >= 6


def test_hip_roof():
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    poly = box(frame.cx - 8, frame.cy - 4.5, frame.cx + 8, frame.cy + 4.5)
    true_pitch = 32.0
    s = math.tan(math.radians(true_pitch))
    eave_true = 6.0
    ridge_true = eave_true + 4.5 * s

    def z_hip(x, y):
        dx = np.abs(x - frame.cx)
        dy = np.abs(y - frame.cy)
        z_ns = 10.0 + eave_true + s * (4.5 - dy)
        z_ew = 10.0 + eave_true + s * (8.0 - dx)
        return np.minimum(z_ns, z_ew)

    pts = sample_surface_points(poly, z_hip, spacing=0.55, noise_std=0.05, seed=20)
    out = fit_building(poly, pts, frame, cls="detached")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "hip"
    assert abs(b["eave"] / 100.0 - eave_true) < 0.3
    assert abs(b["ridge"] / 100.0 - ridge_true) < 0.3
    pitches = _measure_roof_pitch_deg(b)
    assert all(abs(p - true_pitch) < 3.0 for p in pitches)


def test_half_hip_roof():
    """Semi-detached house: hip on west end, gable on east party wall."""
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    poly = box(frame.cx - 6, frame.cy - 4, frame.cx + 6, frame.cy + 4)
    true_pitch = 32.0
    s = math.tan(math.radians(true_pitch))
    eave_true = 6.0
    ridge_true = eave_true + 4.0 * s

    def z_half_hip(x, y):
        dy = np.abs(y - frame.cy)
        z_ns = 10.0 + eave_true + s * (4.0 - dy)
        z_w = 10.0 + eave_true + s * (x - (frame.cx - 6.0))
        return np.minimum(z_ns, z_w)

    pts = sample_surface_points(poly, z_half_hip, spacing=0.55, noise_std=0.05, seed=21)
    out = fit_building(poly, pts, frame, cls="semidetached_house")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "hip"
    assert abs(b["eave"] / 100.0 - eave_true) < 0.3
    assert abs(b["ridge"] / 100.0 - ridge_true) < 0.3


def test_l_shape_roof():
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    # L-shape: Wing 1 is [0, 16] x [0, 7], Wing 2 is [0, 7] x [0, 15]
    ox, oy = frame.cx - 8.0, frame.cy - 7.5
    poly = Polygon([
        (ox, oy), (ox + 16, oy), (ox + 16, oy + 7),
        (ox + 7, oy + 7), (ox + 7, oy + 15), (ox, oy + 15),
    ])
    true_pitch = 30.0
    s = math.tan(math.radians(true_pitch))
    eave_true = 6.0
    ridge_true = eave_true + 3.5 * s

    def z_l(x, y):
        lx, ly = x - ox, y - oy
        g1 = 10.0 + ridge_true - s * np.abs(ly - 3.5)
        g2 = 10.0 + ridge_true - s * np.abs(lx - 3.5)
        return np.maximum(g1, g2)

    pts = sample_surface_points(poly, z_l, spacing=0.55, noise_std=0.05, seed=30)
    out = fit_building(poly, pts, frame, cls="house")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "gable"
    assert abs(b["eave"] / 100.0 - eave_true) < 0.3
    assert abs(b["ridge"] / 100.0 - ridge_true) < 0.3
    pitches = _measure_roof_pitch_deg(b)
    assert abs(np.median(pitches) - true_pitch) < 3.0
    assert b["err"] <= 20  # <= 0.20 m RMSE


def test_two_level_building():
    """Tower + podium on a single footprint should split into 2 'b' entries with vertical step walls."""
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    ox, oy = frame.cx - 10.0, frame.cy - 5.0
    poly = box(ox, oy, ox + 20.0, oy + 10.0)

    # West 8 m = tower at 18 m local (28 m asl); East 12 m = podium at 8 m local (18 m asl)
    def z_two(x, y):
        return np.where(x < ox + 8.0, 28.0, 18.0)

    pts = sample_surface_points(poly, z_two, spacing=0.6, noise_std=0.06, seed=40)
    out = fit_building(poly, pts, frame, cls="church")
    assert len(out) == 2
    for b in out:
        assert_valid_building(b, frame)
        assert b["m"] == "stone"
    ridges = sorted(b["ridge"] / 100.0 for b in out)
    assert abs(ridges[0] - 8.0) < 0.3
    assert abs(ridges[1] - 18.0) < 0.3


def test_registration_shift_single_and_neighbourhood():
    """1.5 m shift between LiDAR points and footprints is estimated and applied to points lookup only."""
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    true_shift = (1.5, -0.75)  # LiDAR points shifted +1.5 m E, -0.75 m N relative to footprint
    true_pitch = 30.0
    s = math.tan(math.radians(true_pitch))
    eave_true = 6.0
    ridge_true = eave_true + 4.0 * s

    polys = [
        box(frame.cx - 25, frame.cy - 4, frame.cx - 13, frame.cy + 4),
        box(frame.cx - 6, frame.cy - 4, frame.cx + 6, frame.cy + 4),
        box(frame.cx + 13, frame.cy - 4, frame.cx + 25, frame.cy + 4),
    ]
    all_x, all_y, all_z, all_c = [], [], [], []
    for i, poly in enumerate(polys):
        pc = sample_surface_points(
            poly,
            lambda x, y, cy=frame.cy: 10.0 + ridge_true - s * np.abs(y - cy),
            spacing=0.55,
            noise_std=0.05,
            shift=true_shift,
            seed=50 + i,
            add_ground=(i == 1),
        )
        all_x.append(pc.x)
        all_y.append(pc.y)
        all_z.append(pc.z)
        all_c.append(pc.cls)
    pts = PointCloud(
        x=np.concatenate(all_x),
        y=np.concatenate(all_y),
        z=np.concatenate(all_z),
        cls=np.concatenate(all_c),
        src="laz",
        year=2021,
    )

    est_dx, est_dy = estimate_registration_shift(polys, pts)
    assert abs(est_dx - true_shift[0]) < 0.4, f"dx={est_dx} vs {true_shift[0]}"
    assert abs(est_dy - true_shift[1]) < 0.4, f"dy={est_dy} vs {true_shift[1]}"

    # Fit middle building with the estimated shift; outline MUST stay at the published footprint!
    out = fit_building(polys[1], pts, frame, cls="house", shift=(est_dx, est_dy))
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "gable"
    assert abs(b["eave"] / 100.0 - eave_true) < 0.3
    assert abs(b["ridge"] / 100.0 - ridge_true) < 0.3
    # Published outline stays centered at local (0, 0), NOT shifted by +1.5 m!
    wx = [b["w"][0][i] / 100.0 for i in range(0, len(b["w"][0]), 3)]
    assert abs(min(wx) - (-6.0)) < 0.05
    assert abs(max(wx) - 6.0) < 0.05

    # Also test single-building shift estimation when shift=None
    single_pts = sample_surface_points(
        polys[1],
        lambda x, y: 10.0 + ridge_true - s * np.abs(y - frame.cy),
        spacing=0.55,
        noise_std=0.05,
        shift=(1.5, 0.0),
        seed=59,
        add_ground=True,
    )
    out_single = fit_building(polys[1], single_pts, frame, cls="house", shift=None)
    assert len(out_single) == 1
    assert_valid_building(out_single[0], frame)
    assert out_single[0]["t"] == "gable"
    assert abs(out_single[0]["ridge"] / 100.0 - ridge_true) < 0.3


def test_courtyard_preserved():
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    outer = [
        (frame.cx - 12, frame.cy - 12),
        (frame.cx + 12, frame.cy - 12),
        (frame.cx + 12, frame.cy + 12),
        (frame.cx - 12, frame.cy + 12),
    ]
    hole = [
        (frame.cx - 4, frame.cy - 4),
        (frame.cx + 4, frame.cy - 4),
        (frame.cx + 4, frame.cy + 4),
        (frame.cx - 4, frame.cy + 4),
    ]
    poly = Polygon(outer, [hole])
    pts = sample_surface_points(poly, lambda x, y: np.full_like(x, 22.0), spacing=0.6, noise_std=0.05, seed=60)
    out = fit_building(poly, pts, frame, cls="apartments")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert len(b["w"]) == 2  # outer ring + courtyard ring
    # Center of courtyard must NOT have a roof triangle over it
    y_center = evaluate_building_roof_y(b, np.array([0.0]), np.array([0.0]))
    assert np.isnan(y_center[0])


def test_complex_ruin_with_roof_hole():
    """Ruin with intact roof around perimeter and collapsed hole down to floor stays complex with hole."""
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    poly = box(frame.cx - 10, frame.cy - 8, frame.cx + 10, frame.cy + 8)

    def z_ruin(x, y):
        in_hole = (np.abs(x - frame.cx) < 3.5) & (np.abs(y - frame.cy) < 3.0)
        return np.where(in_hole, 12.4, 20.0)

    rng = np.random.default_rng(70)
    xs = np.arange(frame.cx - 10, frame.cx + 10, 0.5)
    ys = np.arange(frame.cy - 8, frame.cy + 8, 0.5)
    gx, gy = np.meshgrid(xs, ys)
    px, py = gx.ravel(), gy.ravel()
    pz = z_ruin(px, py) + rng.normal(0.0, 0.04, px.size)
    # Hole hits classified as ground (class 2) and intact roof as class 6!
    in_hole = (np.abs(px - frame.cx) < 3.5) & (np.abs(py - frame.cy) < 3.0)
    pc = np.where(in_hole, 2, 6).astype(np.uint8)
    pts = PointCloud(x=px, y=py, z=pz.astype(np.float32), cls=pc, src="laz", year=2021)

    out = fit_building(poly, pts, frame, cls="", is_ruin=True)
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "complex"
    assert b["m"] == "ruin"
    assert len(b["f"]) // 3 <= 1500
    # Evaluate roof at hole center (0, 0) vs intact edge (7, 5): hole must drop down!
    y_eval = evaluate_building_roof_y(b, np.array([0.0, 7.0]), np.array([0.0, -5.0]))
    assert y_eval[0] < 4.0, f"Hole was paved over! y_hole={y_eval[0]}"
    assert y_eval[1] > 9.0, f"Intact roof too low! y_intact={y_eval[1]}"


def test_clip_at_border():
    """Building straddling the square border is clipped cleanly (roof AND walls) and stays watertight."""
    frame = make_frame(size_m=320.0, ground_min=10.0, ground_y=2.0)
    # East edge of square is cx + 160; building spans [cx + 154, cx + 168] x [cy - 5, cy + 5]
    poly = box(frame.cx + 154, frame.cy - 5, frame.cx + 168, frame.cy + 5)
    s = math.tan(math.radians(30.0))
    pts = sample_surface_points(
        poly, lambda x, y: 19.0 - s * np.abs(y - frame.cy), spacing=0.55, noise_std=0.05, seed=80
    )
    out = fit_building(poly, pts, frame, cls="house")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "gable"
    vx = [b["v"][i] for i in range(0, len(b["v"]), 3)]
    assert max(vx) <= 16000
    assert min(vx) >= 15399


def test_no_points_and_tree_only_estimate():
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    poly = box(frame.cx - 5, frame.cy - 4, frame.cx + 5, frame.cy + 4)

    # Empty point cloud -> est=1, flat, house height = 8.0 m above ground -> y = 10.0 m
    empty_pts = PointCloud(
        x=np.empty(0), y=np.empty(0), z=np.empty(0, dtype=np.float32),
        cls=np.empty(0, dtype=np.uint8), src="none", year=None,
    )
    out = fit_building(poly, empty_pts, frame, cls="house")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["est"] == 1
    assert "err" not in b
    assert b["t"] == "flat"
    assert abs(b["eave"] / 100.0 - 10.0) < 0.05  # ground 2.0 + house 8.0

    # Only vegetation (class 5) points over footprint -> still est=1!
    veg_pts = sample_surface_points(
        poly, lambda x, y: np.full_like(x, 26.0), cls_code=5, seed=90, add_ground=False
    )
    out_veg = fit_building(poly, veg_pts, frame, cls="garage")
    assert len(out_veg) == 1
    assert out_veg[0]["est"] == 1
    assert abs(out_veg[0]["eave"] / 100.0 - 5.0) < 0.05  # ground 2.0 + garage 3.0


def test_outlier_and_tree_overhang_rejection():
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    poly = box(frame.cx - 6, frame.cy - 4, frame.cx + 6, frame.cy + 4)
    s = math.tan(math.radians(30.0))
    eave_true = 6.0
    ridge_true = eave_true + 4.0 * s
    pts = sample_surface_points(
        poly, lambda x, y: 10.0 + ridge_true - s * np.abs(y - frame.cy), noise_std=0.05, seed=95
    )
    # Inject overhanging tree points (class 5) and 3 stray high class-6 chimney/bird spikes
    rng = np.random.default_rng(96)
    veg_x = rng.uniform(frame.cx - 5, frame.cx - 1, 30)
    veg_y = rng.uniform(frame.cy - 3, frame.cy + 3, 30)
    veg_z = np.full(30, 28.0, dtype=np.float32)
    veg_c = np.full(30, 5, dtype=np.uint8)

    spk_x = np.array([frame.cx - 2.0, frame.cx + 1.0, frame.cx + 3.0])
    spk_y = np.array([frame.cy, frame.cy + 1.0, frame.cy - 1.5])
    spk_z = np.array([30.0, 29.0, 31.0], dtype=np.float32)
    spk_c = np.array([6, 6, 6], dtype=np.uint8)

    noisy = PointCloud(
        x=np.concatenate([pts.x, veg_x, spk_x]),
        y=np.concatenate([pts.y, veg_y, spk_y]),
        z=np.concatenate([pts.z, veg_z, spk_z]),
        cls=np.concatenate([pts.cls, veg_c, spk_c]),
        src="laz",
        year=2021,
    )
    out = fit_building(poly, noisy, frame, cls="house")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "gable"
    assert abs(b["eave"] / 100.0 - eave_true) < 0.3
    assert abs(b["ridge"] / 100.0 - ridge_true) < 0.3


def test_determinism():
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    poly = box(frame.cx - 7, frame.cy - 4, frame.cx + 7, frame.cy + 4)
    s = math.tan(math.radians(32.0))
    pts = sample_surface_points(
        poly, lambda x, y: 18.5 - s * np.abs(y - frame.cy), noise_std=0.08, seed=101
    )
    r1 = json.dumps(fit_building(poly, pts, frame, cls="house", seed=0), separators=(",", ":"))
    r2 = json.dumps(fit_building(poly, pts, frame, cls="house", seed=0), separators=(",", ":"))
    assert r1 == r2


def test_material_classification():
    assert classify_material("house", area_m2=60) == "brick"
    assert classify_material("terrace", area_m2=50) == "brick"
    assert classify_material("church", area_m2=400) == "stone"
    assert classify_material("castle", area_m2=800) == "stone"
    assert classify_material("warehouse", area_m2=1200) == "metal"
    assert classify_material("industrial", area_m2=900) == "metal"
    assert classify_material("hangar", area_m2=1500) == "metal"
    assert classify_material("office", area_m2=600, num_floors=8) in {"concrete", "glass"}
    assert classify_material("apartments", area_m2=600, num_floors=10) in {"concrete", "glass"}
    assert classify_material("house", area_m2=60, is_ruin=True) == "ruin"
    assert classify_material("", area_m2=80, height_m=7) == "brick"
    assert classify_material("", area_m2=1500, height_m=15) in {"render", "concrete"}


@pytest.mark.parametrize("point_format,version", [(3, "1.2"), (6, "1.4")])
def test_laz_streaming_and_filtering(tmp_path: Path, point_format: int, version: str):
    """Stream a synthetic LAZ tile into multiple squares, dropping noise/overlap/withheld."""
    laz_path = tmp_path / "NZ2565.laz"
    (tmp_path / "NZ2565.json").write_text(json.dumps({"year": "2021", "tile_id": "NZ2565"}))

    hdr = laspy.LasHeader(point_format=point_format, version=version)
    hdr.scales = np.array([0.01, 0.01, 0.01])
    hdr.offsets = np.array([425000.0, 565000.0, 0.0])
    las = laspy.LasData(hdr)
    # Four valid in sq1, one in sq2, and covers noise, overlap class and flags.
    las.x = np.array([425100, 425101, 425102, 425103, 425104, 425105, 425106, 425107, 426500], dtype=np.float64)
    las.y = np.array([565100, 565101, 565102, 565103, 565104, 565105, 565106, 565107, 566500], dtype=np.float64)
    las.z = np.array([15.0, 16.0, 17.0, 18.0, 99.0, 16.0, 16.0, 17.0, 20.0], dtype=np.float64)
    las.classification = np.array([2, 6, 1, 5, 7, 12, 6, 6 if point_format == 6 else 18, 6], dtype=np.uint8)
    withheld = np.zeros(9, dtype=bool)
    withheld[6] = True
    las.withheld = withheld
    if point_format == 6:
        overlap = np.zeros(9, dtype=bool)
        overlap[7] = True
        las.overlap = overlap
    las.write(laz_path)

    squares = {
        "sq1": (425050.0, 565050.0, 425200.0, 565200.0),
        "sq2": (426400.0, 566400.0, 426600.0, 566600.0),
    }
    res, year = extract_tile_squares(laz_path, squares, chunk_size=3)
    assert year == 2021
    assert len(res["sq1"].x) == 4
    assert sorted(res["sq1"].cls.tolist()) == [1, 2, 5, 6]
    assert len(res["sq2"].x) == 1
    assert float(res["sq2"].z[0]) == pytest.approx(20.0, abs=0.02)


def test_build_scene_contract():
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    poly = box(frame.cx - 6, frame.cy - 4, frame.cx + 6, frame.cy + 4)
    gdf = gpd.GeoDataFrame(
        {"class": ["house"], "subtype": ["residential"], "name": [None],
         "height": [np.nan], "num_floors": [np.nan]},
        geometry=[poly],
        crs="EPSG:27700",
    )
    pts = sample_surface_points(
        poly, lambda x, y: 18.5 - 0.6 * np.abs(y - frame.cy), noise_std=0.05, seed=111
    )
    scene = build_scene(None, frame, pts, gdf, include_hazards=False)
    assert scene["v"] == 1
    assert scene["size"] == 32000
    assert scene["src"] == "laz"
    assert scene["year"] == 2021
    assert len(scene["b"]) == 1
    assert_valid_building(scene["b"][0], frame)


def test_t_shape_roof():
    """T-shaped house splits into crossbar + stem, joined by max into crisp valley."""
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    ox, oy = frame.cx - 9.0, frame.cy - 7.0
    # Crossbar: [0, 18] x [0, 6], Stem: [6, 12] x [0, 14]
    poly = Polygon([
        (ox, oy), (ox + 18, oy), (ox + 18, oy + 6),
        (ox + 12, oy + 6), (ox + 12, oy + 14), (ox + 6, oy + 14),
        (ox + 6, oy + 6), (ox, oy + 6),
    ])
    s = math.tan(math.radians(30.0))
    eave_true = 6.0
    ridge_true = eave_true + 3.0 * s

    def z_t(x, y):
        lx, ly = x - ox, y - oy
        g1 = 10.0 + ridge_true - s * np.abs(ly - 3.0)
        g2 = 10.0 + ridge_true - s * np.abs(lx - 9.0)
        return np.maximum(g1, g2)

    pts = sample_surface_points(poly, z_t, spacing=0.5, noise_std=0.04, seed=130)
    out = fit_building(poly, pts, frame, cls="house")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "gable"
    assert abs(b["eave"] / 100.0 - eave_true) < 0.3
    assert abs(b["ridge"] / 100.0 - ridge_true) < 0.3
    assert b["err"] <= 20


def test_two_level_centered_tower():
    """Centered tower on a wider podium splits into 2 clean watertight parts (tower + hollow podium)."""
    frame = make_frame(ground_min=10.0, ground_y=2.0)
    poly = box(frame.cx - 10, frame.cy - 8, frame.cx + 10, frame.cy + 8)

    def z_tp(x, y):
        in_t = (np.abs(x - frame.cx) <= 3.0) & (np.abs(y - frame.cy) <= 3.0)
        return np.where(in_t, 30.0, 18.0)

    pts = sample_surface_points(poly, z_tp, spacing=0.55, noise_std=0.05, seed=140)
    out = fit_building(poly, pts, frame, cls="apartments", num_floors=7)
    assert len(out) == 2
    for b in out:
        assert_valid_building(b, frame)
    ridges = sorted(b["ridge"] / 100.0 for b in out)
    assert abs(ridges[0] - 8.0) < 0.3
    assert abs(ridges[1] - 20.0) < 0.3


def test_ndsm_fallback_roof(tmp_path: Path, monkeypatch):
    """When LAZ is absent, lidar_ndsm_1m.tif produces 1 m pseudo-points and fits a gable roof with src='ndsm'."""
    import rasterio
    from rasterio.transform import from_origin
    import spotfinder.config as cfg

    monkeypatch.setattr(cfg, "DATA_DIR", tmp_path)
    reg = Region(key="testreg", name="Test", bbox=(424800, 564800, 425200, 565200))
    frame = make_frame(cx=425000.0, cy=565000.0, size_m=160.0, res=2.0, ground_min=10.0, ground_y=2.0)
    poly = box(frame.cx - 8, frame.cy - 5, frame.cx + 8, frame.cy + 5)

    w, h = 400, 400
    tr = from_origin(424800.0, 565200.0, 1.0, 1.0)
    xs = 424800.0 + np.arange(w) + 0.5
    ys = 565200.0 - (np.arange(h) + 0.5)
    gx, gy = np.meshgrid(xs, ys)
    s = math.tan(math.radians(28.0))
    in_b = (np.abs(gx - frame.cx) <= 8.0) & (np.abs(gy - frame.cy) <= 5.0)
    hag = np.where(in_b, 6.0 + s * (5.0 - np.abs(gy - frame.cy)), 0.0)
    ndsm_u8 = np.clip(np.round(hag * 4.0), 0, 254).astype(np.uint8)

    with rasterio.open(
        reg.cache_dir / "lidar_ndsm_1m.tif", "w",
        driver="GTiff", width=w, height=h, count=1, dtype="uint8", crs=BNG, transform=tr, nodata=255,
    ) as ds:
        ds.write(ndsm_u8, 1)

    pc = ndsm_points(reg, frame)
    assert pc.src == "ndsm"
    assert pc.year is None
    assert len(pc) > 0
    out = fit_building(poly, pc, frame, cls="house")
    assert len(out) == 1
    b = out[0]
    assert_valid_building(b, frame)
    assert b["t"] == "gable"
    assert abs(b["eave"] / 100.0 - 8.0) < 0.35
    assert abs(b["ridge"] / 100.0 - (8.0 + 5.0 * s)) < 0.35



def _swap(tower, yard=False, turret=False, box=0.0, narrow=False):
    """A draped 30 x 12 m roof (with a 5 m tower or not, round an open yard or not) offered a clean flat one: is it taken?
    turret: 20 returns 9 m above the wing beside the yard, which the flat one leaves out."""
    from unittest import mock

    from spotfinder import pointmesh, roofs
    from spotfinder.laz_points import PointCloud
    from spotfinder.scene_frame import Frame

    rng = np.random.default_rng(2)
    z0 = np.zeros((160, 160), "float32")
    fr = Frame(425000.0, 564000.0, 320, 2, 0.0, z0, z0, z0.astype("uint8"))
    n = 4400 if yard else 5500 if narrow else 1100        # so narrow a thing only shows where the points are dense
    x, y = rng.uniform(-15, 15, n), rng.uniform(-6, 6, n)
    z = 8 + rng.normal(0, 0.25, n)
    if tower:
        z[(x > 9) & (y > 0)] += 9
    if box:                                          # about 16 points
        z[(np.abs(x - 5) < 1.2) & (np.abs(y) < (0.4 if narrow else 1.1))] += box

    def court(x, y):
        return yard & (np.abs(x) < 11) & (np.abs(y) < 4)
    cls = np.full(n, 6)
    if yard:                                         # the yard's own returns are ground, but for a few stray ones high up
        gx, gy = np.meshgrid(np.arange(5) * 0.4 - 0.8, np.arange(4) * 0.4 - 0.6)
        clumps = [(0.0, 0.0)] + [(13.0, 0.0)] * turret
        keep = ~court(x, y)
        for cx, cy in clumps:
            keep &= (np.abs(x - cx) > 1.2) | (np.abs(y - cy) > 1.0)
        x, y, z = x[keep], y[keep], z[keep]
        for cx, cy in clumps:
            x, y, z = np.r_[x, cx + gx.ravel()], np.r_[y, cy + gy.ravel()], np.r_[z, np.full(20, 17.0)]
        g = 9000
        cls = np.r_[np.full(len(x), 6), np.full(g, 2)]
        x, y, z = np.r_[x, rng.uniform(-11, 11, g)], np.r_[y, rng.uniform(-4, 4, g)], np.r_[z, np.zeros(g)]
    pts = PointCloud(x=x + 425000.0, y=y + 564000.0, z=z, cls=cls, src="laz", year=2020)
    fp = shapely.box(424985, 563994, 425015, 564006)
    old, new = [{"t": "complex", "k": "", "m": "brick", "err": 20}], [{"t": "flat"}]
    inside = shapely.contains_xy(fp.buffer(-0.5), pts.x, pts.y) & (cls == 6)
    z = z[inside]

    def top(b, lx, lz):
        if b["t"] == "flat":
            return np.where(court(lx, lz), np.nan, 8.0)
        return z + 0.3 * (yard or box > 0) if len(lx) == len(z) else np.full(len(lx), 8.0)      # a sheet over a yard fits its edges badly

    def mesh(*a, accept, **k):
        return new if accept(new) else []
    with mock.patch.object(roofs, "evaluate_building_roof_y", top), mock.patch.object(pointmesh, "mesh_building", mesh):
        return roofs._detail_if_better(old, fp, fp, pts, fr, (0.0, 0.0), False)[0]["t"]


def test_draped_roof_gives_way_to_a_clean_one_but_not_a_tower():
    assert _swap(tower=False) == "flat"
    assert _swap(tower=True) == "complex"


def test_a_box_that_is_put_back_later_does_not_keep_the_sheet():
    assert _swap(tower=False, box=3.0) == "flat"          # rooftops.py measures these
    assert _swap(tower=False, box=8.0) == "complex"       # a turret isn't one of them
    assert _swap(tower=False, box=3.3) == "flat" and _swap(tower=False, box=3.3, narrow=True) == "complex"      # a narrow stack this tall would not be put back


def test_a_sheet_over_an_open_yard_gives_way_even_if_a_few_stray_points_are_lost():
    assert _swap(tower=False, yard=True) == "flat"
    assert _swap(tower=True, yard=True) == "complex"      # a real tower still stays
    assert _swap(tower=False, yard=True, turret=True) == "complex"      # and so does a small one, however big the yard


def test_a_big_outline_full_of_building_points_is_as_tall_as_they_say():
    from spotfinder.roofs import _has_usable_points

    hag, kw = np.full(30000, 45.0), {"cls": "stadium", "height": 13.9, "num_floors": None, "is_ruin": False}
    assert _has_usable_points(hag, 28000, shapely.box(0, 0, 200, 120), "laz", **kw)
    assert not _has_usable_points(hag[:300], 290, shapely.box(0, 0, 12, 10), "laz", **kw)        # a house under a bridge deck
    assert not _has_usable_points(hag, 9000, shapely.box(0, 0, 200, 120), "laz", **kw)           # something above it, not its roof
