"""EA Vegetation Object Model: fetch, stitch, and the tree / hard split in heights.py (no network)."""

import io
import json
import zipfile

import numpy as np
import pytest
import rasterio
from rasterio.transform import from_origin

from spotfinder import config, heights
from spotfinder.sources import lidar_laz, lidar_vom

TILE = "NZ2560"  # 425000..430000 E, 560000..565000 N


def _tif_bytes(a, left, top, nodata=-3.4028234663852886e38):
    mem = rasterio.MemoryFile()
    with mem.open(driver="GTiff", width=a.shape[1], height=a.shape[0], count=1, dtype="float32", nodata=nodata,
                  crs=config.BNG, transform=from_origin(left, top, 1, 1)) as dst:
        dst.write(a.astype("float32"), 1)
    return mem.read()


def _zip(tile, a, left=None, top=None, hillshade=True):
    x0, _, _, y1 = lidar_laz.os_tile_bounds(tile)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        if hillshade:  # comes first in the EA zips' listing order sometimes; must be skipped
            z.writestr(f"VOM_HS_{tile}_P_1_2021_2021.tif", _tif_bytes(np.ones((10, 10)), x0, y1))
        z.writestr(f"VOM_{tile}_P_1_2021_2021.tif",
                   _tif_bytes(a, x0 if left is None else left, y1 if top is None else top))
    return buf.getvalue()


def test_encode_decode_round_trip():
    h = np.array([[0.0, 2.5, 17.3], [np.nan, 70.0, 0.1]], "float32")
    e = lidar_vom.encode(h)
    assert e.dtype == np.uint8 and e[1, 0] == lidar_vom.NODATA_U8 and e[1, 1] == 254  # capped, never no-data
    d = lidar_vom.decode(e)
    assert np.isnan(d[1, 0]) and abs(d[0, 2] - 17.25) < 1e-6 and d[0, 0] == 0


def test_read_zip_places_by_origin_and_skips_hillshade():
    a = np.zeros((5000, 5000), "float32")
    a[0, 0] = 12.0
    a[4999, 4999] = 3.0
    a[10, 10] = -3.4028234663852886e38  # the EA's float32-min no-data
    # EA origins carry float noise like 425000.00000000093
    out = lidar_vom.read_zip(_zip(TILE, a, left=425000.00000000093), TILE)
    assert out.shape == (5000, 5000)
    assert out[0, 0] == 12.0 and out[4999, 4999] == 3.0 and np.isnan(out[10, 10])
    # a partial raster (survey block stops part-way) sits in its place, the rest stays empty
    part = np.full((1000, 2000), 5.0, "float32")
    out = lidar_vom.read_zip(_zip(TILE, part, left=426000, top=564000), TILE)
    assert (out[1000:2000, 1000:3000] == 5.0).all() and np.isnan(out[:1000]).all() and np.isnan(out[:, :1000]).all()
    # a zip without this tile's VOM
    assert lidar_vom.read_zip(_zip("NZ2565", a[:10, :10]), TILE) is None


class _Resp:
    def __init__(self, status, content=b""):
        self.status_code, self.content = status, content


def _cands(*years):
    x0, y0, _, _ = lidar_laz.os_tile_bounds(TILE)
    return [lidar_laz.TileRecord(TILE, "NZ26se", y, "1", f"https://x/{y}/{TILE}", x0, y0) for y in years]


def test_fetch_tile_fills_holes_from_older_years(monkeypatch, tmp_path):
    new = np.full((5000, 5000), np.nan, "float32")
    new[:2500] = 8.0
    old = np.full((5000, 5000), 1.0, "float32")
    old[:2500] = 99.0  # must not overwrite the newer survey
    zips = {"2022": _zip(TILE, np.nan_to_num(new, nan=-3.4028234663852886e38)), "2018": _zip(TILE, old)}
    monkeypatch.setattr(lidar_vom, "discover_tile_candidates", lambda s, x, y, product: _cands("2022", "2018"))
    monkeypatch.setattr(lidar_vom, "_request_with_backoff", lambda s, m, url, **k: _resp_for(url, zips))
    assert lidar_vom.fetch_tile(None, TILE, tmp_path) == "ok"
    with rasterio.open(tmp_path / f"{TILE}.tif") as src:
        assert src.bounds.left == 425000 and src.bounds.top == 565000
        d = lidar_vom.decode(src.read(1))
    assert (d[:2500] == 8.0).all() and (d[2500:] == 1.0).all()
    meta = json.loads((tmp_path / f"{TILE}.json").read_text())
    assert meta["status"] == "ok" and meta["years"] == ["2022", "2018"]
    assert lidar_vom.fetch_tile(None, TILE, tmp_path) == "cached"


def _resp_for(url, zips):
    return _Resp(200, zips[url.split("/")[-2]])


