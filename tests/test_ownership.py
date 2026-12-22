"""Ownership tests runnable with plain `python3 -m unittest tests/test_ownership.py`.

Uses the real pyproj/geopandas/shapely/PIL when installed, and installs minimal shims only when
running in a bare Python environment (e.g. outside the pipeline container).
"""
from __future__ import annotations

import json
import math
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock


def _helmert_lonlat_to_bng(lon_deg: float, lat_deg: float) -> tuple[float, float]:
    a1, b1 = 6378137.0, 6356752.314245179
    e2_1 = 1.0 - (b1 * b1) / (a1 * a1)
    phi, lam = math.radians(lat_deg), math.radians(lon_deg)
    sphi, cphi = math.sin(phi), math.cos(phi)
    slam, clam = math.sin(lam), math.cos(lam)
    v1 = a1 / math.sqrt(1.0 - e2_1 * sphi * sphi)
    x1, y1, z1 = v1 * cphi * clam, v1 * cphi * slam, (1.0 - e2_1) * v1 * sphi
    sec = math.pi / (180.0 * 3600.0)
    s = 1.0 + 20.4894e-6
    rx, ry, rz = -0.1502 * sec, -0.2470 * sec, -0.8421 * sec
    x2 = -446.448 + s * x1 - rz * y1 + ry * z1
    y2 = 125.157 + rz * x1 + s * y1 - rx * z1
    z2 = -542.060 - ry * x1 + rx * y1 + s * z1
    a, b = 6377563.396, 6356256.909
    e2 = 1.0 - (b * b) / (a * a)
    p = math.hypot(x2, y2)
    phi2 = math.atan2(z2, p * (1.0 - e2))
    for _ in range(10):
        v = a / math.sqrt(1.0 - e2 * math.sin(phi2) ** 2)
        nxt = math.atan2(z2 + e2 * v * math.sin(phi2), p)
        if abs(nxt - phi2) < 1e-12:
            phi2 = nxt
            break
        phi2 = nxt
    lam2 = math.atan2(y2, x2)
    F0, phi0, lam0, N0, E0 = 0.9996012717, math.radians(49.0), math.radians(-2.0), -100000.0, 400000.0
    n = (a - b) / (a + b)
    n2, n3 = n * n, n * n * n
    sp, cp, tp = math.sin(phi2), math.cos(phi2), math.tan(phi2)
    v = a * F0 / math.sqrt(1.0 - e2 * sp * sp)
    rho = a * F0 * (1.0 - e2) / ((1.0 - e2 * sp * sp) ** 1.5)
    eta2 = v / rho - 1.0
    dp, sp_sum = phi2 - phi0, phi2 + phi0
    M = b * F0 * (
        (1.0 + n + 1.25 * n2 + 1.25 * n3) * dp
        - (3.0 * n + 3.0 * n2 + 2.625 * n3) * math.sin(dp) * math.cos(sp_sum)
        + (1.875 * n2 + 1.875 * n3) * math.sin(2.0 * dp) * math.cos(2.0 * sp_sum)
        - (35.0 / 24.0) * n3 * math.sin(3.0 * dp) * math.cos(3.0 * sp_sum)
    )
    I = M + N0
    II = (v / 2.0) * sp * cp
    III = (v / 24.0) * sp * (cp ** 3) * (5.0 - tp * tp + 9.0 * eta2)
    IIIA = (v / 720.0) * sp * (cp ** 5) * (61.0 - 58.0 * tp * tp + tp ** 4)
    IV = v * cp
    V = (v / 6.0) * (cp ** 3) * (v / rho - tp * tp)
    VI = (v / 120.0) * (cp ** 5) * (5.0 - 18.0 * tp * tp + tp ** 4 + 14.0 * eta2 - 58.0 * tp * tp * eta2)
    dl = lam2 - lam0
    return E0 + IV * dl + V * dl**3 + VI * dl**5, I + II * dl**2 + III * dl**4 + IIIA * dl**6


