"""One-way roads, and crash barriers between the two halves of a fast road."""
import geopandas as gpd
import numpy as np
import shapely

from spotfinder import crashbars, roads
from spotfinder.sources.overture import one_way, speed

L = shapely.LineString
BOTH = roads.ONE_WAY | roads.FAST


def net(*rows):
    return gpd.GeoDataFrame([{"kind": k, "width": w, "pave": False, "flags": f, "along": g, "deck": d, "geometry": g} for k, w, f, d, g in rows], crs="EPSG:27700")


NORTH, SOUTH = (roads.MAJOR, 7.3, BOTH, False, L([(0, 0), (0, 400)])), (roads.MAJOR, 7.3, BOTH, False, L([(12, 400), (12, 0)]))


def test_what_the_map_says_about_a_road():
    deny = {"access_type": "denied", "when": {"heading": "backward", "mode": None, "during": None, "vehicle": None}, "between": None}
    assert one_way(None) == 0 and one_way([deny]) == 1 and one_way([{**deny, "when": {**deny["when"], "heading": "forward"}}]) == -1
    assert one_way([{**deny, "when": {**deny["when"], "mode": ["bicycle"]}}]) == 0 and one_way([{**deny, "between": [0, 0.2]}]) == 0
    assert speed(None) == 0 and speed([{"max_speed": {"value": 30, "unit": "mph"}, "between": [0, 0.1]}, {"max_speed": {"value": 60, "unit": "mph"}, "between": [0.1, 1]}]) == 60


def test_a_one_way_road_stays_drawn_the_way_it_runs():
    g = L([(3370, 7000), (3370, 6000)])
    n = net((roads.MAJOR, 7.3, BOTH, False, g))
    n["geometry"] = [shapely.reverse(g)]          # as cutting may leave it
    r = roads.square(n, shapely.STRtree(n.geometry.values), 10, 20, 320.0)
    assert r[0][2] == BOTH and r[0][4] == -1605 and r[0][-1] == 1605          # from north to south


def test_one_barrier_in_the_middle():
    got = crashbars.barriers(net(NORTH, SOUTH))
    assert len(got) == 1 and got[0].length > 390 and np.allclose(shapely.get_coordinates(got[0])[:, 0], 6)


def test_none_where_both_run_the_same_way_or_are_slow_or_on_a_bridge_or_too_far_apart():
    same = (*SOUTH[:4], shapely.reverse(SOUTH[4]))
    for other in (same, (*SOUTH[:2], roads.ONE_WAY, False, SOUTH[4]), (*SOUTH[:3], True, SOUTH[4]), (*SOUTH[:4], L([(30, 400), (30, 0)]))):
        assert crashbars.barriers(net(NORTH, other)) == []


def test_it_opens_for_a_road_that_comes_through():
    got = crashbars.barriers(net(NORTH, SOUTH, (roads.MINOR, 5.6, 0, False, L([(-50, 200), (60, 200)]))))
    assert len(got) == 2 and all(q.distance(shapely.Point(6, 200)) > 2.8 + crashbars.CLEAR - 0.1 for q in got)


def test_put_can_run_again():
    lines = crashbars.barriers(net(NORTH, SOUTH))
    s, tree = {"bar": [{"k": "hedge", "h": 160, "p": [0, 0, 100, 0]}]}, shapely.STRtree(lines)
    assert crashbars.put(s, lines, tree, 0, 160, 320) and [b["k"] for b in s["bar"]] == ["hedge", "crash"] and s["bar"][1]["p"][0] == 600
    assert not crashbars.put(s, lines, tree, 0, 160, 320)
    assert crashbars.put(s, [], shapely.STRtree([]), 0, 160, 320) and len(s["bar"]) == 1
