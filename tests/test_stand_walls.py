"""stands.straight(): the outer wall of a ground without its stair towers and nicks."""
import numpy as np
import shapely

from spotfinder import stands

PITCH = shapely.box(-55, -37, 55, 37)
GROUND = shapely.box(-95, -77, 95, 77)


def test_towers_and_nicks_go_but_a_stand_that_is_further_out_stays():
    bumpy = GROUND
    for x in (-40, -5, 35):
        bumpy = bumpy.union(shapely.Point(x, 77).buffer(6))
    bumpy = bumpy.difference(shapely.box(-97, -10, -91, 4))
    wide = bumpy.union(shapely.box(90, -40, 103, 40))           # 80 m long: a real entrance block
    out = stands.straight(shapely.Polygon(wide.exterior), PITCH)
    want = GROUND.union(shapely.box(90, -40, 103, 40))
    assert out.symmetric_difference(want).area < 0.02 * want.area
    wall = out.intersection(shapely.box(-50, 60, 45, 100))      # away from the corners, where it may still bulge by some 4 m
    assert wall.bounds[3] < 78 and out.bounds[3] < 82 and out.bounds[2] > 102
    assert len(out.exterior.coords) < len(wide.exterior.coords) / 2


def test_a_plain_wall_and_its_curves_stay_where_they_are():
    for shape in (GROUND, PITCH.buffer(40)):
        out = stands.straight(shape, PITCH)
        assert out.symmetric_difference(shape).area < 0.02 * shape.area
        assert np.isclose(out.area, shape.area, rtol=0.02)


def test_a_wall_right_at_the_pitch_is_left_alone():
    near = shapely.box(-58, -40, 95, 77)
    assert stands.straight(near, PITCH).equals(near)


def test_a_spot_takes_the_grounds_the_squares_have():
    """One wall that stands across the spot's southern edge: the spot gets the part inside, at its own heights."""
    from spotfinder.stands import lent
    def box(x0, z0, x1, z1, y0, y1, **k):
        c = [(x0, z0), (x1, z0), (x1, z1), (x0, z1)]
        return {"t": "complex", "k": "stadium", "m": "metal", "base": y0, "eave": y1, "ridge": y1, "err": 0,
                "v": [e for x, z in c for e in (x, y1, z)], "f": [0, 2, 1, 0, 3, 2], "w": [[e for x, z in c for e in (x, z, y1)]], **k}
    roof = {"k": "canopy", "v": [0, 9000, -4000, 2000, 9000, -4000, 0, 9000, 4000], "f": [0, 1, 2]}
    square = {"b": [box(-1000, -4000, 1000, 4000, 6000, 8500), box(0, 0, 500, 500, 6000, 6500, k="house")], "br": [roof]}
    # the square's middle lies 160 m south of the spot's: its z = 0 is the spot's edge
    spot = {"b": [box(-900, 12000, 900, 16000, 300, 2500), box(0, 0, 500, 500, 200, 900, k="house")], "br": []}
    assert lent(spot, 1000.0, 2000.0, 5700, 16000, [(1000.0, 1840.0, square)]) == 2
    b = [p for p in spot["b"] if p["k"] == "stadium"]
    assert len(b) == 1 and [p["k"] for p in spot["b"]].count("house") == 1
    assert (b[0]["base"], b[0]["eave"]) == (300, 2800)
    z = b[0]["v"][2::3]
    assert (min(z), max(z)) == (12000, 16000) and set(b[0]["v"][1::3]) == {2800} and set(b[0]["w"][0][2::3]) == {2800}
    assert set(spot["br"][0]["v"][1::3]) == {3300}
    empty = {"b": [box(-900, 12000, 900, 16000, 300, 2500)], "br": []}
    assert lent(empty, 1000.0, 2000.0, 5700, 16000, [(1000.0, 1840.0, {"b": [], "br": []})]) == 0 and len(empty["b"]) == 1
