import numpy as np
import shapely

from spotfinder import wholebridges as W
from spotfinder.bridges import Bridge, Site
from spotfinder.scene_frame import Frame


def frame(cx, cy, size, low=0.0):
    n = int(size / 2)
    z = np.zeros((n, n), "float32")
    return Frame(cx, cy, float(size), 2.0, low, z, z, z.astype("uint8"))


def deck(x0, x1):
    v = [x0, 1000, -300, x1, 1000, -300, x1, 1000, 300, x0, 1000, 300]
    return Bridge(shapely.box(x0 / 100 + 320, 157, x1 / 100 + 320, 163), [{"k": "deck", "v": v, "f": [0, 2, 1, 0, 3, 2]}], top=lambda p: np.full(len(p), 10.0))


def test_a_deck_meets_itself_at_the_border():
    big = frame(320, 160, 640)
    b = [deck(-20000, 20000)]
    left, right = (W.pieces(b, big, frame(cx, 160, 320)) for cx in (160, 480))
    a, c = (np.reshape(p[0]["v"], (-1, 3)) for p in (left, right))
    assert a[:, 0].max() == 16000 and c[:, 0].min() == -16000 and set(a[:, 1]) == set(c[:, 1]) == {1000}
    assert np.reshape(W.pieces(b, big, frame(160, 160, 320, 4.0))[0]["v"], (-1, 3))[0, 1] == 600      # a spot's own zero


def test_what_stood_in_for_the_deck_goes_and_the_kinds_follow_the_trees():
    f = frame(320, 160, 320)
    box = lambda x, top: {"k": "", "v": [x, 0, -200, x + 400, 0, -200, x + 400, top, 200, x, top, 200], "base": 0, "eave": top, "ridge": top}
    s = {"b": [box(0, 1050), box(1000, 400), box(2000, 1050)], "blk": [500, 0, 1000, 500, 0, 300],
         "trees": [0, 0, 1200, 200, 300, 0, 3000, 1200, 200, 300], "tk": [1, 2]}
    known = lambda g: np.array([q.centroid.x > 338 for q in g])
    W.under(s, [deck(-10000, 10000)], f, known)
    assert [b["v"][0] for b in s["b"]] == [1000, 2000] and s["blk"] == [500, 0, 300]
    W.clear(s, [deck(-10000, 10000)], f)
    assert s["tk"] == [2] and len(s["trees"]) == 5


def test_only_the_stretch_round_a_deck_is_looked_at():
    long = Site(shapely.LineString([(0, 0), (5000, 0)]), False, "road", "1", False, None, 2)
    g = W.groups([long], [shapely.box(2000, -5, 2050, 5)])
    assert len(g) == 1 and 600 < g[0][0].geom.length < 800 and (6, 0) in W.touched(g[0]) and (0, 0) not in W.touched(g[0])


def test_a_deck_nobody_could_measure_stays_and_a_refuted_one_goes():
    f, none = frame(320, 160, 320), shapely.STRtree([])
    old = [{**deck(-10000, 10000).parts[0]}, {"k": "side", "v": [], "f": []}]
    line = shapely.STRtree([shapely.box(100, 150, 500, 170)])
    assert W.kept(old, f, none, none, lambda h: 999) == old               # no mapped bridge was fitted there
    assert W.kept(old, f, none, line, lambda h: 3) == old                 # fitted, but no hits to do it with
    assert W.kept(old, f, none, line, lambda h: 999) == []                # looked at whole: not a bridge
    assert W.kept(old, f, line, line, lambda h: 3) == []                  # the new one is there
