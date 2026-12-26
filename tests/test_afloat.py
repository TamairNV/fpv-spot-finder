import numpy as np

from spotfinder import afloat as A


def block(x, z, long, wide, top):
    v = [int(c * 100) for y in (0, top) for a, b in ((0, 0), (long, 0), (long, wide), (0, wide)) for c in (x + a, y, z + b)]
    return {"k": "pier", "m": "stone", "v": v, "base": 0, "eave": int(top * 100), "ridge": int(top * 100)}


def run(*blocks, sea=False):
    s = {"b": list(blocks)}
    got = A.dress(s, list(range(len(blocks))), lambda x, z: np.zeros(np.shape(x)), lambda p: sea, 160.0)
    return s, got


def faces(part):
    v = np.reshape(part["v"], (-1, 3)) / 100
    t = v[np.reshape(part["f"], (-1, 3))]
    return t, np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])


def test_a_jetty_is_open_underneath_with_its_hut_left_on_it():
    s, got = run(block(0, 0, 40, 6, 4), block(10, 1, 3, 3, 7))
    assert got["jetties"] == 1 and len(s["b"]) == 1 and s["b"][0]["ridge"] == 700
    t, n = faces(s["br"][0])
    flat = np.abs(n[:, 1]) > 0.9 * np.linalg.norm(n, axis=1)
    wide = np.linalg.norm(n, axis=1) > 2
    up = flat & wide & (n[:, 1] > 0)
    assert np.allclose(t[up][..., 1], 4.0) and abs(n[up, 1].sum() / 2 - 240) < 1          # the top faces up, all of it
    assert np.allclose(t[flat & wide & (n[:, 1] < 0)][..., 1], 4 - A.SLAB_M)
    assert run(block(0, 0, 40, 6, 4), sea=True)[0]["b"][0]["k"] == "pier"


def test_boats_and_ships():
    s, got = run(block(0, 0, 9, 3, 2.4))
    assert got["boats"] == 1 and not s["b"] and [p["k"] for p in s["br"]] == ["hull", "cabin"]
    v = np.reshape(s["br"][0]["v"], (-1, 3)) / 100
    assert np.ptp(v[:, 0]) <= 9.01 and np.ptp(v[:, 2]) <= 3.01 and v[:, 1].min() < 0
    for p in s["br"]:                                                     # every face looks outwards
        t, n = faces(p)
        assert (((t.mean(1) - np.reshape(p["v"], (-1, 3)).mean(0) / 100) * n).sum(1) > -1e-6).mean() > 0.95
    s, got = run(block(-60, 0, 90, 16, 14))
    assert got["ships"] == 1 and s["b"][0]["k"] == "ship"
    assert run(block(-95, 0, 190, 8.5, 12))[0]["b"][0]["k"] == "pier", "far too slim for a ship"
    assert run(block(0, 0, 3, 3, 2))[1] == {"jetties": 0, "boats": 0, "ships": 0}


def test_a_boat_at_a_quay_lies_on_the_water():
    s = {"b": [block(0, 0, 9, 3, 5)]}                    # the ground model says 3 m here already, the river is at 0
    A.dress(s, [0], lambda x, z: np.where(np.asarray(z) > -8, 3.0, 0.0), lambda p: False, 160.0, lambda x, z: np.asarray(z) < 4)
    hull = np.reshape(s["br"][0]["v"], (-1, 3)) / 100
    assert hull[:12, 1].max() < 0 < hull[12:24, 1].max() < 2


def test_an_l_shaped_jetty_keeps_its_corner_open_and_a_mapped_pier_is_no_boat():
    b = block(0, 0, 40, 40, 4)
    b["v"] = [int(c * 100) for x, z in ((0, 0), (40, 0), (40, 6), (6, 6), (6, 40), (0, 40)) for c in (x, 4, z)]
    b["f"] = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5]
    s, got = run(b)
    t, n = faces(s["br"][0])
    top = (n[:, 1] > 0.9 * np.linalg.norm(n, axis=1)) & np.isclose(t[..., 1], 4).all(1)
    assert got["jetties"] == 1 and abs(n[top, 1].sum() / 2 - 444) < 8
    s = {"b": [block(0, 0, 9, 3, 2.4)]}
    assert A.dress(s, [0], lambda x, z: np.zeros(np.shape(x)), lambda p: False, 160.0, mapped={0})["boats"] == 0
