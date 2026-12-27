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
    assert abs(y[0] - 1) < 0.1 and abs(y[-1]) < 0.12 and np.abs(np.diff(y)).max() < 0.08          # 1 m in 16.7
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


def bank(x1, x2, h):
    """Flat at 0 up to x1, h from x2 on."""
    g = Ground()
    x = np.clip((np.linspace(0, 320, 65) - x1) / (x2 - x1), 0, 1) * h * 100
    g.add(0, 0, np.tile(x, 65))
    return g


def test_the_bank_behind_a_high_bridge_is_filled_for_roads_and_rails():
    for kind in (1, 5):
        got = ramps.region_ramps(net([(20, 100), (230, 100)], kind=kind), tops(deck(100, 150, 96, 104, 6.0)), bank(150, 165, 6), Counter())
        y = heights(got, [(q, 100) for q in np.arange(150.5, 163, 0.5)])
        assert len(got) == 1 and np.abs(y - 6).max() < (0.45 if kind == 5 else 0.9), kind


def test_rails_dont_go_down_to_the_street():
    why = Counter()
    assert not ramps.region_ramps(net([(20, 100), (230, 100)], kind=5), tops(deck(100, 150, 96, 104, 2.5)), flat(), why)
    assert why["no bank for the rails"]


def test_lines_that_overlap_go_on_as_one():
    got = ramps.region_ramps(net([(20, 100), (158, 100)], [(230, 100.4), (146, 100.4)], kind=5), tops(deck(100, 150, 96, 104, 6.0)), bank(150, 165, 6), Counter())
    assert len(got) == 1


def test_a_mapped_bridge_without_a_deck_gets_one():
    line = [(20, 100), (300, 100)]
    bd = [(160.0, 160.0, [[5, 34, 0, -400, 600, 400, 600]])]          # from 120 to 200
    for d, g in ((tops(deck(100, 150, 96, 104, 6.0)), bank(200, 205, 6)), (tops(deck(100, 150, 96, 104, 6.0), deck(190, 230, 96, 104, 6.4)), flat())):
        got = ramps.region_ramps(net(line, kind=5), d, g, Counter(), ramps.on_the_map(bd))
        y = heights(got, [(q, 100) for q in np.arange(150.5, 189, 0.5)])
        assert np.abs(y - 6).max() < 1.3 and np.abs(np.diff(y)).max() < 0.05
        v, f = max(got, key=lambda m: np.ptp(m[0][:, 0]))
        mid = v[(v[:, 0] > 155) & (v[:, 0] < 185)]
        assert mid[:, 2].min() > 4          # one can fly under it


def test_bits_of_the_bridge_that_became_huts_go():
    hut = lambda x, ridge, k="": {"k": k, "ridge": ridge, "base": 0, "w": [[x, -200, ridge, x + 300, -200, ridge, x + 300, 200, ridge, x, 200, ridge]]}
    s = {"b": [hut(0, 590), hut(0, 300), hut(0, 590, "house"), hut(4000, 590)]}
    d = np.array(deck(90, 120, 95, 105, 6.0), float)
    assert ramps.in_the_way(s, [(d.reshape(-1, 3), np.arange(6).reshape(2, 3))], 100, 100, 0) == 1 and len(s["b"]) == 3


def test_the_underside_of_an_open_deck_faces_down():
    bd = [(160.0, 160.0, [[5, 34, 0, -400, 600, 400, 600]])]
    got = ramps.region_ramps(net([(20, 100), (300, 100)], kind=5), tops(deck(100, 150, 96, 104, 6.0), deck(190, 230, 96, 104, 6.4)), flat(), Counter(), ramps.on_the_map(bd))
    s = {"size": 32000}
    ramps.put(s, got, 160, 160, 0)
    v, f = np.array(s["br"][0]["v"]).reshape(-1, 3), np.array(s["br"][0]["f"]).reshape(-1, 3)
    t = v[f].astype(float)
    n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    flat_ = np.abs(n[:, 1]) > 0.9 * np.linalg.norm(n, axis=1)
    up, y = n[flat_, 1] > 0, t[flat_, :, 1].mean(1)
    assert up.any() and (~up).any() and y[up].min() > 580 and y[~up].max() < 560


def test_no_ramp_runs_off_the_known_ground():
    why = Counter()
    got = ramps.region_ramps(net([(200, 100), (420, 100)]), tops(deck(250, 312, 96, 104, 1.0)), flat(), why)
    assert all(np.isfinite(v).all() for v, _ in got) and why["no room"] >= 1


