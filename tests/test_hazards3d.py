"""Unit tests for spotfinder.hazards3d on synthetic grids, geometries, and point clouds."""

from __future__ import annotations

import math
from pathlib import Path

import geopandas as gpd
import numpy as np
import pytest
import rasterio
import shapely
from rasterio.transform import from_origin

from spotfinder import config, hazards3d
from spotfinder.scene_frame import Frame
from spotfinder.sources import lidar_laz


def _write_tif(path: Path, arr: np.ndarray, left: float, top: float, res: float = 1.0, nodata=None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        width=arr.shape[1],
        height=arr.shape[0],
        count=1,
        dtype=arr.dtype.name,
        nodata=nodata,
        crs=config.BNG,
        transform=from_origin(left, top, res, res),
    ) as dst:
        dst.write(arr, 1)


def _write_overture_infra(path: Path, rows: list[dict]) -> None:
    if not rows:
        gdf = gpd.GeoDataFrame(
            {"id": [], "subtype": [], "class": [], "name": [], "tags": []},
            geometry=[],
            crs=config.BNG,
        )
    else:
        recs = []
        geoms = []
        for idx, r in enumerate(rows):
            tags = r.get("tags", {})
            recs.append({
                "id": r.get("id", f"ov-{idx}"),
                "subtype": r.get("subtype", ""),
                "class": r["class"],
                "name": r.get("name"),
                "tags": "" if not tags else repr(sorted(tags.items())),
            })
            geoms.append(r["geometry"])
        gdf = gpd.GeoDataFrame(recs, geometry=geoms, crs=config.BNG)
    gdf.to_parquet(path)


def _write_osm(path: Path, rows: list[dict]) -> None:
    if not rows:
        gdf = gpd.GeoDataFrame({"osm_id": [], "tags": []}, geometry=[], crs=config.BNG)
    else:
        recs = []
        geoms = []
        for idx, r in enumerate(rows):
            tags = r.get("tags", {})
            recs.append({
                "osm_id": r.get("osm_id", f"o-{idx}"),
                "tags": repr(sorted(tags.items())),
            })
            geoms.append(r["geometry"])
        gdf = gpd.GeoDataFrame(recs, geometry=geoms, crs=config.BNG)
    gdf.to_parquet(path)


def _write_buildings(path: Path, polys: list[shapely.Geometry]) -> None:
    gdf = gpd.GeoDataFrame(
        {"id": [f"b-{i}" for i in range(len(polys))]},
        geometry=polys,
        crs=config.BNG,
    )
    gdf.to_parquet(path)


def _make_region(
    monkeypatch,
    tmp_path: Path,
    *,
    bbox: tuple[int, int, int, int] = (425000, 560000, 426000, 561000),
    vom: np.ndarray | None = None,
    chm: np.ndarray | None = None,
    ndsm: np.ndarray | None = None,
    dtm: np.ndarray | None = None,
    bld_raster: np.ndarray | None = None,
    water: np.ndarray | None = None,
    ways: np.ndarray | None = None,
    infra: list[dict] | None = None,
    osm_lines: list[dict] | None = None,
    osm_nodes: list[dict] | None = None,
    buildings: list[shapely.Geometry] | None = None,
) -> config.Region:
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    hazards3d.clear_cache()
    region = config.Region("synth", "Synthetic", bbox)
    c = region.cache_dir
    xmin, ymin, xmax, ymax = bbox
    w, h = xmax - xmin, ymax - ymin

    if vom is not None:
        _write_tif(c / "lidar_vom_1m.tif", vom.astype(np.uint8), xmin, ymax, 1.0, nodata=255)
    if chm is not None:
        _write_tif(c / "chm_1m.tif", chm.astype(np.uint8), xmin, ymax, 1.0, nodata=None)
    if ndsm is not None:
        _write_tif(c / "lidar_ndsm_1m.tif", ndsm.astype(np.uint8), xmin, ymax, 1.0, nodata=255)
    if dtm is not None:
        _write_tif(c / "lidar_dtm_2m.tif", dtm.astype(np.float32), xmin, ymax, 2.0, nodata=np.nan)
    if bld_raster is not None:
        _write_tif(c / "bld_dm_1m.tif", bld_raster.astype(np.uint16), xmin, ymax, 1.0, nodata=None)
    if water is not None:
        _write_tif(c / "water_1m.tif", water.astype(np.uint8), xmin, ymax, 1.0, nodata=None)
    if ways is not None:
        _write_tif(c / "ways_1m.tif", ways.astype(np.uint8), xmin, ymax, 1.0, nodata=None)
    if infra is not None:
        _write_overture_infra(c / "overture_infrastructure.parquet", infra)
    if osm_lines is not None:
        _write_osm(c / "osm_lines.parquet", osm_lines)
    if osm_nodes is not None:
        _write_osm(c / "osm_nodes.parquet", osm_nodes)
    if buildings is not None:
        _write_buildings(c / "overture_buildings.parquet", buildings)
    return region


def _make_frame(
    cx: float = 425500.0,
    cy: float = 560500.0,
    size_m: float = 320.0,
    res: float = 2.0,
    ground_min: float = 50.0,
    ground_val: float = 10.0,
    cls: np.ndarray | None = None,
    height: np.ndarray | None = None,
) -> Frame:
    n = int(round(size_m / res))
    g = np.full((n, n), ground_val, dtype=np.float32)
    h = np.zeros((n, n), dtype=np.float32) if height is None else height.astype(np.float32)
    c = np.zeros((n, n), dtype=np.uint8) if cls is None else cls.astype(np.uint8)
    return Frame(cx=cx, cy=cy, size_m=size_m, res=res, ground_min=ground_min, ground=g, height=h, cls=c)