def _helmert_bng_to_lonlat(E: float, N: float) -> tuple[float, float]:
    # Invert _helmert_lonlat_to_bng by 2D Newton iteration (converges to < 1e-9 deg in 4 steps).
    lon, lat = -2.0 + (E - 400000.0) / 65000.0, 49.0 + (N + 100000.0) / 111000.0
    eps = 1e-6
    for _ in range(8):
        x0, y0 = _helmert_lonlat_to_bng(lon, lat)
        dx, dy = E - x0, N - y0
        if math.hypot(dx, dy) < 1e-6:
            break
        x_lon, y_lon = _helmert_lonlat_to_bng(lon + eps, lat)
        x_lat, y_lat = _helmert_lonlat_to_bng(lon, lat + eps)
        a, b = (x_lon - x0) / eps, (x_lat - x0) / eps
        c, d = (y_lon - y0) / eps, (y_lat - y0) / eps
        det = a * d - b * c
        lon += (d * dx - b * dy) / det
        lat += (-c * dx + a * dy) / det
    return lon, lat


def _install_missing_stubs() -> list[str]:
    added = []

    class _StubModule(types.ModuleType):
        def __getattr__(self, name: str):
            if name.startswith("__") and name.endswith("__"):
                raise AttributeError(name)
            return object

    def stub(name: str, attrs: dict | None = None):
        if name in sys.modules:
            return
        try:
            __import__(name)
            return
        except ImportError:
            pass
        m = _StubModule(name)
        m.__path__ = []
        for k, v in (attrs or {}).items():
            setattr(m, k, v)
        sys.modules[name] = m
        if "." in name:
            parent, child = name.rsplit(".", 1)
            if parent in sys.modules:
                setattr(sys.modules[parent], child, m)
        added.append(name)

    class _FakeTransformer:
        def __init__(self, src, dst):
            self._fn = _helmert_bng_to_lonlat if src == "EPSG:27700" else _helmert_lonlat_to_bng

        @classmethod
        def from_crs(cls, src, dst, always_xy=True):
            return cls(src, dst)

        def transform(self, x, y):
            return self._fn(x, y)

    stub("pyproj", {"Transformer": _FakeTransformer})
    for pkg in (
        "geopandas", "pandas", "osmium", "requests", "tqdm", "duckdb",
        "pyarrow", "pyarrow.dataset", "pyarrow.fs", "pyarrow.parquet",
        "scipy", "scipy.ndimage", "scipy.spatial", "scipy.spatial.distance",
        "rasterio", "rasterio.features", "rasterio.transform", "rasterio.warp", "rasterio.windows",
        "shapely", "shapely.geometry", "shapely.ops", "shapely.validation",
        "PIL", "PIL.Image",
    ):
        stub(pkg)
    return added


_STUBS = _install_missing_stubs()
if str(Path(__file__).resolve().parents[1] / "server") not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))

from spotfinder import config, export, seams  # noqa: E402
from spotter_api import builder  # noqa: E402