def test_a_gap_in_a_mapped_bridge_is_closed_however_short():
    d = tops(deck(100, 150, 96, 104, 6.0), deck(160, 220, 96, 104, 6.0))
    got = ramps.region_ramps(net([(20, 100), (300, 100)]), d, flat(), Counter(), ramps.on_the_map([(0, 0, [[1, 60, 0, 1000, -1000, 2200, -1000]])]))
    assert abs(heights(got, [(155, 100)])[0] - 6) < 0.1


def test_the_second_track_of_a_bridge_gets_its_own_part():
    d = tops(deck(100, 150, 94, 106, 5.0), deck(180, 240, 94, 106, 5.0))
    lines = [[(20, y), (300, y)] for y in (98.0, 101.5)]
    bd = ramps.on_the_map([(0, 0, [[5, 34, 0, 1000, -int(y * 10), 2400, -int(y * 10)] for _, y in (q[0] for q in lines)])])
    why = Counter()
    n = net(*lines, width=3.4, kind=5)
    got = ramps.region_ramps(n, d, flat(), why, bd)
    x = np.arange(152, 179, 3.0)
    for y in (98.0, 101.5):
        assert np.nanmax(np.abs(heights(got, [(q, y) for q in x]) - 5)) < 0.1 and not np.isnan(heights(got, [(q, y) for q in x])).any()


def test_a_parapet_across_the_track_comes_down_and_the_ones_beside_it_stay():
    def wall(p, q, thick=0.3):          # a box on the deck, corners in metres (x east, z south)
        p, q = np.array(p, float), np.array(q, float)
        d = (q - p) / np.hypot(*(q - p))
        s = np.array([-d[1], d[0]]) * thick
        c = [p, q, q + s, p + s]
        v = [[x * 100, y, z * 100] for y in (450, 620) for x, z in c]
        f = [f for i in range(4) for f in ([i, (i + 1) % 4, i + 4], [(i + 1) % 4, (i + 1) % 4 + 4, i + 4])] + [[4, 5, 6], [4, 6, 7]]
        return {"k": "side", "v": np.array(v).astype(int).ravel().tolist(), "f": np.ravel(f).tolist()}
    top = {"k": "deck", "v": [-3000, 500, -500, 3000, 500, -500, 3000, 500, 500, -3000, 500, 500], "f": [0, 2, 1, 0, 3, 2]}
    row = lambda *p: [5, 34, 0, *(int(v * 10) for v in p)]
    end, side = wall((29.7, -5), (29.7, 5)), wall((-30, -5), (30, -5))
    s = {"size": 32000, "br": [top, end, side]}
    over = ramps.ways([(160, 160, [row(-60, 1.7, 60, 1.7), row(-60, -1.7, 60, -1.7)], [row(-10, -80, -10, 80)])])          # the last one passes underneath
    was = json.dumps(side)
    assert ramps.open_ends(s, over, flat(), 160, 160, 0.0) > 0
    y = np.reshape(s["br"][1]["v"], (-1, 3))[np.unique(s["br"][1]["f"]), 1]
    assert y.max() <= 500 and json.dumps(s["br"][2]) == was
    assert ramps.open_ends(s, over, flat(), 160, 160, 0.0) == 0, "a second run changes nothing"


def test_a_short_gap_is_closed_once():
    for gap in (3.0, 4.0, 9.0):
        d = tops(deck(100, 150, 94, 106, 6.0), deck(150 + gap, 240, 94, 106, 6.0))
        bd = ramps.on_the_map([(0, 0, [[1, 60, 0, 1000, -1000, 2400, -1000]])])
        got = ramps.region_ramps(net([(20, 100), (300, 100)], width=6.0, kind=1), d, flat(), Counter(), bd)
        over = [v for v, _ in got if v[:, 0].min() < 150 + gap / 2 < v[:, 0].max() and v[:, 2].max() > 5]
        assert len(over) == 1, gap


def test_a_parapet_at_the_very_start_of_a_line_comes_down():
    top = {"k": "deck", "v": [-3000, 500, -500, 50, 500, -500, 50, 500, 500, -3000, 500, 500], "f": [0, 2, 1, 0, 3, 2]}
    wall = {"k": "side", "v": [50, 450, -400, 50, 450, 400, 50, 620, 400, 50, 620, -400], "f": [0, 1, 2, 0, 2, 3]}
    for p in ([0, 0, 30, 0, 30, 200], [30, 200, 30, 0, 0, 0]):
        s = {"size": 32000, "br": [json.loads(json.dumps(b)) for b in (top, wall)]}
        assert ramps.open_ends(s, ramps.ways([(160, 160, [[1, 60, 0, *p]], [])]), flat(), 160, 160, 0.0) > 0
