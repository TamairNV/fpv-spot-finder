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


def test_a_road_over_a_bridge_is_painted_on_the_deck_and_the_rest_of_it_on_the_ground():
    s = segs(main=[(0, 0), (1000, 0)], under=[(500, -50), (500, 50)], short=[(0, 9), (100, 9)])
    up = segs(main=[(400, 0), (450, 0)], short=[(20, 9), (23, 9)], gone=[(0, 0), (9, 0)])
    (main, under, short), (deck, none, bit) = roads.on_decks(s, up)
    assert abs(main.length - 954) < 0.1 and main.distance(shapely.Point(425, 0)) > 22          # 2 m on under each end
    assert deck.geom_type == "LineString" and deck.bounds[0] < 389 and deck.bounds[2] > 461 and abs(deck.length - 74) < 0.5
    assert under.equals(s.geometry[1]) and none.is_empty
    assert short.equals(s.geometry[2]) and bit.length > 20                                      # too short a bridge to break the road for


def test_ground_and_decks_go_into_a_square_apart():
    n = net((roads.MAJOR, 7.3, True, shapely.LineString([(3370, 6500), (3370, 6600)])), (roads.RAIL, 3.4, False, shapely.LineString([(3300, 6560), (3400, 6560)])))
    n["deck"] = [False, True]
    low, high = (roads.square(n, shapely.STRtree(n.geometry.values), 10, 20, 320.0, d) for d in (False, True))
    assert [r[0] for r in low] == [roads.MAJOR] and [r[0] for r in high] == [roads.RAIL]


def test_a_road_under_its_own_bridge_stays_on_the_ground():
    loop = [(0, 0), (100, 0), (100, 60), (50, 60), (50, -60)]          # it comes round and passes under itself at 50, 0
    s, up = segs(r=loop), segs(r=[(40, 0), (60, 0)])
    (g,), (d,) = roads.on_decks(s, up)
    assert g.distance(shapely.Point(50, 1)) < 1e-6 and g.distance(shapely.Point(47, 0)) > 2.9
    assert abs(d.length - 44) < 0.1 and d.bounds[1] == d.bounds[3] == 0


def test_two_bridges_on_one_line():
    s, up = segs(r=[(0, 0), (200, 0)]), segs(r=[(50, 0), (70, 0)])
    up = gpd.GeoDataFrame({"id": ["r", "r"]}, geometry=[up.geometry[0], shapely.LineString([(120, 0), (150, 0)])], crs=up.crs)
    (g,), (d,) = roads.on_decks(s, up)
    assert [round(p.length) for p in shapely.get_parts(g)] == [52, 54, 52] and len(shapely.get_parts(d)) == 2


def test_a_line_in_pieces_and_an_empty_one():
    s = segs(a=[(0, 0), (100, 0)], b=[(0, 5), (9, 5)])
    s = s.set_geometry([shapely.MultiLineString([[(0, 0), (40, 0)], [(50, 0), (100, 0)]]), shapely.LineString()])
    (g, none), (d, nothing) = roads.on_decks(s, segs(a=[(60, 0), (61, 0)], b=[(2, 5), (4, 5)]))
    assert g.equals(s.geometry[0]) and d.length > 20 and none.is_empty and nothing.is_empty