def _stamp_tree_disks(trees_flat: list[int], frame: Frame) -> np.ndarray:
    """Rasterize flat [x,z,h,r,c,...] cm trees onto a 1 m grid matching frame.bounds."""
    n = int(round(frame.size_m))
    out = np.zeros((n, n), dtype=bool)
    half = frame.half
    for i in range(0, len(trees_flat), 5):
        xm = trees_flat[i] / 100.0
        zm = trees_flat[i + 1] / 100.0
        rm = trees_flat[i + 3] / 100.0
        # local (x, z) -> pixel (col = x + half, row = z + half)
        cc = xm + half
        rc = zm + half
        ri = int(math.ceil(rm))
        y0, y1 = max(0, int(math.floor(rc)) - ri), min(n, int(math.ceil(rc)) + ri + 1)
        x0, x1 = max(0, int(math.floor(cc)) - ri), min(n, int(math.ceil(cc)) + ri + 1)
        if y1 <= y0 or x1 <= x0:
            continue
        yy = (np.arange(y0, y1) + 0.5) - rc
        xx = (np.arange(x0, x1) + 0.5) - cc
        out[y0:y1, x0:x1] |= (yy[:, None] ** 2 + xx[None, :] ** 2) <= rm * rm
    return out


# ---------------------------------------------------------------- empty square


def test_empty_square_returns_empty_dict(monkeypatch, tmp_path):
    monkeypatch.setenv("SPOTFINDER_LAZ_DERIVED", str(tmp_path / "no_derived"))
    region = _make_region(
        monkeypatch,
        tmp_path,
        vom=np.zeros((1000, 1000), np.uint8),
        ndsm=np.zeros((1000, 1000), np.uint8),
        infra=[],
        osm_lines=[],
        osm_nodes=[],
        buildings=[],
    )
    frame = _make_frame()
    out = hazards3d.build(region, frame)
    assert out == {}


# ---------------------------------------------------------------- trees


def test_single_trees_count_position_height_radius_and_z_sign(monkeypatch, tmp_path):
    monkeypatch.setenv("SPOTFINDER_LAZ_DERIVED", str(tmp_path / "no_derived"))
    vom = np.zeros((1000, 1000), np.uint8)
    # Place 3 well-separated circular trees in the square (cx=425500, cy=560500, bounds 425340..425660, 560340..560660)
    # Region origin top-left = (425000, 561000): row = 561000 - y_bng, col = x_bng - 425000
    # Tree 1: 40 m EAST, 60 m NORTH of centre -> local x=+40 m (+4000 cm), z=-60 m (-6000 cm), h=16 m, r=4 m
    # Tree 2: 50 m WEST, 30 m SOUTH of centre -> local x=-50 m (-5000 cm), z=+30 m (+3000 cm), h=10 m, r=3 m
    # Tree 3: at centre -> local x=0, z=0, h=22 m, r=6 m
    specs = [
        (425540.0, 560560.0, 16.0, 4.0),
        (425450.0, 560470.0, 10.0, 3.0),
        (425500.0, 560500.0, 22.0, 6.0),
    ]
    yy, xx = np.mgrid[0:1000, 0:1000]
    for bx, by, h_m, r_m in specs:
        cr = 561000.0 - by
        cc = bx - 425000.0
        dist = np.hypot((yy + 0.5) - cr, (xx + 0.5) - cc)
        inside = dist <= r_m
        # Dome profile peaking at h_m at center, >= 2.5 m at edge
        profile = np.where(inside, 2.5 + (h_m - 2.5) * np.maximum(0.0, 1.0 - (dist / r_m) ** 2), 0.0)
        vom = np.maximum(vom, np.round(profile * 4.0).astype(np.uint8))

    region = _make_region(monkeypatch, tmp_path, vom=vom)
    frame = _make_frame()
    out = hazards3d.build(region, frame)

    assert "trees" in out
    tr = out["trees"]
    assert len(tr) % 5 == 0
    assert all(isinstance(v, int) for v in tr)
    trees = [tr[i:i + 5] for i in range(0, len(tr), 5)]
    assert len(trees) == 3

    # Match each expected tree
    for bx, by, h_m, r_m in specs:
        ex, ez = frame.to_local(bx, by)
        ex_cm, ez_cm = ex * 100.0, ez * 100.0
        best = min(trees, key=lambda t: math.hypot(t[0] - ex_cm, t[1] - ez_cm))
        assert math.hypot(best[0] - ex_cm, best[1] - ez_cm) <= 100.0  # within 1 m
        assert abs(best[2] - h_m * 100.0) <= 100.0  # within 1 m
        assert abs(best[3] - r_m * 100.0) <= 120.0  # within 1.2 m
        # Fallback underside = 0.35 * height (no canopy_base.tif)
        assert abs(best[4] - round(0.35 * best[2])) <= 50

    # Specifically assert north is -z and east is +x for Tree 1
    t_ne = min(trees, key=lambda t: math.hypot(t[0] - 4000, t[1] + 6000))
    assert t_ne[0] > 3500 and t_ne[1] < -5500


