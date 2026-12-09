"""Unit tests for EA NLP LAZ fetching, chunked 1 m derivation, and WCS comparison."""

from __future__ import annotations

import importlib.util
import json
import os
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import laspy
import numpy as np
import rasterio

from spotfinder import cli
from spotfinder.config import BNG, Region
from spotfinder.sources import laz_derive, lidar_laz


def _write_synthetic_laz(
    path: Path,
    points: list[tuple],
    *,
    point_format: int = 6,
    version: str = "1.4",
    offsets: tuple[float, float, float] = (425000.0, 563000.0, 0.0),
) -> None:
    """Write a LAS 1.4 fmt 6 or LAS 1.2 fmt 1 LAZ file.

    Each tuple is `(x, y, z, classification, withheld)` or
    `(x, y, z, classification, withheld, overlap)`.
    """
    hdr = laspy.LasHeader(point_format=point_format, version=version)
    hdr.scales = np.array([0.001, 0.001, 0.001])
    hdr.offsets = np.array(offsets, dtype=np.float64)
    las = laspy.LasData(hdr)
    arr = np.array([(p[0], p[1], p[2]) for p in points], dtype=np.float64)
    las.x = arr[:, 0]
    las.y = arr[:, 1]
    las.z = arr[:, 2]
    las.classification = np.array([p[3] for p in points], dtype=np.uint8)
    las.withheld = np.array([bool(p[4]) for p in points], dtype=bool)
    if "overlap" in hdr.point_format.dimension_names:
        las.overlap = np.array([bool(p[5]) if len(p) > 5 else False for p in points], dtype=bool)
    las.write(path)


def _load_compare_wcs_module():
    script_path = Path(__file__).resolve().parent.parent / "scripts" / "compare_wcs.py"
    spec = importlib.util.spec_from_file_location("compare_wcs", script_path)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


class TestOsGridMapping(unittest.TestCase):
    def test_bng_to_os_tile_and_inverse(self) -> None:
        cases = [
            (425000, 560000, "NZ2560"),
            (429999, 564999, "NZ2560"),
            (405000, 550000, "NZ0550"),
            (395000, 580000, "NY9580"),
            (530000, 180000, "TQ3080"),
            (0, 0, "SV0000"),
            (460000, 1210000, "HP6010"),
        ]
        for x, y, expected in cases:
            tid = lidar_laz.bng_to_os_tile(x, y)
            self.assertEqual(tid, expected)
            bx0, by0, bx1, by1 = lidar_laz.os_tile_bounds(tid)
            self.assertLessEqual(bx0, x)
            self.assertLess(x, bx1)
            self.assertLessEqual(by0, y)
            self.assertLess(y, by1)
            self.assertEqual(bx1 - bx0, 5000)
            self.assertEqual(by1 - by0, 5000)

    def test_squares_to_tiles_preserves_order_and_deduplicates(self) -> None:
        sqs = [
            (425000, 563000),  # NZ2560
            (407000, 550000),  # NZ0550
            (426000, 564000),  # NZ2560 (dup)
            (436000, 566000),  # NZ3565
        ]
        tiles = lidar_laz.squares_to_tiles(sqs)
        self.assertEqual(
            tiles,
            [
                ("NZ2560", (425000, 560000)),
                ("NZ0550", (405000, 550000)),
                ("NZ3565", (435000, 565000)),
            ],
        )


