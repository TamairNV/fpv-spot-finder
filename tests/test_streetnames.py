import numpy as np
import shapely

from spotfinder.streetnames import district, square


def test_a_square_knows_its_streets_and_those_just_outside():
    lines = np.array([shapely.LineString([(1000, 2100), (1400, 2100)]), shapely.LineString([(1050, 2000), (1050, 2300)]),
                      shapely.LineString([(1340, 2000), (1340, 2320)]), shapely.LineString([(1500, 2000), (1500, 2320)])], dtype=object)
    got = square(["Dean Street", "Side", "Border Road", "Far Lane"], lines, shapely.STRtree(lines), 960, 1920, 320)
    assert [g[0] for g in got] == ["Dean Street", "Side"]
    got = square(["Dean Street", "Side", "Border Road", "Far Lane"], lines, shapely.STRtree(lines), 1000, 1920, 320)
    assert [g[0] for g in got] == ["Border Road", "Dean Street", "Side"]
    assert got[1][1] == [-160, -20, 190, -20]          # z runs south


def test_the_same_street_in_pieces_is_one_street():
    lines = np.array([shapely.LineString([(10, 10), (50, 10)]), shapely.LineString([(50, 10), (90, 40)])], dtype=object)
    got = square(["The Avenue"] * 2, lines, shapely.STRtree(lines), 0, 0, 320)
    assert len(got) == 1 and len(got[0]) == 3


def test_a_suburb_is_nearer_than_its_town():
    at = [("Newcastle", 0, 0, 1), ("Byker", 2000, 0, 2), ("A farm", 2900, 0, 3)]
    assert district(at, 1700, 0) == "Byker" and district(at, 300, 0) == "Newcastle"
    assert district(at, 2850, 0) == "A farm" and district(at, 0, 9000) is None
