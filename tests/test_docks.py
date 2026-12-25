import numpy as np
import shapely
from rasterio.transform import from_origin

from spotfinder import docks, tide
from spotfinder.rooftops import square_frame


def test_level_water_is_found_and_a_beach_or_a_field_is_not():
    z = np.full((120, 120), 5.0) + np.arange(120) * 0.03
    z[20:50, 20:50] = 2.1                                     # a dock
    z[60:100, 20:60] = 1.0 + np.arange(40) * 0.05            # a beach
    z[20:50, 70:100] = 60.0                                   # a level field, high up
    got = docks.level_patches(z.astype("float32"), np.ones(z.shape, bool), 5.0)
    assert len(got) == 1 and abs(got[0][2] - 2.1) < 1e-6 and 15000 < got[0][1].sum() * 25 <= 22500
    assert not docks.level_patches(z.astype("float32"), np.zeros(z.shape, bool), 5.0)


def test_polygon_takes_uneven_water_and_stops_at_the_quay():
    z = np.full((100, 100), 4.0)
    z[20:80, 20:80] = 1.5 + 0.15 * np.sin(np.arange(60) / 6)
    z[40:43, 40:50] = 3.0                                     # a ship
    seed = np.zeros(z.shape, bool)
    seed[30, 30] = True
    g = docks.polygon(z, seed, 1.5, from_origin(1000, 2000, 2, 2))
    assert abs(g.area - 120 * 120) < 500 and g.geom_type == "Polygon" and not len(g.interiors)


def test_basin_sets_the_bed_of_a_square():
    m = np.zeros((160, 160), bool)
    m[:80, :80] = True
    left, right = square_frame(100, 100), square_frame(101, 100)
    e, n = left.bounds[2], left.bounds[3]
    area = shapely.box(e - 320, n - 160, e, n)          # ends right at the border
    a, b = {"g": [450] * 65 * 65}, {"g": [450] * 65 * 65}
    tide.basin(a, left, m, 2.1, None, area.buffer(3), False)
    tide.basin(b, right, m & False, 2.1, None, area.buffer(3), False)
    assert np.array_equal(np.array(a["g"]).reshape(65, 65)[:, -1], np.array(b["g"]).reshape(65, 65)[:, 0])
    s = {"g": [450] * 65 * 65}
    tide.basin(s, left, m, 2.1, None, shapely.box(e - 320, n - 160, e - 160, n), False)
    g = np.array(s["g"]).reshape(65, 65)
    assert g[10, 10] == 198 and g[50, 50] == 450 and g[10, 50] == 450