def test_fetch_tile_missing_is_cached_but_failures_are_not(monkeypatch, tmp_path):
    # no survey at all (open sea): remembered as missing
    monkeypatch.setattr(lidar_vom, "discover_tile_candidates", lambda s, x, y, product: [])
    assert lidar_vom.fetch_tile(None, TILE, tmp_path) == "missing"
    assert lidar_vom.fetch_tile(None, TILE, tmp_path) == "cached"
    # rate-limited until the retries ran out: an error, tried again next run
    other = tmp_path / "b"
    monkeypatch.setattr(lidar_vom, "discover_tile_candidates", lambda s, x, y, product: _cands("2021"))

    def boom(*a, **k):
        raise RuntimeError("EA request kept returning error status")
    monkeypatch.setattr(lidar_vom, "_request_with_backoff", boom)
    assert lidar_vom.fetch_tile(None, TILE, other) == "error"
    assert not (other / f"{TILE}.json").exists()
    # a 500 that slipped through is a failure too, a 404 isn't
    monkeypatch.setattr(lidar_vom, "_request_with_backoff", lambda *a, **k: _Resp(500))
    assert lidar_vom.fetch_tile(None, TILE, other) == "error"
    monkeypatch.setattr(lidar_vom, "_request_with_backoff", lambda *a, **k: _Resp(404))
    assert lidar_vom.fetch_tile(None, TILE, other) == "missing"


def _write_u8(path, a, left, top, nodata=None):
    with rasterio.open(path, "w", driver="GTiff", width=a.shape[1], height=a.shape[0], count=1, dtype="uint8",
                       nodata=nodata, crs=config.BNG, transform=from_origin(left, top, 1, 1)) as dst:
        dst.write(a.astype("uint8"), 1)


