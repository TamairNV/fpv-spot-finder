import laspy
import numpy as np
import pytest
import rasterio
from types import SimpleNamespace

from spotfinder.sources import lidar_points as P
from spotfinder.sources.lidar_laz import os_tile_bounds

T = "SX4555"
X0, Y0, X1, Y1 = os_tile_bounds(T)


def write(path, rows):
    h = laspy.LasHeader(point_format=6, version="1.4")
    h.scales, h.offsets = [0.05] * 3, [X0, Y0, 0]
    las = laspy.LasData(h)
    a = np.array(rows, float)
    las.x, las.y, las.z = a[:, 0], a[:, 1], a[:, 2]
    las.classification, las.return_number, las.number_of_returns = (a[:, i].astype("u1") for i in (3, 4, 5))
    las.write(path)


@pytest.fixture
def small(monkeypatch):
    # a 100 m tile is enough
    monkeypatch.setattr(P, "os_tile_bounds", lambda t, *_: (X0, Y0, X0 + 100, Y0 + 100))


def scene():
    rows = []
    for x in np.arange(0.5, 100):
        for y in np.arange(0.5, 100):
            if 40 <= x < 50 and 40 <= y < 50:          # a roof: no ground under it
                rows.append((X0 + x, Y0 + y, 28, 6, 1, 1))
            elif 70 <= x < 80 and 40 <= y < 50:        # a tree the laser gets through
                rows += [(X0 + x, Y0 + y, 32, 5, 1, 2), (X0 + x, Y0 + y, 20, 2, 2, 2)]
            elif 10 <= x < 20 and 10 <= y < 20:        # a pond: nothing comes back
                continue
            else:
                rows.append((X0 + x, Y0 + y, 20, 2, 1, 1))
    rows += [(X0 + 5.5, Y0 + 95.5, 500, 18, 1, 1)]      # a bird
    return rows


def test_layers(tmp_path, small):
    write(tmp_path / f"{T}.laz", scene())
    assert P.make_tile(T, tmp_path, tmp_path / "o")
    r = {k: rasterio.open(P.tile_file(tmp_path / "o", T, k)).read(1) for k in P.LAYERS}
    at = lambda k, x, y: r[k][(100 - 1 - y) // (2 if k == "dtm2" else 1), x // (2 if k == "dtm2" else 1)]
    assert at("ndsm", 45, 45) == 32 and at("porosity", 45, 45) == 0 and at("dtm2", 45, 45) == pytest.approx(20)
    assert at("ndsm", 75, 45) == 48 and at("porosity", 75, 45) == 48
    assert at("ndsm", 15, 15) == 0 and at("dtm2", 15, 15) == pytest.approx(20)
    assert at("ndsm", 5, 95) == 0
    assert r["ndsm"][0, 0] == 0 and r["ndsm"].shape == (100, 100) and r["dtm2"].shape == (50, 50)


def test_no_tile(tmp_path):
    assert P.make_tile(T, tmp_path, tmp_path / "o") is False


def test_region_keeps_what_it_was_scored_on(tmp_path):
    """Both tiles land in the right place, and an older grid wins where it has values."""
    reg = SimpleNamespace(key="t", bbox=(X0 - 1000, Y0, X0 + 1000, Y0 + 1000))
    tiles, under = tmp_path / "tiles", tmp_path / "under"
    tiles.mkdir(); under.mkdir()
    from rasterio.transform import from_origin

    def put(path, a, x, y, res):
        kw = dict(nodata=float("nan")) if a.dtype == "float32" else dict(nodata=255)
        with rasterio.open(path, "w", driver="GTiff", count=1, dtype=a.dtype, width=a.shape[1], height=a.shape[0],
                           crs=27700, transform=from_origin(x, y, res, res), **kw) as d:
            d.write(a, 1)

    west = P.bng_to_os_tile(X0 - 5000, Y0, 5000)
    for t, v in ((west, 10), (T, 20)):
        b = os_tile_bounds(t)
        for k in P.LAYERS:
            res = 2 if k == "dtm2" else 1
            put(P.tile_file(tiles, t, k), np.full((5000 // res,) * 2, v, "float32" if res == 2 else "uint8"), b[0], b[3], res)
    old = np.full((1000, 2000), 255, "uint8"); old[:500, 1500:] = 77
    put(under / "lidar_ndsm_1m.tif", old, X0 - 1000, Y0 + 1000, 1)
    P.assemble(reg, tiles, tmp_path / "dst", under)
    a = rasterio.open(tmp_path / "dst/lidar_ndsm_1m.tif").read(1)
    assert a.shape == (1000, 2000)
    assert (a[:, :1000] == 10).all() and (a[:, 1000:1500] == 20).all() and (a[:500, 1500:] == 77).all() and (a[500:, 1500:] == 20).all()
    g = rasterio.open(tmp_path / "dst/lidar_dtm_2m.tif").read(1)
    assert g.shape == (500, 1000) and (g[:, :500] == 10).all() and (g[:, 500:] == 20).all()