def test_trees_canopy_base_override_and_exclusions(monkeypatch, tmp_path):
    derived = tmp_path / "derived"
    monkeypatch.setenv("SPOTFINDER_LAZ_DERIVED", str(derived))

    vom = np.zeros((1000, 1000), np.uint8)
    bld = np.zeros((1000, 1000), np.uint16)
    wat = np.zeros((1000, 1000), np.uint8)
    ways = np.zeros((1000, 1000), np.uint8)

    # 4 identical 14 m trees (r=3 m): one valid, one on building, one on water, one on road
    locs = [
        (425500, 560500, "ok"),
        (425540, 560500, "bld"),
        (425460, 560500, "wat"),
        (425500, 560540, "road"),
    ]
    yy, xx = np.mgrid[0:1000, 0:1000]
    for bx, by, kind in locs:
        cr, cc = 561000 - by, bx - 425000
        dist = np.hypot((yy + 0.5) - cr, (xx + 0.5) - cc)
        inside = dist <= 3.0
        vom = np.maximum(vom, np.where(inside, 56, 0).astype(np.uint8))  # 14 m
        if kind == "bld":
            bld[inside] = 80
        elif kind == "wat":
            wat[inside] = 1
        elif kind == "road":
            ways[inside] = 1  # ROAD_CODE

    # Write canopy_base.tif for tile NZ2560 (425000..430000, 560000..565000) with constant 6.2 m
    tid = lidar_laz.bng_to_os_tile(425500, 560500)
    tx0, ty0, tx1, ty1 = lidar_laz.os_tile_bounds(tid)
    # Small synthetic raster aligned to the square area inside tile dir (or full 5000x5000? use exact window-aligned raster)
    cb = np.full((1000, 1000), 6.2, dtype=np.float32)
    _write_tif(derived / tid / "canopy_base.tif", cb, 425000, 561000, 1.0, nodata=np.nan)

    region = _make_region(monkeypatch, tmp_path, vom=vom, bld_raster=bld, water=wat, ways=ways)
    frame = _make_frame()
    out = hazards3d.build(region, frame)

    trees = [out["trees"][i:i + 5] for i in range(0, len(out["trees"]), 5)]
    assert len(trees) == 1
    assert abs(trees[0][0]) <= 100 and abs(trees[0][1]) <= 100
    assert abs(trees[0][4] - 620) <= 30  # ~6.2 m from canopy_base.tif, not 0.35*14=4.9 m


def test_trees_closed_wood_coverage_and_spill_and_1500_cap(monkeypatch, tmp_path):
    monkeypatch.setenv("SPOTFINDER_LAZ_DERIVED", str(tmp_path / "no_derived"))
    # Closed wood block 160x160 m with realistic undulating canopy peaks (10-20 m)
    vom = np.zeros((1000, 1000), np.uint8)
    rng = np.random.default_rng(42)
    # Square bounds: x in [425340, 425660], y in [560340, 560660] -> cols [340:660], rows [340:660]
    wood_r0, wood_r1, wood_c0, wood_c1 = 400, 580, 400, 580
    yy, xx = np.mgrid[wood_r0:wood_r1, wood_c0:wood_c1]
    can = 14.0 + 4.0 * np.sin(yy * 0.55) * np.cos(xx * 0.55) + rng.normal(0, 0.8, (wood_r1 - wood_r0, wood_c1 - wood_c0))
    vom[wood_r0:wood_r1, wood_c0:wood_c1] = np.clip(np.round(can * 4.0), 12, 200).astype(np.uint8)

    region = _make_region(monkeypatch, tmp_path, vom=vom)
    frame = _make_frame()
    out = hazards3d.build(region, frame)
    trees = out["trees"]
    assert len(trees) % 5 == 0
    n_trees = len(trees) // 5
    assert 50 <= n_trees <= 1500

    # Check coverage >= 85% and spill <= 15% of VOM canopy area
    vom_sq = vom[340:660, 340:660] >= 8  # >= 2.0 m
    union = _stamp_tree_disks(trees, frame)
    cov = (union & vom_sq).sum() / vom_sq.sum()
    spill = (union & ~vom_sq).sum() / vom_sq.sum()
    assert cov >= 0.85, f"coverage {cov:.3f} < 0.85"
    assert spill <= 0.15, f"spill {spill:.3f} > 0.15"

    # Now test >1500 tree thinning: dense grid of 45x45 = 2025 small peaks + 1 standalone tree
    vom2 = np.zeros((1000, 1000), np.uint8)
    # Dense 270x270 m patch with 6 m spaced small peaks (45x45 = 2025 peaks!)
    sub_r0, sub_r1, sub_c0, sub_c1 = 350, 620, 350, 620
    # 5 m spacing -> 54x54 = 2916 peaks!
    base = np.full((270, 270), 12, dtype=np.uint8)  # 3.0 m canopy floor
    for pr in range(2, 268, 5):
        for pc in range(2, 268, 5):
            base[pr, pc] = 28  # 7.0 m peak (r_win=2 -> 5m apart are all distinct local maxima!)
    vom2[sub_r0:sub_r1, sub_c0:sub_c1] = base
    # Standalone tree well outside the dense wood at local (-140 m, -140 m) -> col 360? no, col 640, row 640 -> (+140m, +140m)
    vom2[638:643, 638:643] = 48  # 12 m lone tree at row 640, col 640 (local x=+140, z=+140)

    region2 = _make_region(monkeypatch, tmp_path / "cap", vom=vom2)
    out2 = hazards3d.build(region2, frame)
    tr2 = out2["trees"]
    n2 = len(tr2) // 5
    assert n2 <= 1500
    # Standalone tree at (+14000 cm, +14000 cm) MUST be preserved
    tlist = [tr2[i:i + 5] for i in range(0, len(tr2), 5)]
    assert any(math.hypot(t[0] - 14050, t[1] - 14050) < 300 for t in tlist)
    # Coverage of the thinned dense wood MUST still be >= 85%
    vom2_sq = vom2[340:660, 340:660] >= 8
    union2 = _stamp_tree_disks(tr2, frame)
    cov2 = (union2 & vom2_sq).sum() / vom2_sq.sum()
    assert cov2 >= 0.85, f"thinned coverage {cov2:.3f} < 0.85"


def test_trees_fallback_to_chm_and_preview_cls4(monkeypatch, tmp_path):
    monkeypatch.setenv("SPOTFINDER_LAZ_DERIVED", str(tmp_path / "no_derived"))
    # 1) No VOM, CHM present
    chm = np.zeros((1000, 1000), np.uint8)
    chm[497:503, 497:503] = 11  # 11 m tree at center
    reg_chm = _make_region(monkeypatch, tmp_path / "chm", chm=chm)
    frame = _make_frame()
    out_chm = hazards3d.build(reg_chm, frame)
    assert "trees" in out_chm and len(out_chm["trees"]) == 5
    assert abs(out_chm["trees"][2] - 1100) <= 100

    # 2) Neither VOM nor CHM -> preview cls == 4
    cls = np.zeros((160, 160), np.uint8)
    h = np.zeros((160, 160), np.float32)
    cls[78:82, 78:82] = 4
    h[78:82, 78:82] = 9.0
    reg_none = _make_region(monkeypatch, tmp_path / "none")
    frame_prev = _make_frame(cls=cls, height=h)
    out_prev = hazards3d.build(reg_none, frame_prev)
    assert "trees" in out_prev and len(out_prev["trees"]) == 5
    assert abs(out_prev["trees"][2] - 900) <= 100


