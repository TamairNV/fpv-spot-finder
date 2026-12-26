import json
from collections import Counter

import geopandas as gpd
import numpy as np
import shapely

from spotfinder import ramps
from spotfinder.ramps import Ground, Tops


def deck(x0, x1, y0, y1, h):
    a, b, c, d = (x0, y0, h), (x1, y0, h), (x1, y1, h), (x0, y1, h)
    return [[a, b, c], [a, c, d]]


def tops(*decks):
    return Tops(np.array([t for d in decks for t in d], float))


def flat(h=0):
    g = Ground()
    g.add(0, 0, [h] * 65 * 65)
    return g


def net(*lines, width=6.0, kind=1):
    return gpd.GeoDataFrame({"kind": [kind] * len(lines), "width": [width] * len(lines)}, geometry=[shapely.LineString(q) for q in lines])


def heights(meshes, xy):
    return Tops(np.concatenate([v[f] for v, f in meshes])).at(np.array(xy, float))


def test_a_road_goes_down_from_a_deck_without_a_step():
    d, why = tops(deck(100, 150, 96, 104, 1.0)), Counter()
    got = ramps.region_ramps(net([(20, 100), (230, 100)]), d, flat(), why)
    assert len(got) == 2 and why["cracks closed"] == 0
    x = np.arange(150.5, 166, 0.5)
    y = heights(got, [(q, 100) for q in x])
    assert abs(y[0] - 1) < 0.1 and abs(y[-1]) < 0.1 and np.abs(np.diff(y)).max() < 0.08          # 1 m in 16.7
    assert np.isnan(heights(got, [(150 + 20, 100)])[0]) and abs(heights(got, [(155, 103.3)])[0] - y[9]) < 0.05          # as wide as the bridge


def test_a_high_deck_and_a_level_one_get_none():
    for h in (5.0, 0.05):
        assert not ramps.region_ramps(net([(20, 100), (230, 100)]), tops(deck(100, 150, 96, 104, h)), flat(), Counter())


def test_a_ramp_ends_before_the_road_it_meets():
    got = ramps.region_ramps(net([(20, 100), (164, 100)], [(164, 40), (164, 160)]), tops(deck(100, 150, 96, 104, 1.0)), flat(), Counter())
    assert max(v[:, 0].max() for v, _ in got) < 161.5


def test_the_road_goes_on_as_another_one():
    got = ramps.region_ramps(net([(20, 100), (152, 100)], [(152, 100), (230, 100)]), tops(deck(100, 150, 96, 104, 1.0)), flat(), Counter())
    assert len(got) == 2 and max(v[:, 0].max() for v, _ in got) > 164


def test_a_crack_a_road_crosses_is_closed_and_no_other():
    d = tops(deck(100, 120, 96, 104, 3.5), [[(120.4, 96, 3.6), (150, 96, 3.6), (150, 104, 3.6)], [(120.4, 96, 3.6), (150, 104, 3.6), (120.9, 104, 3.6)]], deck(100, 120, 104.5, 112, 3.5))
    got, why = ramps.region_ramps(net([(90, 100), (160, 100)]), d, flat(), why := Counter()), why
    assert why["cracks closed"] == 1
    y = heights(got, [(120.2, 96.5), (120.4, 100), (120.6, 103.5), (110, 104.2), (110, 100)])
    assert (np.abs(y[:3] - 3.55) < 0.1).all() and np.isnan(y[4])


def test_putting_it_in_twice_changes_nothing():
    s = {"size": 32000, "br": [{"k": "deck", "v": [0] * 9, "f": [0, 1, 2]}]}
    got = ramps.region_ramps(net([(20, 100), (230, 100)]), tops(deck(100, 150, 96, 104, 1.0)), flat(), Counter())
    assert ramps.put(s, got, 160, 160, 0) == 2
    was = json.dumps(s)
    assert ramps.put(s, got, 160, 160, 0) == -1 and json.dumps(s) == was
    for b in s["br"][1:]:          # its top faces up, as the page wants it
        assert b["ramp"] == 1 and max(b["v"][1::3]) in range(95, 100)
    assert ramps.put(s, [], 160, 160, 0) == 0 and len(s["br"]) == 1