def test_assemble_cuts_tiles_onto_the_region_grid(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    region = config.Region("r", "r", (427000, 562000, 432000, 564000))  # spans NZ2560 and NZ3060
    tiles = tmp_path / "tiles"
    tiles.mkdir()
    a = np.zeros((5000, 5000), "uint8")
    a[1000:3000, 2000:5000] = 40  # 10 m, inside the region's part of NZ2560
    _write_u8(tiles / "NZ2560.tif", a, 425000, 565000, lidar_vom.NODATA_U8)
    out = lidar_vom.assemble(region, tiles)  # NZ3060 isn't cached: stays no-data
    with rasterio.open(out) as src:
        assert src.shape == (2000, 5000) and src.bounds.left == 427000 and src.bounds.top == 564000
        r = src.read(1)
    assert (r[:, :3000] == 40).all()
    assert (r[:, 3000:] == lidar_vom.NODATA_U8).all()


def _region_with(monkeypatch, tmp_path, ndsm, vom, chm, bld=None):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    n = chm.shape[0]
    r = config.Region("h", "h", (0, 0, n, n))
    c = r.cache_dir
    zero = np.zeros((n, n), "uint8")
    _write_u8(c / "chm_1m.tif", chm, 0, n)
    _write_u8(c / "bld_dm_1m.tif", zero if bld is None else bld, 0, n)
    _write_u8(c / "water_1m.tif", zero, 0, n)
    _write_u8(c / "ways_1m.tif", zero, 0, n)
    if ndsm is not None:
        _write_u8(c / "lidar_ndsm_1m.tif", ndsm, 0, n, 255)
    if vom is not None:
        _write_u8(c / heights.VOM_FILE, vom, 0, n, 255)
    return r


def test_heights_split_trees_from_hard_things(monkeypatch, tmp_path):
    n = 40
    ndsm = np.zeros((n, n), "uint8")
    ndsm[5:10, 5:10] = 40     # 10 m crown...
    vom = np.zeros((n, n), "uint8")
    vom[6:9, 6:9] = 36        # ...the VOM sees a little inside it (its fringe stays tree)
    ndsm[20:22, 20:30] = 12   # 3 m wall / van: the VOM says not vegetation
    ndsm[30:32, 30:32] = 8    # 2 m hedge: too low for the VOM to judge -> still tree
    bld = np.zeros((n, n), "uint8")
    bld[2:4, 30:38] = 60      # a building's roof stays a building
    ndsm[2:4, 30:38] = 24
    r = _region_with(monkeypatch, tmp_path, ndsm, vom, np.zeros((n, n), "uint8"), bld)
    t = heights.HeightReader(r).tile(0, 0, n, 0)
    assert (t.trees[5:10, 5:10] == 10).all()            # nDSM heights kept for trees
    assert (t.trees[20:22, 20:30] == 0).all() and (t.other[20:22, 20:30] == 3).all()
    assert (t.ohm[20:22, 20:30] == 3).all()             # still an obstacle
    assert (t.trees[30:32, 30:32] == 2).all() and (t.other[30:32, 30:32] == 0).all()
    assert (t.other[2:4, 30:38] == 0).all() and (t.bldh[2:4, 30:38] == 6).all()
    assert t.vom.all()
    # without the VOM: as before (everything off-footprint is a tree)
    (r.cache_dir / heights.VOM_FILE).unlink()
    t0 = heights.HeightReader(r).tile(0, 0, n, 0)
    assert t0.other is None and (t0.trees[20:22, 20:30] == 3).all()
    # --no-lidar ignores the VOM too
    _write_u8(r.cache_dir / heights.VOM_FILE, vom, 0, n, 255)
    assert heights.HeightReader(r, use_lidar=False).tile(0, 0, n, 0).vom is None


def test_heights_vom_replaces_the_canopy_model_without_ndsm(monkeypatch, tmp_path):
    n = 20
    chm = np.zeros((n, n), "uint8")
    chm[0:10, :] = 9          # the smooth model thinks the whole north half is 9 m wood
    chm[15:17, 15:17] = 2     # and has a low bush
    vom = np.zeros((n, n), "uint8")
    vom[2:5, 2:5] = 56        # LiDAR: one 14 m tree there
    vom[:, 19] = 255          # a strip the VOM doesn't cover keeps the model
    r = _region_with(monkeypatch, tmp_path, None, vom, chm)
    t = heights.HeightReader(r).tile(0, 0, n, 0)
    assert not t.lidar.any() and t.other is None
    assert (t.trees[2:5, 2:5] == 14).all()
    assert t.trees[7, 7] < heights.VOM_MIN               # the model's tall wood is gone, low stuff capped below 2.5
    assert (t.trees[15:17, 15:17] == 2).all()            # low bush kept
    assert (t.trees[0:10, 19] == 9).all()                # outside VOM cover: the model as before


@pytest.mark.parametrize("tile", ["NZ2560", "SU4010", "TQ3080"])
def test_region_tile_ids_round_trip(tile, monkeypatch, tmp_path):
    x0, y0, x1, y1 = lidar_laz.os_tile_bounds(tile)
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    assert lidar_vom.region_tile_ids(config.Region("q", "q", (x0, y0, x1, y1))) == [tile]


def test_preview_marks_hard_things_for_the_3d_view(monkeypatch, tmp_path):
    from PIL import Image

    from spotfinder import export, legal

    n = 40
    ndsm = np.zeros((n, n), "uint8")
    ndsm[4:8, 4:8] = 40       # tree
    ndsm[20:22, 10:30] = 12   # wall
    vom = np.zeros((n, n), "uint8")
    vom[4:8, 4:8] = 40
    r = _region_with(monkeypatch, tmp_path, ndsm, vom, np.zeros((n, n), "uint8"))
    dtm = np.zeros((int(n // legal.RES) + 1, int(n // legal.RES) + 1), "float32")
    out = tmp_path / "p.png"
    export.write_preview(heights.HeightReader(r), dtm, r, n / 2, n / 2, out, size_m=n, res_m=2)
    export._flush_pngs()  # saved on a thread pool
    px = np.asarray(Image.open(out).convert("RGB"))
    red = px[..., 0]
    assert (red[2:4, 2:4] == 4 * 40).all()                     # tree
    assert (red[10, 5:15] == export.HARD_R).all()              # wall: its own code...
    assert round(export.HARD_R / 40) == 0                      # ...that older web code reads as ground clutter
    assert (px[10, 5:15, 1] == 12).all()                       # with its height (3 m in quarter metres)
    assert (red[30:, :] == 0).all()


def test_vom_cover_counts_partly_towards_lidar_confidence():
    from spotfinder import scoring

    p = scoring.PROFILES["freestyle5"]
    H, W = 40, 40
    lid = np.zeros((H, W))
    lid[:, :20] = 1.0
    gaps = np.zeros((H, W))
    gaps[::4, ::4] = 1.0
    c = {"gaps": gaps.copy()}
    east = (slice(None), slice(24, 40))
    spread = lambda out: out["gaps"][east].max() - out["gaps"][east].min()
    no_vom = scoring.lidar_confidence(c, {"lidar_frac": lid}, p)
    vom = scoring.lidar_confidence(c, {"lidar_frac": lid, "vom_frac": 1.0 - lid}, p)
    # the east half has VOM trees but no nDSM: trusted more than the canopy model, less than full LiDAR
    assert spread(no_vom) < spread(vom) < 1.0
    conf = min(scoring.VOM_TRUST / scoring.LIDAR_FULL, 1.0)
    assert np.isclose(spread(vom), scoring.CANOPY_TRUST + (1 - scoring.CANOPY_TRUST) * conf, atol=0.02)
