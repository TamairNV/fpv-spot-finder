import numpy as np
import shapely

from spotfinder import stands as S
from spotfinder.laz_points import PointCloud
from spotfinder.scene_frame import Frame


def ground():
    """A 100 x 64 m pitch with stands 30 m deep: 40 m high in the north with clear bays, 16 m elsewhere."""
    geom = shapely.box(-80, -62, 80, 62).difference(shapely.box(-50, -32, 50, 32))
    rng = np.random.default_rng(3)
    x, y = rng.uniform(-80, 80, 60000), rng.uniform(-62, 62, 60000)
    pitch = (np.abs(x) < 50) & (np.abs(y) < 32)
    z = np.where(y > 32, 40.0, 16.0) + rng.normal(0, 0.1, len(x))
    clear = (y > 32) & (x % 12 < 5)                       # the laser went through: seats
    z[clear] = 1.3 + 0.58 * (y[clear] - 32)
    z[pitch] = 0
    pts = PointCloud(x=x + 1000, y=y + 1000, z=(z + 20).astype("float32"), cls=np.where(pitch, 2, 6).astype("uint8"), src="laz", year=2020)
    z0 = np.zeros((160, 160), "float32")
    return shapely.affinity.translate(geom, 1000, 1000), pts, Frame(1000.0, 1000.0, 320.0, 2.0, 20.0, z0, z0, z0.astype("uint8"))


def tops(part, x, z):
    """Heights (m) of a mesh over a place."""
    t = np.asarray(part["v"], float).reshape(-1, 3)[np.asarray(part["f"]).reshape(-1, 3)] / 100
    return sorted(float(q[:, 1].mean()) for q in t if shapely.Polygon(q[:, [0, 2]]).area > 0.01 and shapely.Polygon(q[:, [0, 2]]).buffer(1e-6).contains(shapely.Point(x, z)))


def test_a_stadium_is_open_to_the_pitch():
    geom, pts, fr = ground()
    assert S.is_stadium(geom, "stadium") and not S.is_stadium(geom, "retail") and not S.is_stadium(shapely.box(0, 0, 90, 90), "stadium")
    b, br = S.build(geom, pts, fr)
    canopy, seats = br
    assert (canopy["k"], seats["k"]) == ("canopy", "seats")
    lo, hi = tops(canopy, 3.1, -45.3)                     # over the north stand (north is -z), clear bay or not
    assert abs(hi - 40) < 0.5 and abs(hi - lo - S.THICK_M) < 0.1
    row = tops(seats, 3.1, -45.3)[0]
    assert 7 < row < 11                                   # 13 m back from the pitch
    lo, hi = tops(canopy, 3.1, 45.3)
    assert abs(hi - 16) < 0.5 and tops(seats, 3.1, 45.3)[0] < lo - 3
    assert not tops(canopy, 0, 0) and not tops(seats, 0, 0)        # nothing over the pitch
    assert max(p["ridge"] for p in b) > 3900 and all(p["base"] == 0 for p in b)
    r = np.reshape(max(b, key=lambda p: len(p["w"]))["w"][0], (-1, 3)) if len(b) == 1 else np.reshape(b[0]["w"][0], (-1, 3))
    assert not shapely.is_ccw(shapely.LinearRing(r[:, :2]))              # the outer wall faces out (x east, z south)
    # tops face up, undersides down (as the page and spans.js read them)
    t = np.asarray(canopy["v"], float).reshape(-1, 3)[np.asarray(canopy["f"]).reshape(-1, 3)]
    n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    flat = np.abs(n[:, 1]) > 0.9 * np.linalg.norm(n, axis=1)
    assert ((n[flat, 1] > 0) == (t[flat, :, 1].mean(1) > np.where(t[flat, :, 2].mean(1) < -3100, 3930, 1530))).mean() > 0.97


def test_a_stand_that_reaches_past_its_outline_is_drawn_whole():
    geom, pts, fr = ground()
    small = geom.intersection(shapely.box(920, 938, 1080, 1053))          # the north stand is 9 m deeper than mapped
    b, (canopy, _) = S.build(small, pts, fr)
    assert -63 < min(np.asarray(p["v"], float).reshape(-1, 3)[:, 2].min() for p in b) / 100 < -60
    piece = {"v": [0, 3900, -5900, 300, 3900, -5900, 300, 3900, -5600], "base": 0}
    low = {"v": [0, 900, -5900, 300, 900, -5900, 300, 900, -5600], "base": 0}
    mid = {**piece, "v": [e if i % 3 != 1 else 1700 for i, e in enumerate(piece["v"])]}
    assert S.within(piece, small, fr, pts) and not S.within(low, small, fr, pts) and not S.within(mid, small, fr, pts)    # sheds behind the stand stay
    whole = shapely.Polygon(geom.exterior)
    assert S.grown(whole, pts, 20.0).area < whole.area * 1.02


