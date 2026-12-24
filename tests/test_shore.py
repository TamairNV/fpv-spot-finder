import numpy as np
import shapely

from spotfinder.shore import exposure, sea_map


def test_open_coast_river_and_inland():
    sea = shapely.box(3200, -9e4, 9e4, 9e4)
    e = exposure(sea, 0, 0, 20, 3)
    assert e[1, 0] == 0 and e[1, 19] == 1
    assert 0.2 < e[1, 9] < 0.5 < e[1, 10] < 0.8          # either side of the shore at x = 3200
    assert (np.diff(e[1]) >= 0).all()
    m = sea_map(sea, ["5_5", "14_6"])
    assert (m["x0"], m["y0"], m["w"], m["h"]) == (4, 4, 12, 4) and len(m["v"]) == 48 and m["v"][0] == "0" and m["v"][11] == "9"
    assert sea_map(shapely.box(9e5, 9e5, 9.1e5, 9.1e5), ["5_5"]) is None


def test_an_estuary_is_not_open_sea():
    sea = shapely.union_all([shapely.box(6400, -9e4, 9e4, 9e4), shapely.box(-9e4, 300, 7000, 650)])
    e = exposure(sea, 0, 0, 40, 3)
    assert e[1, 5] == 0 and e[1, 35] == 1