# ---------------------------------------------------------------- power lines


def test_power_span_both_towers_outside_square_and_clipping_and_est(monkeypatch, tmp_path):
    # Square bounds: x in [425340, 425660], y in [560340, 560660]
    # Place two 132 kV towers OUTSIDE the square: west at x=425250, east at x=425750 (span L=500 m, y=560500)
    # No LiDAR nDSM -> tower heights default to 27 m (est=1), sag default 3% of 500 m = 15 m (est=1)
    dtm = np.full((500, 500), 60.0, dtype=np.float32)  # 60 m ASL -> local y = 10 m above ground_min=50
    infra = [
        {"subtype": "power", "class": "power_tower", "geometry": shapely.Point(425250.0, 560500.0), "tags": {"power": "tower"}},
        {"subtype": "power", "class": "power_tower", "geometry": shapely.Point(425750.0, 560500.0), "tags": {"power": "tower"}},
        {
            "subtype": "power",
            "class": "power_line",
            "geometry": shapely.LineString([(425250.0, 560500.0), (425750.0, 560500.0)]),
            "tags": {"power": "line", "voltage": "132000", "cables": "6", "circuits": "2"},
        },
    ]
    region = _make_region(monkeypatch, tmp_path, dtm=dtm, infra=infra)
    frame = _make_frame(ground_min=50.0, ground_val=10.0)
    out = hazards3d.build(region, frame)

    assert "power" in out
    # Both towers are outside the square -> towers list is empty, yet cables MUST show!
    assert out["power"]["towers"] == []
    cables = out["power"]["cables"]
    # 3 phases per side (6) + 1 earth wire = 7 wires!
    assert len(cables) == 7
    half_cm = int(round(frame.half * 100))
    for cab in cables:
        assert cab["k"] == "line"
        assert cab.get("est") == 1
        pts = cab["p"]
        assert len(pts) >= 6 and len(pts) % 3 == 0
        assert all(isinstance(v, int) for v in pts)
        xs = pts[0::3]
        ys = pts[1::3]
        zs = pts[2::3]
        # Clipped to square [-half_cm, +half_cm]
        assert min(xs) >= -half_cm - 1 and max(xs) <= half_cm + 1
        assert min(zs) >= -half_cm - 1 and max(zs) <= half_cm + 1
        # Must reach both west and east edges
        assert min(xs) == -half_cm and max(xs) == half_cm
        # Sag: midpoint (x ~ 0) must be strictly LOWER than endpoints at x = +-160 m!
        mid_i = int(np.argmin(np.abs(xs)))
        assert ys[mid_i] < ys[0] - 200 and ys[mid_i] < ys[-1] - 200


def test_power_underground_and_cable_skipped(monkeypatch, tmp_path):
    infra = [
        {
            "subtype": "power",
            "class": "power_line",
            "geometry": shapely.LineString([(425400, 560500), (425600, 560500)]),
            "tags": {"power": "line", "location": "underground", "voltage": "132000"},
        },
        {
            "subtype": "power",
            "class": "cable",
            "geometry": shapely.LineString([(425400, 560520), (425600, 560520)]),
            "tags": {"power": "cable", "voltage": "33000"},
        },
    ]
    osm_lines = [
        {
            "geometry": shapely.LineString([(425400, 560540), (425600, 560540)]),
            "tags": {"power": "cable", "location": "underground"},
        },
        {
            "geometry": shapely.LineString([(425400, 560560), (425600, 560560)]),
            "tags": {"power": "line", "location": "underground"},
        },
    ]
    region = _make_region(monkeypatch, tmp_path, infra=infra, osm_lines=osm_lines)
    frame = _make_frame()
    out = hazards3d.build(region, frame)
    assert "power" not in out