class TestLazDeriveFixes(unittest.TestCase):
    def _base_ground(self, x0: int, y0: int, size: int, z0: float = 50.0, skip=None) -> list[tuple]:
        y1 = y0 + size
        pts = []
        for r in range(size):
            for c in range(size):
                if skip and skip(r, c):
                    continue
                pts.append((x0 + c + 0.5, y1 - r - 0.5, z0, 2, False))
        return pts

    # Fix 1: 90 m class-5 mast + mostly-above-40m column
    def test_fix1_class5_mast_above_tree_max_hag(self) -> None:
        x0, y0, size = 425000, 563000, 8
        y1 = y0 + size
        pts = self._base_ground(x0, y0, size, z0=50.0)
        # Col (2,2): pure 90 m mast in class 5 (55 m, 90 m) -> hard=1, canopy_top=90, canopy_base=NaN, veg_density=0
        pts.append((x0 + 2.5, y1 - 2.5, 50.0 + 55.0, 5, False))
        pts.append((x0 + 2.5, y1 - 2.5, 50.0 + 90.0, 5, False))
        # Col (2,4): mast column mostly > 40 m (20 m lattice + 50 m + 85 m, 2/3 > 40 m) -> whole column hard, no canopy_base
        pts.append((x0 + 4.5, y1 - 2.5, 50.0 + 20.0, 5, False))
        pts.append((x0 + 4.5, y1 - 2.5, 50.0 + 50.0, 5, False))
        pts.append((x0 + 4.5, y1 - 2.5, 50.0 + 85.0, 5, False))
        # Col (2,6): real tree <= 40 m (6 m, 12 m, 18 m) + 1 crane boom at 55 m (1/4 > 40 m -> NOT mast_col)
        for h in (6.0, 12.0, 18.0, 55.0):
            pts.append((x0 + 6.5, y1 - 2.5, 50.0 + h, 5, False))

        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "mast.laz"
            d = Path(tmp) / "derived"
            _write_synthetic_laz(p, pts)
            laz_derive.derive_tile(p, derived_dir=d, bounds=(x0, y0, x0 + size, y1), buffer_m=0)

            with rasterio.open(d / "mast" / "canopy_top.tif") as s:
                ctop = s.read(1)
            with rasterio.open(d / "mast" / "canopy_base.tif") as s:
                cbase = s.read(1)
            with rasterio.open(d / "mast" / "hard.tif") as s:
                hard = s.read(1)
            with rasterio.open(d / "mast" / "veg_density.tif") as s:
                vden = s.read(1)
            with rasterio.open(d / "mast" / "open_under.tif") as s:
                ou = s.read(1)

            # Pure 90 m mast
            self.assertAlmostEqual(float(ctop[2, 2]), 90.0, places=2)
            self.assertEqual(int(hard[2, 2]), 1)
            self.assertTrue(np.isnan(cbase[2, 2]))
            self.assertEqual(float(vden[2, 2]), 0.0)
            self.assertTrue(np.isnan(ou[2, 2]))

            # Mast column mostly > 40 m: 20 m return is reclassified as hard, not vegetation
            self.assertAlmostEqual(float(ctop[2, 4]), 85.0, places=2)
            self.assertEqual(int(hard[2, 4]), 1)
            self.assertTrue(np.isnan(cbase[2, 4]))
            self.assertEqual(float(vden[2, 4]), 0.0)

            # Real tree under overhanging 55 m boom: hard=1, tree canopy_base=6 m preserved, open_under=5.5 m
            self.assertAlmostEqual(float(ctop[2, 6]), 55.0, places=2)
            self.assertEqual(int(hard[2, 6]), 1)
            self.assertAlmostEqual(float(cbase[2, 6]), 6.0, places=2)
            self.assertAlmostEqual(float(ou[2, 6]), 5.5, places=2)
            self.assertAlmostEqual(float(vden[2, 6]), 3.0 / 5.0, places=3)

    # Fix 2: hard.tif nodata=255 on uncovered/sea pixels
    def test_fix2_hard_nodata_255_for_uncovered_sea(self) -> None:
        x0, y0, size = 425000, 563000, 40
        y1 = y0 + size
        # Land only on cols 0..9; cols 35..39 are >20 m away -> uncovered sea
        pts = [
            (x0 + c + 0.5, y1 - r - 0.5, 10.0, 2, False)
            for r in range(size) for c in range(10)
        ]
        pts.append((x0 + 2.5, y1 - 5.5, 20.0, 6, False))  # building on land
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "coast.laz"
            d = Path(tmp) / "derived"
            _write_synthetic_laz(p, pts)
            laz_derive.derive_tile(p, derived_dir=d, bounds=(x0, y0, x0 + size, y1), buffer_m=0)
            with rasterio.open(d / "coast" / "hard.tif") as src:
                self.assertEqual(src.nodata, 255)
                hard = src.read(1)
                self.assertEqual(hard.dtype, np.uint8)
                self.assertEqual(int(hard[5, 2]), 1)    # building
                self.assertEqual(int(hard[5, 5]), 0)    # covered open ground
                self.assertEqual(int(hard[5, 38]), 255) # uncovered sea

    # Fix 3: two adjacent tiles with a seam + half-open [x0,x1) x (y0,y1] bounds
    def test_fix3_adjacent_tile_seam_buffer_and_half_open_bounds(self) -> None:
        # West tile [425000, 425040) x (563000, 563040], East tile [425040, 425080) x (563000, 563040]
        # West tile has ground at z=100 right up to x=425039.5;
        # East tile has NO points in its westernmost 25 m (cols 0..24) except land starting at col 26 (x=425066.5).
        # With 50 m neighbour buffer, East tile cols 0..19 stay valid (within 20 m of West tile) and get ground=100!
        # Also place an exact-boundary point at x=425040.0 (height +15 m): must land ONLY in East col 0, NOT West col 39!
        y0, y1 = 563000.0, 563040.0
        west_pts = [
            (425000.0 + c + 0.5, y1 - r - 0.5, 100.0, 2, False)
            for r in range(40) for c in range(40)
        ]
        # Exact boundary point on shared edge x=425040.0 (stored in west file to test half-open filtering!)
        west_pts.append((425040.0, 563020.5, 115.0, 6, False))

        east_pts = [
            (425040.0 + c + 0.5, y1 - r - 0.5, 100.0, 2, False)
            for r in range(40) for c in range(26, 40)
        ]
        # Exact south boundary point y=563000.0 must be excluded by (y0, y1]
        east_pts.append((425070.5, 563000.0, 150.0, 6, False))
        # Exact north boundary point y=563040.0 must be included at row=0 by (y0, y1]
        east_pts.append((425070.5, 563040.0, 112.0, 6, False))

        with tempfile.TemporaryDirectory() as tmp:
            raw = Path(tmp) / "raw"
            der = Path(tmp) / "derived"
            raw.mkdir()
            w_laz = raw / "tile_west.laz"
            e_laz = raw / "tile_east.laz"
            _write_synthetic_laz(w_laz, west_pts)
            _write_synthetic_laz(e_laz, east_pts)

            rw = laz_derive.derive_tile(
                w_laz, derived_dir=der, bounds=(425000, 563000, 425040, 563040), buffer_m=50.0
            )
            re_ = laz_derive.derive_tile(
                e_laz, derived_dir=der, bounds=(425040, 563000, 425080, 563040), buffer_m=50.0
            )
            self.assertEqual(rw.neighbours_used, 1)
            self.assertEqual(re_.neighbours_used, 1)

            with rasterio.open(der / "tile_west" / "canopy_top.tif") as sw, \
                    rasterio.open(der / "tile_east" / "canopy_top.tif") as se, \
                    rasterio.open(der / "tile_west" / "hard.tif") as hw, \
                    rasterio.open(der / "tile_east" / "hard.tif") as he:
                w_ct = sw.read(1)
                e_ct = se.read(1)
                w_h = hw.read(1)
                e_h = he.read(1)

            # Half-open X: point at x=425040.0 excluded from west col 39, included in east col 0
            r_mid = int(563040 - 563020.5)  # row 19
            self.assertAlmostEqual(float(w_ct[r_mid, 39]), 0.0, places=2)
            self.assertEqual(int(w_h[r_mid, 39]), 0)
            self.assertAlmostEqual(float(e_ct[r_mid, 0]), 15.0, places=2)
            self.assertEqual(int(e_h[r_mid, 0]), 1)

            # Seam dilation across boundary: East col 5 (5 m from West tile, 21 m from East points)
            # would be NaN without neighbour buffer, but IS valid (0.0 m) with 50 m neighbour buffer!
            self.assertTrue(np.isfinite(e_ct[10, 5]))
            self.assertEqual(int(e_h[10, 5]), 0)

            # Half-open Y: y=563040.0 included at row 0; y=563000.0 excluded from row 39
            self.assertAlmostEqual(float(e_ct[0, 30]), 12.0, places=2)
            self.assertAlmostEqual(float(e_ct[39, 30]), 0.0, places=2)

    # Fix 4: LAS 1.2 fmt 1 + excluded classes (7, 12, 18) + flags (withheld, overlap) + ground (2, 8, 11) + class 0
    def test_fix4_las12_fmt1_classes_and_flags(self) -> None:
        x0, y0, size = 425000, 563000, 8
        y1 = y0 + size
        pts12 = []
        # Ground via class 2 (rows 0..2), class 8 model key-point (rows 3..5), class 11 road (rows 6..7)
        for r in range(size):
            gcls = 2 if r < 3 else (8 if r < 6 else 11)
            for c in range(size):
                pts12.append((x0 + c + 0.5, y1 - r - 0.5, 20.0, gcls, False))
        # Class 0 at (1,1) height 4.0 m -> behaves like class 1 (hard=1, canopy_top=4.0)
        pts12.append((x0 + 1.5, y1 - 1.5, 24.0, 0, False))
        # Excluded points at (4,4): class 7, class 12 (overlap), class 18, withheld=True -> all ignored
        pts12.append((x0 + 4.5, y1 - 4.5, 70.0, 7, False))
        pts12.append((x0 + 4.5, y1 - 4.5, 65.0, 12, False))
        pts12.append((x0 + 4.5, y1 - 4.5, 80.0, 18, False))
        pts12.append((x0 + 4.5, y1 - 4.5, 55.0, 5, True))
        # Real tree on class-11 road ground at (6,2): height 10 m
        pts12.append((x0 + 2.5, y1 - 6.5, 30.0, 5, False))

        with tempfile.TemporaryDirectory() as tmp:
            p12 = Path(tmp) / "las12.laz"
            d = Path(tmp) / "derived"
            _write_synthetic_laz(p12, pts12, point_format=1, version="1.2")
            res12 = laz_derive.derive_tile(p12, derived_dir=d, bounds=(x0, y0, x0 + size, y1), buffer_m=0)
            self.assertEqual(res12.las_format, "LAS 1.2 fmt 1")

            with rasterio.open(d / "las12" / "canopy_top.tif") as s:
                ct = s.read(1)
            with rasterio.open(d / "las12" / "hard.tif") as s:
                hd = s.read(1)
            with rasterio.open(d / "las12" / "canopy_base.tif") as s:
                cb = s.read(1)

            self.assertAlmostEqual(float(ct[1, 1]), 4.0, places=2)
            self.assertEqual(int(hd[1, 1]), 1)        # class 0 behaves like class 1
            self.assertAlmostEqual(float(ct[4, 4]), 0.0, places=2)  # 7, 12, 18, withheld ignored
            self.assertEqual(int(hd[4, 4]), 0)
            self.assertAlmostEqual(float(ct[6, 2]), 10.0, places=2)  # class 11 road used as ground
            self.assertAlmostEqual(float(cb[6, 2]), 10.0, places=2)

            # Also verify LAS 1.4 fmt 6 overlap flag is excluded
            pts14 = self._base_ground(x0, y0, size, z0=20.0)
            pts14.append((x0 + 3.5, y1 - 3.5, 50.0, 6, False, True))  # overlap=True -> ignored
            p14 = Path(tmp) / "las14.laz"
            _write_synthetic_laz(p14, pts14, point_format=6, version="1.4")
            laz_derive.derive_tile(p14, derived_dir=d, bounds=(x0, y0, x0 + size, y1), buffer_m=0)
            with rasterio.open(d / "las14" / "canopy_top.tif") as s:
                self.assertAlmostEqual(float(s.read(1)[3, 3]), 0.0, places=2)

    # Fix 5: infer_bounds uses tile id from filename (ignores stray points) and keeps float res
    def test_fix5_infer_bounds_tile_id_and_float_res(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # OS tile filename with a stray outlier 500 m outside NZ2560
            p_os = Path(tmp) / "NZ2560.laz"
            _write_synthetic_laz(
                p_os,
                [
                    (425100.0, 560100.0, 10.0, 2, False),
                    (430500.0, 565500.0, 10.0, 2, False),  # stray point outside NZ2560!
                ],
                offsets=(425000.0, 560000.0, 0.0),
            )
            with laspy.open(p_os) as r:
                b = laz_derive.infer_bounds(p_os, r.header, res=1.0)
            self.assertEqual(b, (425000.0, 560000.0, 430000.0, 565000.0))

            # Non-OS filename with float res=0.5
            p_sub = Path(tmp) / "patch.laz"
            _write_synthetic_laz(
                p_sub,
                [
                    (425000.1, 563000.2, 10.0, 2, False),
                    (425002.6, 563002.4, 10.0, 2, False),
                ],
            )
            with laspy.open(p_sub) as r:
                bf = laz_derive.infer_bounds(p_sub, r.header, res=0.5)
            self.assertEqual(bf, (425000.0, 563000.0, 425003.0, 563002.5))

    # Fix 6: open_under uses min(canopy_base, hard_base); wire above canopy does not zero it; 0 only if hard_base < 2 m
    def test_fix6_open_under_wire_above_and_hard_below(self) -> None:
        x0, y0, size = 425000, 563000, 8
        y1 = y0 + size
        pts = self._base_ground(x0, y0, size, z0=50.0)
        # (2,1): wire at 20 m ABOVE tree canopy (canopy_base=5 m, top=10 m) -> open_under = 4.5 m
        pts.append((x0 + 1.5, y1 - 2.5, 55.0, 5, False))
        pts.append((x0 + 1.5, y1 - 2.5, 60.0, 5, False))
        pts.append((x0 + 1.5, y1 - 2.5, 70.0, 1, False))
        # (2,3): bridge/wire at 3.5 m BELOW tree canopy (canopy_base=9 m) -> open_under = 3.0 m
        pts.append((x0 + 3.5, y1 - 2.5, 59.0, 5, False))
        pts.append((x0 + 3.5, y1 - 2.5, 53.5, 1, False))
        # (2,5): wall at 1.8 m (< 2 m) under tree canopy (canopy_base=7 m) -> open_under = 0.0 m
        pts.append((x0 + 5.5, y1 - 2.5, 57.0, 5, False))
        pts.append((x0 + 5.5, y1 - 2.5, 51.8, 1, False))

        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "wire.laz"
            d = Path(tmp) / "derived"
            _write_synthetic_laz(p, pts)
            laz_derive.derive_tile(p, derived_dir=d, bounds=(x0, y0, x0 + size, y1), buffer_m=0)
            with rasterio.open(d / "wire" / "open_under.tif") as s:
                ou = s.read(1)
            with rasterio.open(d / "wire" / "hard.tif") as s:
                hd = s.read(1)

            self.assertEqual(int(hd[2, 1]), 1)
            self.assertAlmostEqual(float(ou[2, 1]), 4.5, places=2)  # wire above canopy does NOT zero it
            self.assertEqual(int(hd[2, 3]), 1)
            self.assertAlmostEqual(float(ou[2, 3]), 3.0, places=2)  # hard_base=3.5 caps ceiling
            self.assertEqual(int(hd[2, 5]), 1)
            self.assertAlmostEqual(float(ou[2, 5]), 0.0, places=2)  # hard_base=1.8 < 2 m -> 0

    # Fix 8: _fill_ground skips ~valid sea pixels and reports honest per-tile VmRSS
    def test_fix8_fill_ground_skips_invalid_and_reports_rss(self) -> None:
        g = np.full((60, 60), np.nan, dtype=np.float32)
        valid = np.zeros((60, 60), dtype=bool)
        valid[:20, :20] = True
        g[:20, :20] = 30.0
        g[5:10, 5:10] = np.nan  # interior land gap under building
        filled = laz_derive._fill_ground(g, valid, max_search_dist=50)
        self.assertTrue(np.all(np.isfinite(filled[valid])))
        self.assertAlmostEqual(float(filled[7, 7]), 30.0, places=2)
        self.assertTrue(np.all(np.isnan(filled[~valid])))  # sea untouched

        self.assertGreater(laz_derive._current_rss_mb(), 0.0)

    # Fix 9: veg_density is a 0..1 fraction of returns (>1 m veg, c5<=40 m) / all valid returns
    def test_fix9_veg_density_fraction(self) -> None:
        x0, y0, size = 425000, 563000, 6
        y1 = y0 + size
        pts = self._base_ground(x0, y0, size, z0=10.0)
        # (2,2): 1 ground + 1 class-3 grass at 0.2 m (<=1 m) + 2 class-5 branches (5 m, 8 m) => 2 / 4 = 0.5
        pts.append((x0 + 2.5, y1 - 2.5, 10.2, 3, False))
        pts.append((x0 + 2.5, y1 - 2.5, 15.0, 5, False))
        pts.append((x0 + 2.5, y1 - 2.5, 18.0, 5, False))
        # (2,4): 1 ground + 3 class-4/5 veg > 1 m => 3 / 4 = 0.75
        pts.append((x0 + 4.5, y1 - 2.5, 11.5, 4, False))
        pts.append((x0 + 4.5, y1 - 2.5, 14.0, 5, False))
        pts.append((x0 + 4.5, y1 - 2.5, 16.0, 5, False))

        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "vden.laz"
            d = Path(tmp) / "derived"
            _write_synthetic_laz(p, pts)
            laz_derive.derive_tile(p, derived_dir=d, bounds=(x0, y0, x0 + size, y1), buffer_m=0)
            with rasterio.open(d / "vden" / "veg_density.tif") as s:
                vd = s.read(1)
            self.assertAlmostEqual(float(vd[2, 2]), 0.5, places=3)
            self.assertAlmostEqual(float(vd[2, 4]), 0.75, places=3)
            self.assertAlmostEqual(float(vd[0, 0]), 0.0, places=3)
            self.assertTrue(np.all((vd >= 0.0) & (vd <= 1.0)))

    # Fix 11: is_derived re-derives when source .laz is newer than outputs
    def test_fix11_is_derived_checks_source_mtime(self) -> None:
        x0, y0, size = 425000, 563000, 4
        pts = self._base_ground(x0, y0, size, z0=10.0)
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "fresh.laz"
            d = Path(tmp) / "derived"
            _write_synthetic_laz(p, pts)
            r1 = laz_derive.derive_tile(p, derived_dir=d, bounds=(x0, y0, x0 + size, y0 + size), buffer_m=0)
            self.assertEqual(r1.status, "ok")
            r2 = laz_derive.derive_tile(p, derived_dir=d, bounds=(x0, y0, x0 + size, y0 + size), buffer_m=0)
            self.assertEqual(r2.status, "skipped")

            # Bump source .laz mtime into the future -> must re-derive
            future = (d / "fresh" / "canopy_top.tif").stat().st_mtime + 10.0
            os.utime(p, (future, future))
            self.assertFalse(laz_derive.is_derived(d / "fresh", source_laz=p))
            r3 = laz_derive.derive_tile(p, derived_dir=d, bounds=(x0, y0, x0 + size, y0 + size), buffer_m=0)
            self.assertEqual(r3.status, "ok")


class TestLazDownloaderFixes(unittest.TestCase):
    def _make_zip(self, tmp: Path, name: str, pts: list[tuple]) -> tuple[bytes, int]:
        src = tmp / f"{name}_src.laz"
        _write_synthetic_laz(src, pts)
        zp = tmp / f"{name}.zip"
        with zipfile.ZipFile(zp, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.write(src, arcname=f"{name}_P_12345_20220101_20220101.laz")
        return zp.read_bytes(), src.stat().st_size

    # Fix 7: size cap counts pre-existing .laz, checks Content-Length and extracted size, GiB, sidecar prefer_year
    def test_fix7_size_cap_content_length_extracted_and_prefer_year(self) -> None:
        self.assertEqual(lidar_laz.GIB, 1024 ** 3)
        with tempfile.TemporaryDirectory() as tmp:
            tmp_p = Path(tmp)
            raw_dir = tmp_p / "raw"
            raw_dir.mkdir()
            # Pre-existing unrelated LAZ file in raw_dir already consuming bytes
            unrelated = raw_dir / "NZ9090.laz"
            _write_synthetic_laz(unrelated, [(490500.0, 590500.0, 10.0, 2, False)])
            unrelated_sz = unrelated.stat().st_size

            # Build a zip whose extracted LAZ is larger than the compressed zip
            big_pts = [(405500.0 + (i % 50) * 0.1, 550500.0 + (i // 50) * 0.1, 10.0, 2, False) for i in range(400)]
            zbytes, extracted_sz = self._make_zip(tmp_p, "NZ0550", big_pts)

            class FakeResp:
                def __init__(self, status_code=200, json_data=None, body=b"", headers=None):
                    self.status_code = status_code
                    self._json = json_data
                    self._body = body
                    self.headers = headers or {}
                    self.streamed = False

                def json(self):
                    return self._json

                def iter_content(self, chunk_size=1024):
                    self.streamed = True
                    yield self._body

                def close(self):
                    pass

                def __enter__(self):
                    return self

                def __exit__(self, *args):
                    pass

            # 7a. Content-Length exceeds remaining budget (after counting unrelated NZ9090.laz) -> capped without streaming
            resp_cl = FakeResp(200, body=zbytes, headers={"Content-Length": str(len(zbytes) + 5000)})
            with mock.patch("spotfinder.sources.lidar_laz._make_session") as mk:
                sess = mock.MagicMock()
                sess.request.side_effect = [
                    FakeResp(200, json_data={"results": [{
                        "product": {"id": lidar_laz.NLP_PRODUCT}, "year": {"id": "2022"},
                        "resolution": {"id": "1"}, "tile": {"id": "NZ0550", "label": "NZ05se"},
                        "uri": "https://example.invalid/NZ0550.zip",
                    }]}),
                    resp_cl,
                ]
                mk.return_value = sess
                res = lidar_laz.fetch_squares(
                    [(407000, 550000)],
                    raw_dir=raw_dir,
                    max_bytes=unrelated_sz + len(zbytes) + 100,  # less than Content-Length!
                    delay_s=0.0,
                )
                self.assertEqual(res[0].status, "capped")
                self.assertFalse(resp_cl.streamed)

            # 7b. No Content-Length header; zip fits in budget, but extracted LAZ exceeds budget -> capped!
            self.assertGreater(extracted_sz, len(zbytes))
            with mock.patch("spotfinder.sources.lidar_laz._make_session") as mk:
                sess = mock.MagicMock()
                sess.request.side_effect = [
                    FakeResp(200, json_data={"results": [{
                        "product": {"id": lidar_laz.NLP_PRODUCT}, "year": {"id": "2022"},
                        "resolution": {"id": "1"}, "tile": {"id": "NZ0550", "label": "NZ05se"},
                        "uri": "https://example.invalid/NZ0550.zip",
                    }]}),
                    FakeResp(200, body=zbytes),  # no Content-Length
                ]
                mk.return_value = sess
                res = lidar_laz.fetch_squares(
                    [(407000, 550000)],
                    raw_dir=raw_dir,
                    max_bytes=unrelated_sz + len(zbytes) + 10,  # fits zip, too small for extracted_sz
                    delay_s=0.0,
                )
                self.assertEqual(res[0].status, "capped")
                self.assertFalse((raw_dir / "NZ0550.laz").exists())

            # 7c. Sidecar records year -> prefer_year re-fetches when cached year differs
            z2021, _ = self._make_zip(tmp_p, "NZ2560_21", [(425500.0, 563500.0, 10.0, 2, False)])
            z2022, _ = self._make_zip(tmp_p, "NZ2560_22", [(425500.0, 563500.0, 12.0, 2, False)])
            with mock.patch("spotfinder.sources.lidar_laz._make_session") as mk:
                sess = mock.MagicMock()
                sess.request.side_effect = [
                    FakeResp(200, json_data={"results": [{
                        "product": {"id": lidar_laz.NLP_PRODUCT}, "year": {"id": "2021"},
                        "resolution": {"id": "1"}, "tile": {"id": "NZ2560", "label": "NZ26se"},
                        "uri": "https://example.invalid/2021/NZ2560",
                    }]}),
                    FakeResp(200, body=z2021),
                    FakeResp(200, json_data={"results": [
                        {"product": {"id": lidar_laz.NLP_PRODUCT}, "year": {"id": "2021"},
                         "resolution": {"id": "1"}, "tile": {"id": "NZ2560", "label": "NZ26se"},
                         "uri": "https://example.invalid/2021/NZ2560"},
                        {"product": {"id": lidar_laz.NLP_PRODUCT}, "year": {"id": "2022"},
                         "resolution": {"id": "1"}, "tile": {"id": "NZ2560", "label": "NZ26se"},
                         "uri": "https://example.invalid/2022/NZ2560"},
                    ]}),
                    FakeResp(200, body=z2022),
                ]
                mk.return_value = sess
                r1 = lidar_laz.fetch_squares([(425000, 563000)], raw_dir=raw_dir, max_bytes=10 * lidar_laz.GIB, delay_s=0.0)
                self.assertEqual(r1[0].year, "2021")
                self.assertEqual(json.loads((raw_dir / "NZ2560.json").read_text())["year"], "2021")

                # Request prefer_year="2022" -> detects sidecar year=2021 mismatch and upgrades to 2022
                r2 = lidar_laz.fetch_squares(
                    [(425000, 563000)], raw_dir=raw_dir, max_bytes=10 * lidar_laz.GIB, delay_s=0.0, prefer_year="2022"
                )
                self.assertEqual(r2[0].status, "ok")
                self.assertEqual(r2[0].year, "2022")
                self.assertEqual(json.loads((raw_dir / "NZ2560.json").read_text())["year"], "2022")

                # Re-running with prefer_year="2022" now hits cache with zero extra requests
                r3 = lidar_laz.fetch_squares(
                    [(425000, 563000)], raw_dir=raw_dir, max_bytes=10 * lidar_laz.GIB, delay_s=0.0, prefer_year="2022"
                )
                self.assertEqual(r3[0].status, "cached")
                self.assertEqual(r3[0].year, "2022")

    # Fix 10: strict tile.id matching, no IndexError in _extract_laz_from_zip, capped non-nested retries
    def test_fix10_strict_tile_id_extract_error_and_retry_cap(self) -> None:
        # 10a. discover_tile_candidates refuses a different tile.id
        sess = mock.MagicMock()
        r_wrong = mock.MagicMock(status_code=200)
        r_wrong.json.return_value = {
            "results": [{
                "product": {"id": lidar_laz.NLP_PRODUCT}, "year": {"id": "2022"},
                "resolution": {"id": "1"}, "tile": {"id": "NZ3060", "label": "NZ36sw"},
                "uri": "https://example.invalid/NZ3060",
            }]
        }
        sess.request.return_value = r_wrong
        cands = lidar_laz.discover_tile_candidates(sess, 425000, 560000)  # asked for NZ2560, got NZ3060
        self.assertEqual(cands, [])

        # 10b. _extract_laz_from_zip with corrupt member 0 raises cleanly (never IndexError)
        with tempfile.TemporaryDirectory() as tmp:
            zp = Path(tmp) / "bad_multi.zip"
            with zipfile.ZipFile(zp, "w") as zf:
                zf.writestr("a.laz", b"not-a-valid-laz-header")
                zf.writestr("b.laz", b"also-invalid")
            with self.assertRaises(Exception) as ctx:
                lidar_laz._extract_laz_from_zip(zp, Path(tmp) / "out.laz")
            self.assertNotIsInstance(ctx.exception, IndexError)

        # 10c. download_tile caps total HTTP retries to `tries` (no 4x6 nesting)
        with tempfile.TemporaryDirectory() as tmp:
            sess2 = mock.MagicMock()
            r500 = mock.MagicMock(status_code=500, headers={})
            r500.__enter__.return_value = r500
            r500.__exit__.return_value = False
            sess2.request.return_value = r500
            rec = lidar_laz.TileRecord("NZ2560", "NZ26se", "2021", "1", "https://example.invalid/500", 425000, 560000)
            with mock.patch("spotfinder.sources.lidar_laz.time.sleep"):
                res = lidar_laz.download_tile(sess2, rec, raw_dir=Path(tmp), tries=3)
            self.assertEqual(res.status, "error")
            self.assertEqual(sess2.request.call_count, 3)

    def test_year_fallback_on_404_and_cli_derive(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_p = Path(tmp)
            raw_dir = tmp_p / "raw"
            der_dir = tmp_p / "derived"
            raw_dir.mkdir()
            zbytes, _ = self._make_zip(tmp_p, "NZ4520", [(445500.0, 520500.0, 5.0, 2, False)])

            class FakeResp:
                def __init__(self, status_code=200, json_data=None, body=b""):
                    self.status_code = status_code
                    self._json = json_data
                    self._body = body
                    self.headers = {}

                def json(self):
                    return self._json

                def iter_content(self, chunk_size=1024):
                    yield self._body

                def close(self):
                    pass

                def __enter__(self):
                    return self

                def __exit__(self, *args):
                    pass

            def fake_request(method, url, **kwargs):
                if method == "POST":
                    return FakeResp(200, json_data={"results": [
                        {"product": {"id": lidar_laz.NLP_PRODUCT}, "year": {"id": "2023"},
                         "resolution": {"id": "1"}, "tile": {"id": "NZ4520", "label": "NZ42se"},
                         "uri": "https://example.invalid/2023/NZ4520"},
                        {"product": {"id": lidar_laz.NLP_PRODUCT}, "year": {"id": "2018"},
                         "resolution": {"id": "1"}, "tile": {"id": "NZ4520", "label": "NZ42se"},
                         "uri": "https://example.invalid/2018/NZ4520"},
                    ]})
                return FakeResp(404) if "/2023/" in url else FakeResp(200, body=zbytes)

            with mock.patch("spotfinder.sources.lidar_laz._make_session") as mk:
                sess = mock.MagicMock()
                sess.request.side_effect = fake_request
                mk.return_value = sess
                res = lidar_laz.fetch_squares([(445000, 520000)], raw_dir=raw_dir, delay_s=0.0)
                self.assertEqual(res[0].status, "ok")
                self.assertEqual(res[0].year, "2018")

            cli.main([
                "laz-derive",
                "--raw-dir", str(raw_dir),
                "--derived-dir", str(der_dir),
                "--tile", "NZ4520",
                "--chunk-size", "100",
            ])
            for name in laz_derive.LAYER_NAMES:
                self.assertTrue((der_dir / "NZ4520" / f"{name}.tif").exists())

    # Fix 12: scripts/compare_wcs.py reuses lidar_wcs, saves WCS rasters, computes exact stats
    def test_fix12_compare_wcs_reproducible_script(self) -> None:
        mod = _load_compare_wcs_module()
        with tempfile.TemporaryDirectory() as tmp:
            tmp_p = Path(tmp)
            raw_dir = tmp_p / "raw"
            der_dir = tmp_p / "derived" / "NZ2560"
            wcs_dir = tmp_p / "wcs"
            raw_dir.mkdir()
            der_dir.mkdir(parents=True)
            lidar_laz.write_tile_metadata(raw_dir, "NZ2560", {"year": "2021"})

            # Write a 1 km canopy_top.tif aligned to [425000..426000) x (563000..564000]
            ctop = np.full((1000, 1000), 10.0, dtype=np.float32)
            laz_derive._write_geotiff(der_dir / "canopy_top.tif", ctop, 425000.0, 564000.0, 1.0, nodata=np.nan)

            first = np.full((1000, 1000), 110.0, dtype=np.float32)
            last = np.full((1000, 1000), 108.0, dtype=np.float32)
            dtm = np.full((1000, 1000), 100.0, dtype=np.float32)

            def fake_get(session, url, **kwargs):
                if "FZ_DSM" in url:
                    return first
                if "LZ_DSM" in url:
                    return last
                return dtm

            with mock.patch.object(mod.lidar_wcs, "_get", side_effect=fake_get):
                out = mod.compare_squares(
                    [("Test Spot", "NZ2560", 425000, 563000)],
                    raw_dir=raw_dir,
                    derived_dir=tmp_p / "derived",
                    wcs_dir=wcs_dir,
                    delay_s=0.0,
                )
            self.assertTrue((wcs_dir / "425000_563000_ndsm.tif").exists())
            self.assertTrue((wcs_dir / "425000_563000_porosity.tif").exists())
            self.assertEqual(len(out["per_square"]), 1)
            self.assertEqual(out["per_square"][0]["mae_m"], 0.0)
            self.assertEqual(out["pooled"]["mae_m"], 0.0)


if __name__ == "__main__":
    unittest.main()
