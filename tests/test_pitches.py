"""pitches.py: what counts as a pitch, and how a square gets it."""
import geopandas as gpd
import numpy as np
import shapely
from shapely import affinity

from spotfinder import pitches as P


def areas(*rows):
    return gpd.GeoDataFrame({"tags": [t for t, _ in rows]}, geometry=[g for _, g in rows], crs=27700)


FIELD = affinity.rotate(shapely.box(100, 100, 200, 164), 30)
SOCCER = {"leisure": "pitch", "sport": "soccer"}


def test_long_side_first_whichever_way_it_is_drawn():
    for turn in (0, 1, 2, 3):
        c, long, short = P.corners(shapely.Polygon(np.roll(shapely.get_coordinates(FIELD)[:4], turn, axis=0)))
        assert abs(long - 100) < 1e-6 and abs(short - 64) < 1e-6
        assert abs(np.hypot(*(c[1] - c[0])) - 100) < 1e-6


def test_only_real_pitches():
    ell = shapely.union(shapely.box(0, 0, 100, 30), shapely.box(0, 0, 30, 100))
    a = areas((SOCCER, FIELD), (SOCCER, affinity.scale(FIELD, 0.5, 0.5)), ({"leisure": "pitch", "sport": "bowls"}, shapely.box(900, 0, 940, 40)),
              (SOCCER, affinity.translate(ell, 2000)), (SOCCER, shapely.box(3000, 0, 3300, 200)), ({"leisure": "pitch"}, shapely.box(4000, 0, 4100, 60)),
              (SOCCER, shapely.box(5000, 0, 5100, 64)), ({**SOCCER, "building": "yes"}, shapely.box(6000, 0, 6100, 64)))
    got = P.load(a, np.array([shapely.box(5000, 0, 5100, 40)], dtype=object), [shapely.box(90, 90, 210, 180)])
    assert len(got) == 1 and got[0][:2] == (P.SOCCER, 1)


def test_whole_in_both_squares_but_owned_by_one():
    got = P.load(areas((SOCCER, shapely.box(260, 100, 360, 160))), np.array([], dtype=object))
    tree = shapely.STRtree([shapely.Polygon(p[2]) for p in got])
    west, east = (P.square(got, tree, k, 0, 320.0) for k in (0, 1))
    assert len(west) == len(east) == 1 and (west[0][2], east[0][2]) == (1, 0)
    assert sorted(set(west[0][3::2])) == [1000, 2000] and sorted(set(east[0][3::2])) == [-2200, -1200]
    assert P.square(got, tree, 2, 0, 320.0) == []


def test_blocks_on_a_pitch_go():
    c = np.array([[1000, 2000], [1100, 2000], [1100, 2060], [1000, 2060]], float)
    p = [(P.SOCCER, 0, c)]
    tree = shapely.STRtree([shapely.Polygon(c)])
    # middle of the file at 1050, 2030: a block on the spot, one a metre behind the goal line, one well outside
    assert P.swept([0, 0, 250, 5100, 0, 240, 0, 4000, 300], p, tree, 1050, 2030) == [0, 4000, 300]
    assert P.swept([], p, tree, 1050, 2030) == []
