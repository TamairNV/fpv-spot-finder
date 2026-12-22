import numpy as np
import rasterio
from rasterio.transform import from_origin

from spotfinder import laz_scoring
from spotfinder.config import BNG, Region


def test_aggregate_distinguishes_open_ground_blocked_canopy_and_nodata():
    shape = (50, 100)
    base = np.full(shape, np.nan, dtype=np.float32)
    under = base.copy()
    density = base.copy()
    hard = np.full(shape, 255, dtype=np.uint8)
    mapped_building = np.zeros(shape, dtype=np.uint8)
    mapped_way = np.zeros(shape, dtype=np.uint8)
    hard[:25, :50] = 0
    base[:10, :50] = 7
    under[0, :50] = 2
    under[1, :50] = 8
    under[2, :50] = 8.01
    under[3:10, :50] = 0
    density[:25, :50] = 0
    density[:10, :50] = 0.5
    hard[20:23, :50] = 1
    mapped_building[20, :50] = 1
    mapped_way[21, :50] = 1
    cells = laz_scoring.aggregate(base, under, density, hard, mapped_building, mapped_way)
    for key, expected in {"coverage": 0.5, "canopy": 0.2, "open": 0.2, "density": 0.2,
                          "density_coverage": 0.5, "hard": 0.04}.items():
        np.testing.assert_allclose(cells[key], [[expected, 0]])
    terms = laz_scoring.components(cells, radius=1)
    assert (terms[:, 0, 0] != 0).all()
    assert (terms[:, 0, 1] == 0).all()
    np.testing.assert_array_equal(laz_scoring.adjustment(terms, laz_scoring.ZERO_WEIGHTS), [[0, 0]])
    np.testing.assert_allclose(laz_scoring.adjustment(terms, (0.05, 0, 0)), 0.05 * terms[0])


def test_load_reads_correct_region_slice_and_ignores_incomplete_tile(tmp_path, monkeypatch):
    monkeypatch.setattr("spotfinder.config.DATA_DIR", tmp_path)
    monkeypatch.setattr(laz_scoring, "TILE_M", 100)
    monkeypatch.setattr(laz_scoring, "bng_to_os_tile", lambda x, y: f"{x}-{y}")
    region = Region("sample", "Sample", (50, 0, 150, 100))
    root = tmp_path / "derived"

    def write(path, data, transform, nodata):
        path.parent.mkdir(parents=True, exist_ok=True)
        with rasterio.open(path, "w", driver="GTiff", width=data.shape[1], height=data.shape[0],
                           count=1, dtype=data.dtype, crs=BNG, transform=transform, nodata=nodata) as dst:
            dst.write(data, 1)

    blank = np.zeros((100, 100), dtype=np.uint8)
    for name in ("bld_dm_1m", "ways_1m"):
        write(region.cache_dir / f"{name}.tif", blank, from_origin(50, 100, 1, 1), None)
    tile_transform = from_origin(0, 100, 1, 1)
    hard = blank.copy()
    hard[:, :50] = 255
    hard[50:, 50:] = 255
    write(root / "0-0/hard.tif", hard, tile_transform, 255)
    for name in ("canopy_base", "veg_density", "open_under"):
        value = 4 if name == "open_under" else 1
        data = np.full((100, 100), value, dtype=np.float32)
        write(root / "0-0" / f"{name}.tif", data, tile_transform, np.nan)
    write(root / "100-0/hard.tif", blank, from_origin(100, 100, 1, 1), 255)

    features = laz_scoring.load(region, root)
    np.testing.assert_array_equal(features["coverage"], [[1, 0], [0, 0]])
    np.testing.assert_array_equal(features["open"], [[1, 0], [0, 0]])
