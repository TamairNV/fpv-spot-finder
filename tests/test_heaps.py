import numpy as np
import shapely

from spotfinder.heaps import Land, find, loose, mark
from spotfinder.rooftops import square_frame

NONE = shapely.STRtree([])
YARD = Land([shapely.box(0, 0, 500, 500)], [False])


def heap(x, y, edge=1.5, top=6.0, n=7, r=8.0):
    """A cone cut like a cake: no two sides the same way."""
    a = np.linspace(0, 2 * np.pi, n + 1) + 0.3
    p = np.column_stack([x + r * np.cos(a), y + r * np.sin(a)])
    return [(shapely.Polygon([(x, y), p[i], p[i + 1]]), np.array([top, edge, edge]), top, True, True) for i in range(n)]


def house(x, y, tall=5.0, top=8.0):
    return [(shapely.box(x + 4 * i, y, x + 4 * i + 4, y + 9), np.full(4, tall), top, True, True) for i in range(3)]


def run(p, known=lambda g: np.zeros(len(g), bool), land=YARD, site=NONE):
    return find(p, known, land, site)


def test_a_heap_on_industrial_ground_is_one_and_a_shed_is_not():
    assert run(heap(100, 100) + house(200, 200)).tolist() == [True] * 7 + [False] * 3
    assert not run(heap(100, 100, edge=5.5)).any(), "a tank: its edge is as high as its top"
    assert run(heap(100, 100, edge=5.5), land=Land([shapely.box(0, 0, 500, 500)], [True])).all(), "in a quarry it is one"


def test_not_elsewhere_not_on_a_building_site_not_beside_a_building():
    p = heap(100, 100)
    assert not run(p, land=Land([shapely.box(900, 900, 950, 950)], [False])).any()
    assert not run(p, site=shapely.STRtree([shapely.box(50, 50, 150, 150)])).any()
    assert not run(p + [(shapely.box(108.5, 90, 120, 110), np.full(4, 5.0), 5.0, False, False)]).any()
    assert not run(p, known=lambda g: np.arange(len(g)) == 0).any(), "one of its pieces is on the map"


def test_marking_keeps_the_shape_and_can_be_done_again():
    f = square_frame(0, 0)
    w = [0, 0, 400, 600, 0, 200, 0, 600, 200]
    s = {"b": [{"w": [w], "base": 0, "eave": 200, "ridge": 400, "t": "complex", "k": "", "m": "brick", "o": [1]}, {"w": [w], "base": 0, "eave": 200, "ridge": 400, "k": "house", "m": "brick"}]}
    area = shapely.STRtree([shapely.box(*f.bounds)])
    assert mark(s, f, area) == 1 and mark(s, f, area) == 0
    assert s["b"][0]["k"] == "rock" and "o" not in s["b"][0] and s["b"][0]["w"] == [w] and loose(s["b"][0])
    assert s["b"][1]["k"] == "house"
