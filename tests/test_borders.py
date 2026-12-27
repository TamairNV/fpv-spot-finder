import json

import numpy as np
import shapely

from spotfinder import borders as B


def part(x0, z0, x1, z1, y0=1000, y1=1000, **k):
    """A shed whose roof rises from y0 (west) to y1 (east), centimetres."""
    v = [x0, y0, z0, x1, y1, z0, x1, y1, z1, x0, y0, z1]
    w = [[x0, z1, y0, x1, z1, y1, x1, z0, y1, x0, z0, y0]]
    return {"t": "flat", "k": "shed", "m": "metal", "base": 0, "eave": min(y0, y1), "ridge": max(y0, y1), "v": v, "f": [0, 2, 1, 0, 3, 2], "w": w, **k}


def area(p):
    t = np.asarray(p["v"], float).reshape(-1, 3)[np.asarray(p["f"]).reshape(-1, 3)][:, :, [0, 2]]
    a, c = t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]
    return float(np.abs(a[:, 0] * c[:, 1] - a[:, 1] * c[:, 0]).sum() / 2)


def test_a_building_over_the_border_comes_out_in_matching_pieces():
    p = part(15000, 0, 19000, 2000, 1000, 1400, o=[[1, 18000, 500, 0, 200, 200, 1300, 1500]])
    stay, go = B.share([part(0, 0, 500, 500), p])
    assert stay[0] == part(0, 0, 500, 500) and len(stay) == 2 and list(go) == [(1, 0)]
    here, there = stay[1], go[1, 0][0]
    assert area(here) == 1000 * 2000 and area(there) == 3000 * 2000
    v, u = np.reshape(here["v"], (-1, 3)), np.reshape(there["v"], (-1, 3))
    assert v[:, 0].max() == 16000 and u[:, 0].min() == -16000
    assert set(v[v[:, 0] == 16000][:, 1]) == set(u[u[:, 0] == -16000][:, 1]) == {1100}        # the same height on both sides
    assert here["s"] == there["s"] and here["x"] == there["x"] == 1 and "o" not in here and there["o"] == [[1, -14000, 500, 0, 200, 200, 1300, 1500]]
    for q in (here, there):                                                                   # walls still face out
        r = np.reshape(q["w"][0], (-1, 3))
        assert shapely.is_ccw(shapely.LinearRing(r[:, :2])) == shapely.is_ccw(shapely.LinearRing(np.reshape(p["w"][0], (-1, 3))[:, :2]))
        assert set(r[np.abs(r[:, 0]) == 16000][:, 2]) == {1100}


def test_a_u_shape_cut_across_its_legs_and_a_corner():
    ring = [(15000, 0), (18000, 0), (18000, 500), (15500, 500), (15500, 1500), (18000, 1500), (18000, 2000), (15000, 2000)]
    poly = shapely.Polygon(ring)
    tri = [t for t in shapely.get_parts(shapely.delaunay_triangles(poly)) if poly.contains(t.centroid)]
    v = [int(e) for t in tri for x, z in list(t.exterior.coords)[:3] for e in (x, 800, z)]
    p = {"t": "complex", "k": "", "m": "brick", "base": 0, "eave": 800, "ridge": 800, "v": v, "f": list(range(len(v) // 3)), "w": [[e for x, z in ring for e in (x, z, 800)]]}
    stay, go = B.share([p])
    assert len(stay) == 1 and len(go[1, 0]) == 2                                              # two legs, nothing across the gap
    assert abs(area(stay[0]) + sum(map(area, go[1, 0])) - poly.area) < 1
    stay, go = B.share([part(15000, 15000, 17000, 18000)])                                    # south-east corner: north is up
    assert set(go) == {(1, 0), (0, -1), (1, -1)}


def test_files(tmp_path):
    a, out = tmp_path / "a", tmp_path / "out"
    a.mkdir()
    for k, b in (("5_5", [part(-17000, 0, -15000, 900)]), ("4_5", []), ("9_9", [part(0, 0, 400, 400)])):
        (a / f"{k}.json").write_text(json.dumps({"v": 1, "b": b, "g": [1]}))
    (a / "index.json").write_text("{}")
    before = (a / "5_5.json").read_text()
    for _ in range(2):                                                                        # again from the same start: the same
        B.main([str(a), str(out)])
        west = json.loads((out / "4_5.json").read_text())
        assert len(west["b"]) == 1 and west["g"] == [1] and max(west["b"][0]["v"][::3]) == 16000
        assert len(json.loads((out / "5_5.json").read_text())["b"]) == 1
    assert (a / "5_5.json").read_text() == before
    assert (out / "9_9.json").stat().st_ino == (a / "9_9.json").stat().st_ino


def test_a_stadium_roof_is_shared_too(tmp_path):
    a, out = tmp_path / "a", tmp_path / "out"
    a.mkdir()
    roof = {"k": "canopy", "v": [15000, 900, 0, 17000, 900, 0, 17000, 900, 1000, 15000, 900, 1000], "f": [0, 2, 1, 0, 3, 2]}
    deck = {"k": "deck", "v": [0, 5, 0, 9, 5, 0, 9, 5, 9], "f": [0, 1, 2]}
    (a / "5_5.json").write_text(json.dumps({"v": 1, "b": [], "br": [deck, roof]}))
    (a / "6_5.json").write_text(json.dumps({"v": 1, "b": []}))
    B.main([str(a), str(out)])
    here, there = (json.loads((out / f"{k}.json").read_text())["br"] for k in ("5_5", "6_5"))
    assert here[0] == deck and area(here[1]) == area(there[0]) == 1000 * 1000 and min(there[0]["v"][::3]) == -16000


def test_a_hair_over_the_border_is_left_alone():
    p = part(15000, 0, 16004, 1000)
    stay, go = B.share([p])
    assert stay == [p] and not go
