import json

import numpy as np
import pytest
import shapely

from spotfinder import away as A


def part(ring, base=0, eave=600, ridge=900, t="gable", m="brick", k=""):
    w = [c for x, z in ring for c in (x * 100, z * 100, eave)]
    v = [c for x, z in ring for c in (x * 100, eave, z * 100)]
    return {"t": t, "k": k, "m": m, "base": base, "eave": eave, "ridge": ridge, "v": v, "w": [w], "f": []}


def read(data):
    n = np.frombuffer(data[:32], "<u4")
    b = np.frombuffer(data, A.BUILDING, int(n[0]), 32)
    near = np.frombuffer(data, A.CLUMP, int(n[2]), 32 + b.nbytes)
    far = np.frombuffer(data, A.CLUMP, int(n[3]), 32 + b.nbytes + near.nbytes)
    return n, b, near, far


def test_a_house_keeps_its_place_size_and_direction():
    house = part([(10, 20), (22, 20), (22, 27), (10, 27)], base=5000, eave=5500, ridge=5800)
    n, b, *_ = read(A.block([(5, 9, {"b": [house]})], 1, 2))          # block 1, 2: its middle is at square 6, 10
    assert n.tolist()[:2] == [1, 0]          # 84 m2 and 8 m: not seen from afar
    assert b["x"][0] / 10 == pytest.approx(16 - 160) and b["z"][0] / 10 == pytest.approx(23.5 + 160)
    assert (b["l"][0] / 2, b["w"][0] / 2) == (6, 3.5) and b["eave"][0] == 50 and b["rise"][0] == 30
    assert min(b["turn"][0], 255 - b["turn"][0]) <= 1


def test_an_l_is_two_boxes_and_a_shed_none():
    ell = [(0, 0), (40, 0), (40, 10), (10, 10), (10, 40), (0, 40)]
    n, b, *_ = read(A.block([(4, 8, {"b": [part(ell, t="flat", ridge=600), part([(0, 0), (4, 0), (4, 4), (0, 4)]), part(ell, k="pier")]})], 1, 2))
    assert n[0] >= 2 and 0.8 < (b["l"].astype(float) * b["w"]).sum() / shapely.Polygon(ell).area < 1.2


def test_big_ones_come_first():
    small, big = part([(0, 0), (8, 0), (8, 6), (0, 6)]), part([(50, 0), (90, 0), (90, 30), (50, 30)], t="flat", ridge=600)
    n, b, *_ = read(A.block([(4, 8, {"b": [small, big]})], 1, 2))
    assert n.tolist()[:2] == [2, 1] and b["l"][0] == 40


def test_a_wood_becomes_clumps():
    t = [c for x in range(-60, 60, 5) for z in range(-60, 60, 5) for c in (x * 100, z * 100, 1200, 250, 300)]
    n, _, near, far = read(A.block([(4, 8, {"trees": t})], 1, 2))
    assert 130 <= n[2] <= 170 and 25 <= n[3] <= 49
    assert (near["h"] == 48).all() and near["r"].max() <= 72


def test_the_index_says_so_and_nothing_is_written_in_place(tmp_path):
    (tmp_path / "4_8.json").write_text(json.dumps({"b": []}))
    (tmp_path / "index.json").write_text(json.dumps({"tiles": ["4_8"]}))
    (tmp_path / "d9_9.bin").write_bytes(b"old")
    A.main(["x", str(tmp_path)])
    assert json.loads((tmp_path / "index.json").read_text())["away"] == A.VERSION
    assert (tmp_path / "d1_2.bin").stat().st_size == 32 and not (tmp_path / "d9_9.bin").exists()


def test_water_in_strips_from_the_north_west():
    runs = [v for r in range(10, 20) for v in (r, 0, 30)] + [0, 100, 1]          # 20 m high, 60 m wide, 20 m down; and a dot
    d = A.block([(4, 8, {"water": runs})], 1, 2)          # the south-west square: rows 96.., columns 0..
    n = np.frombuffer(d[:32], "<u4")
    assert np.frombuffer(d, "u1", int(n[4]) * 4, 32).reshape(-1, 4).tolist() == [[98, 0, 4, 0], [98, 4, 2, 0], [99, 0, 4, 0], [99, 4, 2, 0]]


def solid(data):
    n = np.frombuffer(data[:32], "<u4")
    o = 32 + int(n[0]) * 12 + int(n[2] + n[3]) * 8 + int(n[4]) * 4
    p = np.frombuffer(data, A.POINT, int(n[5]), o)
    i = np.frombuffer(data, "<u4", int(n[6] + n[7]), o + p.nbytes)
    return p, i[:n[6]].reshape(-1, 3), i[n[6]:].reshape(-1, 2)


def test_a_long_deck_stays_a_footbridge_goes():
    deck = lambda l: {"k": "deck", "v": [0, 2500, 0, l * 100, 2500, 0, l * 100, 2500, 900, 0, 2500, 900], "f": [0, 2, 1, 0, 3, 2]}
    p, t, _ = solid(A.block([(5, 9, {"br": [deck(80), deck(12)]})], 1, 2))
    assert len(t) == 2 and set(p["y"]) == {250} and set(p["square"]) == {5}
    assert p["x"].min() / 10 == -160 and np.ptp(p["x"]) == 800


def test_small_steps_fall_together():
    x = np.arange(0, 60, 0.5)
    v = np.concatenate([np.column_stack([x, np.full(len(x), 9.0), np.full(len(x), z)]) for z in (0.0, 9.0)])
    n = len(x)
    f = np.array([t for i in range(n - 1) for t in ((i, i + 1, n + i), (i + 1, n + i + 1, n + i))])
    w, g = A.coarser(v, f, 3.0)
    assert len(g) < len(f) / 4 and np.ptp(w[:, 0]) > 56 and g.max() == len(w) - 1


def test_a_cooling_tower_and_who_has_it():
    row = [2, 1000, 1000, 3000, 500, 1000, 8000, 50, 0, 3000, 500, 2200, 5000, 2500, 8000]
    p, t, _ = solid(A.block([(4, 8, {"tn": [row, [0, 17000, 0, 900, 0, 900, 1000, 50, 0]]})], 1, 2))          # the second one's middle is next door
    assert set(p["look"]) == {A.LOOKS.index("concrete")} and p["y"].max() == 800 and len(t) >= 60


def test_pylons_and_their_lines():
    cable = [c for x in range(-160, 161, 20) for c in (x * 100, 4000 - int(400 - x * x / 64), 0)]
    s = {"power": {"towers": [{"k": "tower", "x": 0, "z": 0, "y": 1000, "h": 4600, "a": 0.0, "arms": [[2600, 350]]}, {"k": "pole", "x": 0, "z": 0, "y": 0, "h": 900, "a": 0}],
                   "cables": [{"k": "line", "p": cable}, {"k": "minor_line", "p": cable}]}}
    p, t, e = solid(A.block([(4, 8, s)], 1, 2))
    wire = p[p["look"] == A.LOOKS.index("wire")]
    assert not len(t) and 4 <= len(wire) <= 16 and wire["x"].min() / 10 == -640 and p["y"].max() <= 560
    assert len(e) * 2 == len(p)
