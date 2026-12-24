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
