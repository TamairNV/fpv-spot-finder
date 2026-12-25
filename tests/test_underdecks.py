import numpy as np
import shapely

from spotfinder.underdecks import cut, higher


def at(x, y):
    return (200 - np.asarray(y)) / 2, np.asarray(x) / 2


def land():
    """A valley 8 m deep across the middle, a road on a bank to it from the west, a deck over it, all of it called ground"""
    x, y = np.meshgrid(np.arange(100) * 2 + 1, 199 - np.arange(100) * 2)
    z = np.where(abs(x - 100) < 30, 2.0, 10.0)
    real = z.copy()
    z[abs(y - 100) < 6] = 10.0
    return x, y, z.astype("float32"), real


def test_the_valley_runs_on_under_the_deck():
    x, y, z, real = land()
    new = cut(z, at, [shapely.LineString([(72, 101), (128, 101)])])
    under = (abs(x - 100) < 25) & (abs(y - 100) < 6)
    assert abs(new[under] - 2).max() < 0.3
    assert (new[abs(x - 100) > 34] == z[abs(x - 100) > 34]).all()          # the banks at its ends stay


def test_nothing_to_cut_where_the_ground_is_level_or_drops_on_one_side_only():
    x, y, z, real = land()
    flat = np.full_like(z, 10)
    line = shapely.LineString([(72, 101), (128, 101)])
    assert (cut(flat, at, [line]) == flat).all()
    side = np.where(y > 106, 2.0, 10.0).astype("float32")
    assert (cut(side, at, [line]) == side).all()
    assert (cut(real.astype("float32"), at, [line]) == real).all()          # already right


def test_two_decks_side_by_side_do_not_hide_each_other():
    x, y, z, real = land()
    z[abs(y - 122) < 6] = 10.0
    new = cut(z, at, [shapely.LineString([(72, 101), (128, 101)]), shapely.LineString([(72, 123), (128, 123)])])
    under = (abs(x - 100) < 25) & (abs(y - 111) < 16)
    assert abs(new[under] - 2).max() < 0.3


def test_an_older_survey_is_believed_where_there_is_one():
    x, y, z, real = land()
    line = [shapely.LineString([(72, 101), (128, 101)])]
    older = np.where(x < 100, real + 0.5, np.nan).astype("float32")
    new = cut(z, at, line, older)
    under = (abs(x - 100) < 25) & (abs(y - 100) < 6)
    assert abs(new[under & (x < 100)] - 2.5).max() < 1e-3 and abs(new[under & (x > 100)] - 2).max() < 0.3
    assert (cut(z, at, line, z) == z).all()          # it says that's a bank


def slant(gap=True):
    """A dual carriageway 40 m wide on a level bank, a railway cutting 14 m wide across it at 45 degrees"""
    x, y, _, _ = land()
    real = np.where((abs(x - y) / 2 ** 0.5 < 7) & gap, 4.0, 10.0)
    z = real.copy()
    z[abs(y - 100) < 20] = 10.0
    return x, y, z.astype("float32"), real.astype("float32")


def test_a_wide_road_over_a_railway_at_a_slant_opens_where_the_older_survey_has_the_gap():
    x, y, z, real = slant()
    line = [shapely.LineString([(80, 108), (125, 108)])]          # one carriageway of the two
    new = cut(z, at, line, real)
    assert (new == real).all()
    assert (cut(z, at, line, slant(False)[3]) == z).all()          # it has none


def test_an_older_survey_that_is_wrong_all_round_is_not_believed():
    x, y, z, real = slant()
    line = [shapely.LineString([(80, 108), (125, 108)])]
    coarse = real + np.where(x > 90, 2.5, -2.5).astype("float32")
    assert (cut(z, at, line, coarse) == z).all()
    elsewhere = z.copy()
    elsewhere[(abs(x - 96) < 8) & (abs(y - 128) < 5)] = 3          # a pit beside the road, not under the line
    assert (cut(z, at, line, elsewhere) == z).all()


def test_heights_above_the_ground_are_quarter_metres_in_a_byte():
    h = np.array([[0, 8, 255, 250]], "uint8")
    assert higher(h, np.array([[5.0, 0.1, 5.0, 5.0]])).tolist() == [[20, 8, 255, 254]]
