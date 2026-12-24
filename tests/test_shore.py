import json

import numpy as np
import shapely

from spotfinder.shore import beyond, borders, exposure, sea_map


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


def test_shore_cells_next_door(tmp_path):
    wet = np.ones((30, 30), bool)
    wet[:, 22:] = False          # land from two cells into the square on the right
    b = np.reshape(beyond(wet, 4, 10), (-1, 2))
    assert set(b[:, 1]) == {12} and b[:, 0].min() == -4 and b[:, 0].max() == 13

    full = [v for r in range(160) for v in (r, 0, 160)]
    half = [v for r in range(160) for v in (r, 0, 3)]
    (tmp_path / "5_5.json").write_text(json.dumps({"water": full}))
    (tmp_path / "6_5.json").write_text(json.dumps({"water": half}))
    sea = {"x0": 5, "y0": 5, "w": 2, "h": 1, "v": "96"}
    assert borders(tmp_path, sea) == 1 and borders(tmp_path, sea) == 0          # run again: nothing left to do
    left = json.loads((tmp_path / "5_5.json").read_text())["sb"]
    assert {c for r, c in zip(left[::2], left[1::2]) if 0 < r < 159} == {163} and "sb" not in json.loads((tmp_path / "6_5.json").read_text())