def test_power_measured_sag_and_tower_height_from_points(monkeypatch, tmp_path):
    # Two 400 kV towers INSIDE the square along a diagonal (east-southeast -> dx>0, dz>0, a > 0)
    # p0 = (425400, 560560) -> local (-100, -60)
    # p1 = (425600, 560440) -> local (+100, +60)
    p0 = np.array([425400.0, 560560.0])
    p1 = np.array([425600.0, 560440.0])
    L = float(np.hypot(*(p1 - p0)))
    ux, uy = (p1 - p0) / L
    # Perpendicular vector (-uy, ux)
    px_v, py_v = -uy, ux
    g_asl = 60.0
    h_true = 44.0  # measured tower height (vs 46 m default)
    sag_true = 5.0  # measured sag (vs 3% * 233.2 = 7.0 m default)

    # Synthesize LiDAR points: tower returns at p0, p1 up to g_asl + h_true, plus 3-tier wire returns in cls=1
    xs, ys, zs, cs = [], [], [], []
    # Tower returns
    for pt in (p0, p1):
        for k in range(25):
            xs.append(pt[0] + (k % 5 - 2) * 0.5)
            ys.append(pt[1] + (k // 5 - 2) * 0.5)
            zs.append(g_asl + 10.0 + (h_true - 10.0) * (k / 24.0))
            cs.append(1)
    # Wire returns for 3 tiers (deltas below peak: 6.0, 13.0, 20.0 m) on left/right cross-arms (+-6 m)
    deltas = [6.0, 13.0, 20.0]
    u_vals = np.linspace(0.1, 0.9, 45)
    for delta in deltas:
        for side in (-6.0, 6.0):
            for u in u_vals:
                wx = p0[0] + u * (p1[0] - p0[0]) + side * px_v
                wy = p0[1] + u * (p1[1] - p0[1]) + side * py_v
                wz = (g_asl + h_true - delta) - 4.0 * sag_true * u * (1.0 - u)
                xs.append(wx)
                ys.append(wy)
                zs.append(wz)
                cs.append(1)
    # Add some ground points + outlier noise points to verify robustness
    rng = np.random.default_rng(7)
    for _ in range(30):
        u = rng.uniform(0.1, 0.9)
        xs.append(p0[0] + u * (p1[0] - p0[0]) + rng.uniform(-8, 8))
        ys.append(p0[1] + u * (p1[1] - p0[1]) + rng.uniform(-8, 8))
        zs.append(g_asl + rng.uniform(0.0, 2.0))
        cs.append(2)

    pts = {
        "x": np.array(xs, dtype=np.float64),
        "y": np.array(ys, dtype=np.float64),
        "z": np.array(zs, dtype=np.float64),
        "cls": np.array(cs, dtype=np.uint8),
    }

    infra = [
        {"subtype": "power", "class": "power_tower", "geometry": shapely.Point(*p0), "tags": {"power": "tower"}},
        {"subtype": "power", "class": "power_tower", "geometry": shapely.Point(*p1), "tags": {"power": "tower"}},
        {
            "subtype": "power",
            "class": "power_line",
            "geometry": shapely.LineString([tuple(p0), tuple(p1)]),
            "tags": {"power": "line", "voltage": "400000", "cables": "6"},
        },
    ]
    dtm = np.full((500, 500), g_asl, dtype=np.float32)
    region = _make_region(monkeypatch, tmp_path, dtm=dtm, infra=infra)
    frame = _make_frame(ground_min=50.0, ground_val=10.0)
    out = hazards3d.build(region, frame, points=pts)

    assert "power" in out
    towers = out["power"]["towers"]
    assert len(towers) == 2
    expected_angle = math.atan2(120.0, 200.0)  # local dz = +120, dx = +200
    for tw in towers:
        assert tw["k"] == "tower"
        assert "est" not in tw  # measured from points!
        assert abs(tw["h"] - int(round(h_true * 100))) <= 50
        assert tw["y"] == 1000  # 10 m above ground_min
        # Angle matches line direction (modulo pi)
        diff = abs(((tw["a"] - expected_angle + math.pi / 2) % math.pi) - math.pi / 2)
        assert diff < 0.05

    cables = out["power"]["cables"]
    phase_cables = [c for c in cables if "est" not in c]
    assert len(phase_cables) == 6  # all 6 phase cables measured!
    # Check midpoint y of top phase matches (10 + 44 - 6 - 5) = 43.0 m = 4300 cm!
    mid_ys = []
    for c in phase_cables:
        p = c["p"]
        xs_c = np.array(p[0::3])
        ys_c = np.array(p[1::3])
        mid_ys.append(float(ys_c[np.argmin(np.abs(xs_c))]))
    assert abs(max(mid_ys) - 4300.0) <= 60.0  # within 0.6 m
    assert abs(min(mid_ys) - 2900.0) <= 60.0  # bottom phase: 10 + 44 - 20 - 5 = 29 m = 2900 cm


def test_power_minor_single_wire_and_pole_defaults(monkeypatch, tmp_path):
    infra = [
        {"subtype": "power", "class": "power_pole", "geometry": shapely.Point(425450.0, 560500.0), "tags": {"power": "pole"}},
        {"subtype": "power", "class": "power_pole", "geometry": shapely.Point(425550.0, 560500.0), "tags": {"power": "pole"}},
        {
            "subtype": "power",
            "class": "minor_line",
            "geometry": shapely.LineString([(425450.0, 560500.0), (425550.0, 560500.0)]),
            "tags": {"power": "minor_line", "cables": "1"},
        },
    ]
    region = _make_region(monkeypatch, tmp_path, infra=infra)
    frame = _make_frame()
    out = hazards3d.build(region, frame)

    assert len(out["power"]["towers"]) == 2
    for t in out["power"]["towers"]:
        assert t["k"] == "pole"
        assert t["h"] == 800  # unknown pole default 8 m
        assert t.get("est") == 1
    cables = out["power"]["cables"]
    assert len(cables) == 1
    assert cables[0]["k"] == "minor_line"
    assert cables[0].get("est") == 1


# ---------------------------------------------------------------- barriers


def test_barriers_height_dedup_clip_simplify_and_building_drop(monkeypatch, tmp_path):
    # nDSM with a 2.5 m wall along y=560520, x=425450..425550 (row 480, cols 450..550)
    # Plus an overhanging 12 m tree on part of it (must be ignored in median!)
    ndsm = np.zeros((1000, 1000), np.uint8)
    vom = np.zeros((1000, 1000), np.uint8)
    ndsm[479:482, 450:550] = 10  # 2.5 m wall
    # Overhanging tree over x=425450..425475
    ndsm[478:483, 450:475] = 48  # 12 m
    vom[478:483, 450:475] = 48   # tree in VOM

    # Building footprint covering x=425490..425510, y=560490..560510
    bld_poly = shapely.box(425490, 560490, 425510, 560510)

    infra = [
        # Wall with LiDAR height (~2.5 m), extends outside east edge (must clip!)
        {"subtype": "barrier", "class": "wall", "geometry": shapely.LineString([(425450, 560520), (425700, 560520)]), "tags": {"barrier": "wall"}},
        # Fence with tag height (no LiDAR at y=560460), and a tiny 1.5 m fence that must be dropped
        {"subtype": "barrier", "class": "fence", "geometry": shapely.LineString([(425450, 560460), (425500, 560460)]), "tags": {"barrier": "fence", "height": "2.1 m"}},
        {"subtype": "barrier", "class": "fence", "geometry": shapely.LineString([(425450, 560450), (425451.5, 560450)]), "tags": {"barrier": "fence"}},
        # Hedge passing straight through the building footprint -> inside part dropped, outside kept!
        {"subtype": "barrier", "class": "hedge", "geometry": shapely.LineString([(425470, 560500), (425530, 560500)]), "tags": {"barrier": "hedge"}},
    ]
    # Duplicate wall in OSM (must be deduplicated!)
    osm_lines = [
        {"geometry": shapely.LineString([(425450, 560520.4), (425550, 560520.4)]), "tags": {"barrier": "wall"}},
    ]

    region = _make_region(monkeypatch, tmp_path, ndsm=ndsm, vom=vom, infra=infra, osm_lines=osm_lines, buildings=[bld_poly])
    frame = _make_frame()
    out = hazards3d.build(region, frame)

    bars = out["bar"]
    walls = [b for b in bars if b["k"] == "wall"]
    fences = [b for b in bars if b["k"] == "fence"]
    hedges = [b for b in bars if b["k"] == "hedge"]

    assert len(walls) == 1  # OSM duplicate dropped!
    assert abs(walls[0]["h"] - 250) <= 25  # 2.5 m from non-tree nDSM
    assert max(walls[0]["p"][0::2]) == int(round(frame.half * 100))  # clipped at east edge

    assert len(fences) == 1  # 1.5 m piece dropped!
    assert fences[0]["h"] == 210  # from height tag

    # Hedge split into 2 pieces by building footprint (left 20 m, right 20 m), default height 1.6 m
    assert len(hedges) == 2
    for hg in hedges:
        assert hg["h"] == 160
        xs = hg["p"][0::2]
        # Neither piece enters building interior (-1000..+1000 cm)
        assert max(xs) <= -990 or min(xs) >= 990


# ---------------------------------------------------------------- poles


def test_poles_lamp_mast_floodlight_chimney(monkeypatch, tmp_path):
    ndsm = np.zeros((1000, 1000), np.uint8)
    # Lamp at (425480, 560500) with no LiDAR -> default 6 m
    # Lamp at (425520, 560500) with 8.5 m nDSM return -> 8.5 m
    ndsm[499:502, 519:522] = 34  # 8.5 m
    # Mast at (425500, 560540) with 35 m nDSM return
    ndsm[459:462, 499:502] = 140  # 35.0 m

    infra = [
        {"subtype": "transportation", "class": "street_lamp", "geometry": shapely.Point(425480, 560500), "tags": {"highway": "street_lamp"}},
        {"subtype": "transportation", "class": "street_lamp", "geometry": shapely.Point(425520, 560500), "tags": {"highway": "street_lamp"}},
        {"subtype": "communication", "class": "communication_tower", "geometry": shapely.Point(425500, 560540), "tags": {"man_made": "mast"}},
        {"subtype": "tower", "class": "lighting", "geometry": shapely.Point(425500, 560460), "tags": {"man_made": "mast", "tower:type": "lighting", "height": "18 m"}},
        # Outside square -> must be dropped
        {"subtype": "transportation", "class": "street_lamp", "geometry": shapely.Point(425100, 560500), "tags": {"highway": "street_lamp"}},
    ]
    osm_nodes = [
        {"geometry": shapely.Point(425530, 560530), "tags": {"man_made": "chimney", "height": "24"}},
        # Duplicate of Overture mast within 1 m -> must be deduplicated
        {"geometry": shapely.Point(425500.5, 560540.5), "tags": {"man_made": "mast"}},
    ]

    region = _make_region(monkeypatch, tmp_path, ndsm=ndsm, infra=infra, osm_nodes=osm_nodes)
    frame = _make_frame()
    out = hazards3d.build(region, frame)

    poles = out["poles"]
    by_k = {}
    for p in poles:
        assert all(isinstance(p[f], int) for f in ("x", "z", "h"))
        by_k.setdefault(p["k"], []).append(p)

    assert len(by_k["lamp"]) == 2
    lamp_hs = sorted(p["h"] for p in by_k["lamp"])
    assert lamp_hs == [600, 850]

    assert len(by_k["mast"]) == 1  # deduplicated!
    assert by_k["mast"][0]["h"] == 3500
    assert by_k["mast"][0]["z"] == -4000  # 40 m north -> -4000 cm

    assert len(by_k["floodlight"]) == 1
    assert by_k["floodlight"][0]["h"] == 1800

    assert len(by_k["chimney"]) == 1
    assert by_k["chimney"][0]["h"] == 2400


def test_power_clipped_ndsm_fallback_and_corner_continuity(monkeypatch, tmp_path):
    # 400 kV tower at centre with clipped 15 m nDSM (missed steel lattice top) -> must fall back to 46 m est=1
    ndsm = np.zeros((1000, 1000), np.uint8)
    ndsm[498:503, 498:503] = 60  # 15.0 m (implausibly short for 400 kV)
    # Corner pylon line bending 35 deg at centre (425500, 560500)
    p_w = (425400.0, 560500.0)
    p_c = (425500.0, 560500.0)
    p_ne = (425580.0, 560560.0)
    infra = [
        {"subtype": "power", "class": "power_tower", "geometry": shapely.Point(*p_w), "tags": {"power": "tower"}},
        {"subtype": "power", "class": "power_tower", "geometry": shapely.Point(*p_c), "tags": {"power": "tower"}},
        {"subtype": "power", "class": "power_tower", "geometry": shapely.Point(*p_ne), "tags": {"power": "tower"}},
        {
            "subtype": "power",
            "class": "power_line",
            "geometry": shapely.LineString([p_w, p_c, p_ne]),
            "tags": {"power": "line", "voltage": "400000", "cables": "6"},
        },
    ]
    region = _make_region(monkeypatch, tmp_path, ndsm=ndsm, infra=infra)
    frame = _make_frame()
    out = hazards3d.build(region, frame)

    towers = { (t["x"], t["z"]): t for t in out["power"]["towers"] }
    tc = towers[(0, 0)]
    assert tc["h"] == 4600 and tc.get("est") == 1

    # Every cable ending near the corner pylon (within 12 m) must share its exact attachment endpoint with its continuation!
    cables = out["power"]["cables"]
    assert len(cables) == 14  # 7 per span * 2 spans
    corner_ends = []
    for c in cables:
        pts = np.array(c["p"]).reshape(-1, 3)
        for ep in (pts[0], pts[-1]):
            if math.hypot(ep[0], ep[2]) < 1200:
                corner_ends.append((int(ep[0]), int(ep[1]), int(ep[2])))
    assert len(corner_ends) == 14
    # All 14 endpoints at the corner must pair up into 7 identical (x, y, z) attachment points!
    assert len(set(corner_ends)) == 7



def test_partial_overture_coverage_keeps_both_osm_line_tails(monkeypatch, tmp_path):
    y = 560500
    infra = [{
        "class": "minor_line",
        "geometry": shapely.LineString([(425410, y), (425590, y)]),
        "tags": {"cables": "1"},
    }]
    osm_lines = [{
        "geometry": shapely.LineString([(425375, y), (425625, y)]),
        "tags": {"power": "minor_line", "cables": "1"},
    }, {
        "geometry": shapely.LineString([(425500, y - 50), (425500, y + 50)]),
        "tags": {"power": "minor_line", "cables": "1"},
    }]
    region = _make_region(monkeypatch, tmp_path, infra=infra, osm_lines=osm_lines)
    cables = hazards3d.build(region, _make_frame())["power"]["cables"]
    crossing, = [c for c in cables if set(c["p"][::3]) == {0}]
    assert min(crossing["p"][2::3]) == -5000 and max(crossing["p"][2::3]) == 5000
    extents = sorted((min(c["p"][::3]), max(c["p"][::3])) for c in cables if c is not crossing)
    assert extents == [(-12500, -9000), (-9000, 9000), (9000, 12500)]


def test_pole_dedup_matches_kind_and_keeps_tallest_mapped_height(monkeypatch, tmp_path):
    infra = [
        {"class": "street_lamp", "geometry": shapely.Point(425500, 560500)},
        {"class": "communication_tower", "geometry": shapely.Point(425504, 560500),
         "tags": {"height": "25 m"}},
    ]
    osm_nodes = [
        # The lamp is closer, but the Overture mast is the matching feature.
        {"geometry": shapely.Point(425501, 560500), "tags": {"man_made": "mast", "height": "40 m"}},
        {"geometry": shapely.Point(425501, 560485), "tags": {"man_made": "mast", "height": "30 m"}},
        {"geometry": shapely.Point(425501, 560499), "tags": {"man_made": "chimney", "height": "35 m"}},
    ]
    region = _make_region(monkeypatch, tmp_path, infra=infra, osm_nodes=osm_nodes)
    poles = hazards3d.build(region, _make_frame())["poles"]
    assert sorted((p["k"], p["h"], p["x"]) for p in poles) == [
        ("chimney", 3500, 100), ("lamp", 600, 0), ("mast", 3000, 100), ("mast", 4000, 400),
    ]


def test_osm_hazard_areas_use_centroids_and_mapped_heights(monkeypatch, tmp_path):
    region = _make_region(monkeypatch, tmp_path)
    _write_osm(region.cache_dir / "osm_areas.parquet", [
        {"geometry": shapely.box(425491, 560501, 425495, 560505),
         "tags": {"man_made": "mast", "height": "35"}},
        {"geometry": shapely.box(425501, 560501, 425505, 560505),
         "tags": {"man_made": "chimney", "height": "45"}},
        {"geometry": shapely.box(425511, 560501, 425515, 560505),
         "tags": {"man_made": "tower", "building": "yes", "height": "55"}},
        {"geometry": shapely.box(425521, 560501, 425525, 560505),
         "tags": {"power": "tower", "height": "65", "man_made": "tower"}},
    ])
    out = hazards3d.build(region, _make_frame())
    assert sorted((p["k"], p["x"], p["z"], p["h"]) for p in out["poles"]) == [
        ("chimney", 300, -300, 4500), ("mast", -700, -300, 3500), ("mast", 1300, -300, 5500),
    ]
    assert [(p["k"], p["x"], p["z"], p["h"]) for p in out["power"]["towers"]] == [
        ("tower", 2300, -300, 6500),
    ]


def test_osm_extraction_retains_node_tagged_only_as_power_pole():
    from spotfinder.sources.osm import _Collector

    collector = _Collector()
    collector.apply_buffer(b'<osm version="0.6"><node id="1" lat="55" lon="-1">'
                           b'<tag k="power" v="pole"/></node></osm>', "osm")
    assert [(osm_id, tags) for osm_id, _, tags in collector.nodes] == [("n1", {"power": "pole"})]


@pytest.mark.parametrize(("voltage", "clearance"), [(33000, 5.2), (132000, 6.7), (275000, 7.0), (400000, 7.6)])
def test_estimated_wire_preserves_voltage_clearance_over_terrain(monkeypatch, tmp_path, voltage, clearance):
    # A long span with a narrow ridge between the regular wire vertices.
    y = 560500
    p0, p1 = (425100, y), (425900, y)
    dtm = np.full((500, 500), 60.0)
    dtm[:, 248] = 75.0
    region = _make_region(monkeypatch, tmp_path, dtm=dtm, infra=[
        {"class": "power_tower", "geometry": shapely.Point(*p), "tags": {"height": "25"}}
        for p in (p0, p1)
    ] + [{
        "class": "power_line", "geometry": shapely.LineString([p0, p1]),
        "tags": {"voltage": str(voltage), "cables": "1"},
    }])
    frame = _make_frame()
    frame.ground[:, 81] = 24.0
    frame.cls[:, 81] = 2
    cable, = hazards3d.build(region, frame)["power"]["cables"]
    assert cable["est"] == 1
    wire = np.asarray(cable["p"]).reshape(-1, 3) / 100
    xs = np.linspace(-159.9, 159.9, 3200)
    ys = np.interp(xs, wire[:, 0], wire[:, 1])
    zs = np.zeros_like(xs)
    road_clearance = clearance + 0.6 * ((2 <= xs) & (xs < 4)) if voltage == 33000 else clearance
    terrain = np.maximum(frame.ground_at(xs, zs), np.where((-4 <= xs) & (xs < -2), 25, 10))
    assert np.min(ys - terrain - road_clearance) >= -1e-6


def test_estimated_wire_remains_visible_when_straight_chord_cannot_clear_ridge(monkeypatch, tmp_path):
    p0, p1 = (425400, 560500), (425600, 560500)
    region = _make_region(monkeypatch, tmp_path, infra=[
        {"class": "power_tower", "geometry": shapely.Point(*p)} for p in (p0, p1)
    ] + [{
        "class": "power_line", "geometry": shapely.LineString([p0, p1]),
        "tags": {"voltage": "132000", "cables": "1"},
    }])
    frame = _make_frame()
    frame.ground[:, 81] = 45
    power = hazards3d.build(region, frame)["power"]
    wire, = power["cables"]
    assert wire["est"] == 1
    pts = np.asarray(wire["p"]).reshape(-1, 3) / 100
    assert np.interp([2, 3, 4], pts[:, 0], pts[:, 1]).min() >= 51.7
    assert pts[[0, -1], 1] == pytest.approx([34.84, 34.84])


def test_tall_pylons_use_corroborated_returns_or_merged_mapped_height(monkeypatch, tmp_path):
    xs = [425400, 425450, 425500, 425550]
    y = 560500
    region = _make_region(monkeypatch, tmp_path, infra=[
        {"class": "power_tower", "geometry": shapely.Point(x, y), "tags": {"voltage": "400000"}}
        for x in xs
    ], osm_nodes=[
        {"geometry": shapely.Point(xs[1] + 1, y), "tags": {"power": "tower", "height": "190 m"}},
        {"geometry": shapely.Point(xs[3], y), "tags": {"power": "pole", "height": "12 m"}},
    ])
    points = {
        "x": [xs[0]] * 3 + [xs[2]] * 3,
        "y": [y] * 6,
        "z": [160, 218, 220, 92, 93, 225],
        "cls": [1] * 6,
    }
    towers = hazards3d.build(region, _make_frame(), points=points)["power"]["towers"]
    assert sorted((t["x"], t["k"], t["h"], t.get("est")) for t in towers) == [
        (-10000, "tower", 16000, None), (-5000, "tower", 19000, 1),
        (0, "tower", 3300, None), (5000, "pole", 1200, 1), (5000, "tower", 4600, 1),
    ]


@pytest.mark.parametrize("value", [float("nan"), float("inf"), -float("inf")])
def test_cm_rejects_nonfinite_values(value):
    from spotfinder.scene_frame import cm

    with pytest.raises(ValueError):
        cm(value)
    with pytest.raises(ValueError):
        cm([2, value])


def test_invalid_support_does_not_drop_other_hazards(monkeypatch, tmp_path, caplog):
    y = 560500
    bad, good, other = (425450, y), (425500, y), (425550, y)
    region = _make_region(monkeypatch, tmp_path, infra=[
        {"class": "power_tower", "geometry": shapely.Point(*p)} for p in (bad, good, other)
    ] + [
        {"class": "power_line", "geometry": shapely.LineString([p, good]), "tags": {"cables": "1"}}
        for p in (bad, other)
    ])
    frame = _make_frame()
    frame.ground[80, 55] = np.nan
    power = hazards3d.build(region, frame)["power"]
    assert sorted(t["x"] for t in power["towers"]) == [0, 5000]
    assert len(power["cables"]) == 1
    assert "support" in caplog.text and "non-finite" in caplog.text


def test_hazards_read_parquets_without_tags(monkeypatch, tmp_path):
    from spotfinder.sources import osm

    region = _make_region(monkeypatch, tmp_path)
    c = region.cache_dir
    p = shapely.Point(425500, 560500)
    gpd.GeoDataFrame({"class": ["power_tower", "street_lamp"]}, geometry=[p, p], crs=config.BNG).to_parquet(
        c / "overture_infrastructure.parquet")
    for kind in ("lines", "nodes", "areas"):
        gpd.GeoDataFrame(geometry=[p], crs=config.BNG).to_parquet(c / f"osm_{kind}.parquet")
    out = hazards3d.build(region, _make_frame())
    assert out["power"]["towers"][0]["h"] == 2700
    assert out["poles"][0]["h"] == 600
    assert all(part["tags"].tolist() == [{}] for part in osm.extract(region).values())


def test_measured_wire_and_tower_use_same_top_at_cliff(monkeypatch, tmp_path):
    y = 560500
    p0, p1 = (425400, y), (425600, y)
    region = _make_region(monkeypatch, tmp_path, dtm=np.full((500, 500), 60.0), infra=[
        {"class": "power_tower", "geometry": shapely.Point(*p)} for p in (p0, p1)
    ] + [{
        "class": "power_line", "geometry": shapely.LineString([p0, p1]),
        "tags": {"voltage": "400000", "cables": "1"},
    }])
    frame = _make_frame()
    frame.ground[:, :31] = 0
    u = np.linspace(0.1, 0.9, 50)
    points = {
        "x": np.r_[p0[0], p1[0], p0[0] + 200 * u],
        "y": np.full(len(u) + 2, y),
        "z": np.r_[104, 104, 100 - 4 * 5 * u * (1 - u)],
        "cls": np.ones(len(u) + 2),
    }
    power = hazards3d.build(region, frame, points=points)["power"]
    cable, = power["cables"]
    assert "est" not in cable
    tower = min(power["towers"], key=lambda t: t["x"])
    assert cable["p"][1] == pytest.approx(tower["y"] + tower["h"] - 400, abs=50)
