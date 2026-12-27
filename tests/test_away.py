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
    n = np.frombuffer(data[:20], "<u4")
    b = np.frombuffer(data, A.BUILDING, int(n[0]), 20)
    near = np.frombuffer(data, A.CLUMP, int(n[2]), 20 + b.nbytes)
    far = np.frombuffer(data, A.CLUMP, int(n[3]), 20 + b.nbytes + near.nbytes)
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
    assert json.loads((tmp_path / "index.json").read_text())["away"] == 4
    assert (tmp_path / "d1_2.bin").stat().st_size == 20 and not (tmp_path / "d9_9.bin").exists()


def test_water_in_strips_from_the_north_west():
    runs = [v for r in range(10, 20) for v in (r, 0, 30)] + [0, 100, 1]          # 20 m high, 60 m wide, 20 m down; and a dot
    d = A.block([(4, 8, {"water": runs})], 1, 2)          # the south-west square: rows 96.., columns 0..
    n = np.frombuffer(d[:20], "<u4")
    assert np.frombuffer(d, "u1", int(n[4]) * 4, 20).reshape(-1, 4).tolist() == [[98, 0, 4, 0], [98, 4, 2, 0], [99, 0, 4, 0], [99, 4, 2, 0]]
