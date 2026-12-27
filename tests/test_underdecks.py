import numpy as np
import shapely

from spotfinder.underdecks import PIECE_M, SPAN_M, cut, floors, higher, holes, lifted, pieces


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


def test_a_bridge_the_map_only_hints_at_opens_when_the_gap_leads_through():
    x, y, z, real = slant()
    road = [shapely.LineString([(10, 108), (190, 108)])]
    assert (cut(z, at, [], real, road) == real).all()
    assert (cut(z, at, [], None, road) == z).all()          # nothing older to go by


def test_a_road_built_up_since_the_older_survey_is_no_bridge():
    x, y, z, real = slant()
    road = [shapely.LineString([(10, 108), (190, 108)])]
    bank = np.full(z.shape, 10, "float32")
    long = np.where((abs(y - 108) < 8) & (x > 50) & (x < 150), 14, bank).astype("float32")          # raised along 100 m
    assert (cut(long, at, [], bank, road) == long).all()
    shut = np.where((abs(y - 108) < 8) & (abs(x - 100) < 10), 6, bank).astype("float32")          # a pit filled in: no way out either side
    assert (cut(bank, at, [], shut, road) == bank).all()


def test_long_roads_are_looked_at_in_pieces_that_overlap():
    line = shapely.LineString([(0, 0), (1000, 0)])
    got = pieces(line)
    assert max(p.length for p in got) <= PIECE_M
    for s in np.arange(1, 1000 - SPAN_M, 7):          # any gap lies whole in one of them
        assert any(p.bounds[0] < s and p.bounds[2] > s + SPAN_M for p in got)
    assert [p.length for p in pieces(shapely.LineString([(0, 0), (40, 0)]))] == [40]


def test_heights_above_the_ground_are_quarter_metres_in_a_byte():
    h = np.array([[0, 8, 255, 250]], "uint8")
    assert higher(h, np.array([[5.0, 0.1, 5.0, 5.0]])).tolist() == [[20, 8, 255, 254]]


def river(hill=0.0, tide=5.0, bank=6.0):
    """A river 60 cells wide between banks: the older survey, the newer one at another tide with a hill of water in it, the map's water"""
    y, x = np.mgrid[:200, :200]
    water = abs(x - 100) < 30
    older = np.where(water, -3.9, bank).astype("float32")
    new = older + np.where(water, tide, 0) + hill * np.exp(-((x - 100) ** 2 + (y - 100) ** 2) / 300)
    return new.astype("float32"), older, water


def test_a_hill_of_water_goes_and_the_tide_stays():
    new, older, water = river(hill=50.0)
    out = lifted(new, older, water)
    assert new[100, 100] > 50 and abs(out[100, 100] - 1.1) < 0.1          # level with the river as the newer survey has it
    assert np.abs(out[water] - 1.1).max() < 1.7 and np.array_equal(out[:30], new[:30])
    assert np.abs(out[~water] - 6.0).max() < 0.6          # and its foot on the bank


def test_a_higher_tide_alone_is_left_as_it_is():
    new, older, water = river(tide=8.0)
    assert np.array_equal(lifted(new, older, water), new)


def test_a_filled_quarry_with_a_pond_in_it_is_no_hill_of_water():
    new, older, water = river()
    pond = np.zeros_like(water)
    pond[90:100, 60:70] = True
    new[50:150, 20:120] = older[50:150, 20:120] + 15
    assert np.array_equal(lifted(new, older, pond), new)


def test_nothing_measured_is_not_sea_level():
    z = np.full((60, 60), 150.0, "float32")
    older = z - 0.2
    older[20:24, 30:36] = 0
    older[19, 30:36] = 70          # the rim
    bad = holes(older, z)
    assert bad[19:24, 30:36].all() and bad.sum() < 100


def test_a_river_at_sea_level_stays_with_its_bridge_and_quays():
    z = np.full((60, 60), 5.0, "float32")
    z[:, 20:40] = 0.4
    z[28:32, 20:40] = 9          # the deck, taken for ground
    older = np.full((60, 60), 5.0, "float32")
    older[:, 20:40] = 0
    assert not holes(older, z).any()


def test_no_file_that_is_read_is_written_over(tmp_path):
    from spotfinder.underdecks import clash
    a, b, old = (tmp_path / n for n in ("a.tif", "b.tif", "old.tif"))
    for f in (a, b, old):
        f.write_text("x")
    assert clash([a, b, old], [tmp_path / "new.tif", old]) and clash([a, b], [b, tmp_path / "new.tif"]) and clash([a], [tmp_path / "n.tif", tmp_path / "n.tif"])
    assert not clash([a, b, old], [tmp_path / "n1.tif", tmp_path / "n2.tif"])


def hall(up=8.0, slope=0.02):
    """Sloping ground with a hall of 80 x 60 m on it, whose roof the newer survey takes for ground"""
    r, c = np.indices((120, 120))
    real = (20 + slope * 2 * c).astype("float32")
    houses = np.zeros((120, 120), "int32")
    houses[45:75, 40:80] = 1
    return np.where(houses == 1, real + up, real).astype("float32"), real, houses


def test_a_roof_is_no_hill():
    z, real, houses = hall()
    z[44, 40:80] += 3          # spilt over the edge
    new = floors(z, real + 0.2, houses)
    assert abs(new - real).max() < 0.3


def test_a_castle_stays_on_its_mound():
    z, real, houses = hall()
    assert (floors(z, z - 0.1, houses) == z).all()


def test_a_raised_floor_and_a_site_filled_up_since_stay():
    z, real, houses = hall(up=1.0)
    assert (floors(z, real, houses) == z).all()          # a loading bay's height
    r, c = np.indices(z.shape)
    raised = np.where((abs(r - 60) < 45) & (abs(c - 60) < 45), real + 3, real).astype("float32")          # all of the ground, not just the building
    assert (floors(raised, real, houses) == raised).all()


def test_nothing_to_compare_with():
    z, real, houses = hall()
    nothing = np.full(z.shape, np.nan, "float32")
    assert abs(floors(z, nothing, houses) - real).max() < 0.2
    small = np.where((np.indices(z.shape)[1] < 50), houses, 0)          # 1,200 m2: left as it is
    assert (floors(z, nothing, small) == z).all()
