"""Tall lumps nobody could name"""
import numpy as np

from spotfinder import lumps

from test_nottrees import block, tree


def run(blk, wood=False, around=(), **kw):
    s = {"size": 32000, "b": [], "blk": [round(c * 100) for q in blk for c in q], **kw}
    return s, lumps.clear(s, lambda x, z: 0.8 if wood else 0.0, around)


def test_among_trees_it_is_a_tree_unless_one_stands_there():
    s, got = run([(0, 0, 9), (2, 0, 8), (40, 0, 5), (60, 0, 2)], wood=True, trees=tree(41, 0, 6, 2), tk=[1])
    assert got["wood"] == 3 and got["trees"] == 1 and s["blk"] == [6000, 0, 200]
    assert s["trees"][5:] == [0, 0, 900, 180, 198] and s["tk"] == [1, 0]


def test_its_crown_ends_at_the_wall():
    s, _ = run([(-2, 5, 20)], wood=True, b=[block(0, 0, 10, 10, 7)])
    assert s["trees"][3] == 200


def test_near_a_wall_it_goes_what_is_higher_is_a_post_and_a_heap_stays():
    s, got = run([(-4, 1, 6), (-4, 9, 12), (-4, 11, 6), (14, 1, 4), (14, 3, 4), (16, 3, 4)], b=[block(0, 0, 10, 10, 7)])
    assert got["walls"] == 1 and got["posts"] == 2 and s["poles"][0]["h"] == 1200 and len(s["blk"]) == 9
    assert not any(lumps.clear(s, lambda x, z: 0.0).values())


def test_the_square_next_door_counts():
    near = [(320, 0, lumps.outlines([block(-159, -5, -150, 5, 7)]), np.array([[-159.0, 50, 8]]))]
    s, got = run([(159, 50, 8), (100, 0, 5)], around=near)          # two columns are one post, and only one of the squares has it
    here = [o["x"] for o in s["poles"]]
    west = [(-320, 0, [], np.array([[159.0, 50, 8]]))]
    t, _ = run([(-159, 50, 8)], around=west)
    assert got["posts"] == 2 and s["blk"] == t["blk"] == []
    assert sorted(here + [o["x"] + 32000 for o in t.get("poles", [])]) in ([10000, 15900], [10000, 16100])
    s, got = run([(159, 0, 20)], wood=True, around=near)
    assert s["trees"][3] == 200


def test_alone_in_the_open_its_a_post_and_a_heap_stays():
    s, got = run([(0, 0, 5), (30, 0, 5), (32, 0, 5), (34, 0, 5), (60, 0, 6)], poles=[{"k": "lamp", "x": 6100, "z": 0, "h": 600}])
    assert got["posts"] == 2 and s["poles"][1:] == [{"k": "mast", "x": 0, "z": 0, "h": 500}] and len(s["blk"]) == 9
    assert not any(lumps.clear(s, lambda x, z: 0.0).values())


def test_a_short_lamp_beside_a_tall_post_grows():
    s, got = run([(1, 1, 20)], poles=[{"k": "lamp", "x": 300, "z": 100, "h": 500}])
    assert s["poles"] == [{"k": "lamp", "x": 300, "z": 100, "h": 2000}] and s["blk"] == []


def test_cables_and_the_feet_of_pylons_go():
    s, got = run([(0, 1, 20), (50, 0, 4), (90, 1, 5)], power={"cables": [{"k": "line", "p": [-16000, 9000, 0, 16000, 9000, 0]}], "towers": [{"k": "tower", "x": 5200, "z": 0, "y": 0, "h": 4000, "a": 0}]})
    assert got["wires"] == 2 and got["posts"] == 1 and s["blk"] == []


def test_a_pair_is_one_post_as_high_as_the_higher():
    s, got = run([(0, 0, 5), (2, 0, 6)])
    assert got["posts"] == 2 and s["poles"] == [{"k": "mast", "x": 200, "z": 0, "h": 600}] and s["blk"] == []