def test_what_else_is_in_the_outline_stays_a_building():
    geom, _, _ = ground()
    hut = shapely.box(1200, 1000, 1400, 1100)             # bigger than the stands themselves
    bowl, rest = S.bowls_in(shapely.MultiPolygon([hut, geom]))
    assert len(bowl) == 1 and bowl[0].equals(geom) and rest.equals(hut)
    assert S.bowls_in(geom)[1] is None and S.bowls_in(hut)[0] == []


def test_too_little_laser_and_the_sweep():
    geom, pts, fr = ground()
    few = PointCloud(x=pts.x[::30], y=pts.y[::30], z=pts.z[::30], cls=pts.cls[::30], src="laz", year=2020)
    assert S.build(geom, few, fr) is None
    edge = {"v": [0, 1600, 3000, 900, 1600, 3000, 900, 1600, 3500]}
    assert S.within(edge, geom, fr) and not S.within({"v": [e + 9000 for e in edge["v"]]}, geom, fr)
    scene = {"trees": [0, 0, 900, 200, 100, 12000, 0, 900, 200, 100, 8800, 0, 2600, 200, 900], "tk": [1, 0, 0], "blk": [6000, 0, 200], "bush": [80, 80, 9, 159, 80, 9]}
    S.sweep(scene, geom, fr)
    assert scene == {"trees": [12000, 0, 900, 200, 100], "tk": [0], "blk": [], "bush": [159, 80, 9]}


def test_loose_edges_of_a_stand_get_the_stadiums_walls():
    import shapely

    from spotfinder import stands
    ground = shapely.box(-60, -30, 100, 130).difference(shapely.box(-30, 0, 70, 100))

    def part(x, y, side, top, k=""):
        w = [int(v * 100) for p in ((x, -y), (x + side, -y), (x + side, -y - side), (x, -y - side)) for v in (*p, top)]
        return {"t": "flat", "k": k, "m": "concrete", "base": 0, "eave": top * 100, "ridge": top * 100, "v": [w[0], top * 100, w[1], w[3], top * 100, w[4], w[6], top * 100, w[7]], "f": [0, 1, 2], "w": [w]}
    scene = {"b": [part(104, 50, 5, 25), part(104, 20, 2, 25), part(104, 80, 5, 8), part(150, 50, 5, 25), part(104, 60, 5, 25, "hotel")]}
    assert stands.dress(scene, [ground], lambda x, z: (x, -z)) == 2
    assert [p["k"] for p in scene["b"]] == ["stadium", "", "", "hotel"]          # the sliver is gone; low, far and known ones stay
    assert stands.dress(scene, [ground], lambda x, z: (x, -z)) == 0
    scene, hut = {"b": [part(104, 50, 5, 25), part(215, 50, 5, 25)]}, shapely.box(200, 50, 210, 60)
    assert stands.dress(scene, [shapely.MultiPolygon([ground, hut])], lambda x, z: (x, -z), [shapely.box(103, 49, 110, 56)]) == 0          # mapped; by a hut that belongs to the ground


def test_a_ground_mapped_stand_by_stand_is_one_stadium():
    import geopandas as gpd
    four = [shapely.box(0, 0, 100, 20), shapely.box(0, 100, 100, 120), shapely.box(-32, 10, -12, 110), shapely.box(112, 10, 132, 110)]
    lone, house = shapely.box(500, 0, 580, 15), shapely.box(140, 0, 150, 10)
    b = gpd.GeoDataFrame({"id": list("abcdef"), "class": ["grandstand"] * 5 + ["house"]}, geometry=[*four, lone, house], crs=27700)
    got = S.gather(b)
    assert len(got) == 3 and sorted(got["class"]) == ["grandstand", "house", "stadium"] and got.crs == b.crs
    ground = got.geometry[got["class"] == "stadium"].iloc[0]
    assert S.is_stadium(ground, "stadium") and all(ground.buffer(0.1).covers(s) for s in four)
    assert S.gather(b[b["class"] == "house"]).equals(b[b["class"] == "house"])
    assert S.gather(b.iloc[[0, 1, 5]]) is not None and len(S.gather(b.iloc[[0, 1, 5]])) == 3          # two stands don't close round anything
