"""Roads for the simulator's ground."""
import geopandas as gpd
import shapely

from spotfinder import roads
from spotfinder.sources import overture


def net(*rows):
    return gpd.GeoDataFrame([{"kind": k, "width": w, "pave": p, "geometry": g} for k, w, p, g in rows], crs="EPSG:27700")


def cut(n, tx=10, ty=20):
    return roads.square(n, shapely.STRtree(n.geometry.values), tx, ty, 320.0)


def test_a_road_is_cut_at_the_square_and_turned_the_right_way_round():
    # middle of square 10_20 is (3360, 6560); this road runs north 10 m east of it, past both edges
    r = cut(net((roads.MAJOR, 7.3, True, shapely.LineString([(3370, 6000), (3370, 7000)]))))
    assert len(r) == 1 and r[0][:3] == [roads.MAJOR, 73, 1]
    p = r[0][3:]
    assert p[0::2] == [100, 100] and sorted(p[1::2]) == [-1605, 1605]
    assert p[1] == 1605                                            # it starts in the south: z is positive there


def test_car_parks_are_outlines_and_nothing_far_off_comes_along():
    r = cut(net((roads.PARK, 0.0, False, shapely.box(3350, 6550, 3370, 6570)), (roads.MINOR, 5.6, False, shapely.LineString([(0, 0), (50, 50)]))))
    assert len(r) == 1 and r[0][0] == roads.PARK and len(r[0]) == 3 + 5 * 2


def test_an_island_in_a_car_park_stays_open():
    g = shapely.Polygon(shapely.box(0, 0, 40, 40).exterior, [shapely.box(10, 10, 20, 20).exterior, shapely.box(25, 25, 30, 30).exterior])
    parts = roads.solid(g)
    assert all(not p.interiors for p in parts)
    assert abs(sum(p.area for p in parts) - g.area) < 1e-6
    assert not shapely.union_all(parts).buffer(-0.01).contains(shapely.Point(15, 15))


def segs(**lines):
    return gpd.GeoDataFrame({"id": list(lines)}, geometry=[shapely.LineString(c) for c in lines.values()], crs="EPSG:27700")


def test_a_line_in_a_tunnel_is_not_painted_on_the_street_above():
    s = segs(metro=[(0, 0), (1000, 0)], beside=[(0, 0.5), (1000, 0.5)], slanting=[(300, -5), (400, 5)], passage=[(0, 9), (100, 9)])
    off = segs(metro=[(300, 0.2), (700, 0.2)], passage=[(20, 9), (24, 9)], gone=[(0, 0), (1000, 0)])
    metro, beside, slanting, passage = roads.on_ground(s, off)
    assert abs(metro.length - 600) < 1 and metro.distance(shapely.Point(500, 0)) > 199
    assert beside.equals(s.geometry[1]) and slanting.equals(s.geometry[2])                  # they only share the place
    assert abs(passage.length - 96) < 0.1
    assert roads.on_ground(s, off.iloc[:0]) == list(s.geometry)


def test_nothing_left_is_nothing():
    a, = roads.on_ground(segs(a=[(0, 0), (50, 0)]), segs(a=[(0, 0), (50, 0)]))
    assert a.is_empty and cut(net((roads.RAIL, 3.4, False, a))) == []


def test_only_the_flagged_part_of_a_line_is_off_the_ground():
    g = shapely.LineString([(0, 0), (100, 0)])
    flags = [{"values": ["is_tunnel"], "between": [0.2, 0.5]}, {"values": ["is_link"], "between": None}]
    cut = overture.off_ground(g, flags, overture.OFF_ROAD)
    assert [c.bounds for c in cut] == [(20, 0, 50, 0)]
    assert overture.off_ground(g, None, overture.OFF_ROAD) == []
    assert overture.off_ground(g, [{"values": ["is_tunnel"], "between": None}], overture.OFF_RAIL)[0].equals(g)