class OwnershipTests(unittest.TestCase):
    def test_write_regions_index_includes_bbox_bng_and_hand(self):
        hand_r = config.Region("sheffield", "Sheffield", (415000, 370000, 455000, 410000))
        grid_r = config.Region("gse20", "Grid SE20", (405000, 385000, 445000, 425000))
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            for k in ("sheffield", "gse20"):
                (root / "web" / k).mkdir(parents=True)
                (root / "web" / k / "meta.json").write_text('{"profiles":{"freestyle5":{}}}')
            # A spot in the Sheffield/gse20 overlap nearer gse20's centre: must stay in Sheffield's dots/national
            (root / "web" / "sheffield" / "spots_freestyle5.geojson").write_text(json.dumps({
                "type": "FeatureCollection",
                "features": [{
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [-1.7000, 53.5680]},
                    "properties": {"id": "1-1", "rank": 1, "score": 82, "title": "North edge spot"},
                }],
            }))
            (root / "web" / "gse20" / "spots_freestyle5.geojson").write_text(json.dumps({
                "type": "FeatureCollection",
                "features": [{
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [-1.7755, 53.5685]},
                    "properties": {"id": "2-2", "rank": 1, "score": 77, "title": "West of Sheffield BNG"},
                }],
            }))
            with (
                mock.patch.object(config, "CONFIG_DIR", root / "cfg"),
                mock.patch.object(export, "WEB_DATA_DIR", root / "web"),
                mock.patch.object(
                    config,
                    "load_regions",
                    side_effect=lambda grid=True: {"sheffield": hand_r, "gse20": grid_r} if grid else {"sheffield": hand_r},
                ),
            ):
                out = export.write_regions_index()
                saved = json.loads((root / "web" / "regions.json").read_text())
                sh_dots = json.loads((root / "web" / "sheffield" / "dots_freestyle5.json").read_text())
                g_dots = json.loads((root / "web" / "gse20" / "dots_freestyle5.json").read_text())
                nat = json.loads((root / "web" / "national_freestyle5.json").read_text())
        self.assertEqual(saved, out)
        by_key = {r["key"]: r for r in out}
        self.assertEqual(by_key["sheffield"]["bbox_bng"], [415000, 370000, 455000, 410000])
        self.assertTrue(by_key["sheffield"]["hand"])
        self.assertEqual(by_key["gse20"]["bbox_bng"], [405000, 385000, 445000, 425000])
        self.assertFalse(by_key["gse20"]["hand"])
        self.assertEqual([d[3] for d in sh_dots], ["1-1"])
        self.assertEqual([d[3] for d in g_dots], ["2-2"])
        self.assertEqual(len(nat["spots"]), 2)

    def test_export_owner_of_matches_seams_and_fallback(self):
        shef = {"key": "sheffield", "bbox": [-1.77677, 53.22421, -1.1707, 53.58637], "center": [-1.475, 53.40566],
                "bbox_bng": [415000, 370000, 455000, 410000], "hand": True}
        gse20 = {"key": "gse20", "bbox": [-1.92633, 53.35997, -1.31957, 53.72138], "center": [-1.62423, 53.54105],
                 "bbox_bng": [405000, 385000, 445000, 425000], "hand": False}
        # Hand-made beats grid in overlap even when much closer to grid's centre
        self.assertEqual(export.owner_of([gse20, shef], -1.7000, 53.5680), 1)
        # Tilted edge: inside gse20's BNG box, outside Sheffield's BNG box (though inside Sheffield's lon/lat bbox)
        self.assertEqual(export.owner_of([shef, gse20], -1.7755, 53.5685), 1)
        self.assertIsNone(export.owner_of([shef], -1.7755, 53.5685))
        # Lon/lat fallback for synthetic regions without bbox_bng
        generic = [
            {"key": "a", "bbox": [0, 0, 2, 2], "center": [1, 1]},
            {"key": "b", "bbox": [1.5, 0, 3.5, 2], "center": [2.5, 1]},
        ]
        self.assertEqual(export.owner_of(generic, 0.5, 1), 0)
        self.assertEqual(export.owner_of(generic, 1.9, 1), 1)
        self.assertIsNone(export.owner_of(generic, 5, 1))

    def test_builder_region_for_uses_seams_owner(self):
        # Newcastle and Durham overlap; a point on Durham's side of the midline must pick durham, not newcastle
        ready = [
            {"key": "newcastle", "name": "Newcastle upon Tyne", "bbox_lonlat": [-1.92375, 54.79787, -1.29532, 55.1593]},
            {"key": "durham", "name": "Durham and Sunderland", "bbox_lonlat": [-1.84699, 54.52782, -1.22209, 54.88965]},
            {"key": "gse20", "name": "Penistone", "bbox_lonlat": [-1.92633, 53.35997, -1.31957, 53.72138]},
            {"key": "sheffield", "name": "Sheffield", "bbox_lonlat": [-1.77677, 53.22421, -1.1707, 53.58637]},
        ]
        with mock.patch.object(builder, "ready_regions", return_value=ready):
            self.assertEqual(builder.region_for(54.8620, -1.5730), "newcastle")
            self.assertEqual(builder.region_for(54.8260, -1.5730), "durham")
            self.assertEqual(builder.region_for(53.5680, -1.7000), "sheffield")
            self.assertEqual(builder.region_for(53.5685, -1.7755), "gse20")
            self.assertIsNone(builder.region_for(51.5074, -0.1278))
            self.assertIsNone(builder.region_for(91, 0))


if __name__ == "__main__":
    unittest.main()
