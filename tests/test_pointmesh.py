import numpy as np
import pytest
import shapely
from shapely.geometry import Polygon, box

from spotfinder import pointmesh as pm
from spotfinder.scene_frame import Frame

CX, CY, GM = 425000.0, 564000.0, 20.0


def frame():
    n = 160
    z = np.zeros((n, n), "float32")
    return Frame(CX, CY, 320, 2, GM, z, z, z.astype("uint8"))


def cloud(roof, fp, density=3.0, noise=0.04, hole=None, shift=(0, 0), seed=1):
    """Laser returns over a building: roof(x, y) metres above ground inside fp (local, y north), ground elsewhere."""
    rng = np.random.default_rng(seed)
    x0, y0, x1, y1 = fp.buffer(5).bounds
    n = int((x1 - x0) * (y1 - y0) * density)
    x, y = rng.uniform(x0, x1, n), rng.uniform(y0, y1, n)
    on = shapely.contains_xy(fp, x, y)
    if hole is not None:
        on &= ~shapely.contains_xy(hole, x, y)
    z = np.where(on, roof(x, y), 0) + rng.normal(0, noise, n) + GM
    return {"x": x + CX - shift[0], "y": y + CY - shift[1], "z": z, "cls": np.where(on, 6, 2)}


def world(fp):
    return shapely.affinity.translate(fp, CX, CY)


def surface(parts, x, y):
    q = np.c_[np.atleast_1d(x), -np.atleast_1d(y)].astype(float)
    z = np.full(len(q), np.nan)
    for b in parts:
        v = np.array(b["v"]).reshape(-1, 3) / 100
        z = np.fmax(z, pm.surface_z(v[:, [0, 2, 1]], np.array(b["f"]).reshape(-1, 3), q))
    return z


def area(parts):
    t = 0
    for b in parts:
        v = np.array(b["v"]).reshape(-1, 3)[:, [0, 2]] / 100
        a, c, d = (v[np.array(b["f"]).reshape(-1, 3)[:, i]] for i in range(3))
        t += np.abs((c[:, 0] - a[:, 0]) * (d[:, 1] - a[:, 1]) - (d[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1])).sum() / 2
    return t


def test_sawtooth_factory_keeps_its_bays():
    fp = box(-20, -15, 20, 15)
    roof = lambda x, y: 6 + ((x + 20) % 10) * 0.35
    parts = pm.mesh_building(cloud(roof, fp), world(fp), frame())
    assert 4 <= len(parts) <= 6
    x, y = np.meshgrid(np.arange(-19, 19.5, 0.7), np.arange(-14, 14, 2.0))
    far = np.abs((x + 20) % 10 - 5) < 4.2   # not on the step itself
    d = surface(parts, x[far], y[far]) - roof(x, y)[far]
    assert np.sqrt(np.nanmean(d ** 2)) < 0.12 and np.isfinite(d).mean() > 0.99


def test_gable_ridge_is_welded_and_straight():
    fp = box(-10, -5, 10, 5)
    parts = pm.mesh_building(cloud(lambda x, y: 8 - np.abs(y) * 0.7, fp), world(fp), frame())
    assert len(parts) == 2
    assert max(b["ridge"] for b in parts) / 100 == pytest.approx(8.0, abs=0.15)
    tops = [{tuple(p) for p in np.array(b["v"]).reshape(-1, 3).tolist()} for b in parts]
    ridge = tops[0] & tops[1]
    assert len(ridge) >= 2 and all(abs(p[2]) < 25 for p in ridge)   # shared corners, on y = 0


def test_a_hole_is_a_hole_but_silence_is_not():
    fp = box(-15, -10, 15, 10)
    hole = box(-5, -4, 3, 4)
    pts = cloud(lambda x, y: 7 + 0 * x, fp, hole=hole)
    parts = pm.mesh_building(pts, world(fp), frame())
    assert np.isnan(surface(parts, -1, 0)).all()
    assert area(parts) == pytest.approx(fp.area - hole.area, rel=0.05)
    dark = shapely.contains_xy(hole, pts["x"] - CX, pts["y"] - CY)    # a wet roof: no returns at all
    parts = pm.mesh_building({k: v[~dark] for k, v in pts.items()}, world(fp), frame())
    assert surface(parts, -1, 0)[0] == pytest.approx(7, abs=0.1)


def test_tower_on_a_podium_and_wall_tops_meet_the_roof():
    fp = box(-15, -15, 15, 15)
    parts = pm.mesh_building(cloud(lambda x, y: np.where((abs(x) < 5) & (abs(y) < 5), 18.0, 6.0), fp), world(fp), frame())
    assert surface(parts, 0, 0)[0] == pytest.approx(18, abs=0.1)
    assert surface(parts, 11, 0)[0] == pytest.approx(6, abs=0.1)
    for b in parts:
        top = {tuple(p) for p in np.array(b["v"]).reshape(-1, 3).tolist()}
        assert all((x, y, z) in top for r in b["w"] for x, z, y in np.array(r).reshape(-1, 3).tolist())


def test_winding():
    fp = Polygon([(-15, -10), (15, -10), (15, 10), (-15, 10)], [[(-5, -4), (5, -4), (5, 4), (-5, 4)]])
    b, = pm.mesh_building(cloud(lambda x, y: 6 + 0 * x, fp), world(fp), frame())
    v, f = np.array(b["v"]).reshape(-1, 3) / 100, np.array(b["f"]).reshape(-1, 3)
    n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    assert (n[:, 1] > 0).all()
    turn = [Polygon(np.c_[np.array(r)[0::3], -np.array(r)[1::3]]).exterior.is_ccw for r in b["w"]]
    assert turn == [True, False]


def test_outline_and_laser_out_of_register():
    fp = box(-12, -8, 12, 8)
    pts = cloud(lambda x, y: 7 + 0 * x, fp, shift=(1.5, -1.0))
    assert pm.register(np.c_[pts["x"] - CX, pts["y"] - CY, pts["z"]][pts["cls"] == 6], fp) == pytest.approx((1.5, -1.0), abs=0.51)
    assert area(pm.mesh_building(pts, world(fp), frame())) == pytest.approx(fp.area, rel=0.03)


def test_cut_at_the_square_and_nothing_seen():
    fp = box(150, -8, 175, 8)
    v = np.concatenate([np.array(b["v"]).reshape(-1, 3) for b in pm.mesh_building(cloud(lambda x, y: 6 + 0 * x, fp), world(fp), frame())])
    assert v[:, 0].max() <= 16000
    pts = cloud(lambda x, y: 0 * x, fp)
    pts["cls"][:] = 2
    assert pm.mesh_building(pts, world(fp), frame()) == []


def test_same_answer_twice():
    fp = box(-20, -15, 20, 15)
    pts = cloud(lambda x, y: 6 + ((x + 20) % 10) * 0.35, fp)
    assert pm.mesh_building(pts, world(fp), frame()) == pm.mesh_building(pts, world(fp), frame())


def test_a_building_over_the_edge_is_lined_up_by_its_whole_outline():
    fp = box(140, -8, 175, 8)
    pts = cloud(lambda x, y: 6 + (x > 158) * 3.0, fp)   # points right where the map says: no shift to find
    parts = pm.mesh_building(pts, world(fp), frame())
    assert surface(parts, 156.5, 0)[0] == pytest.approx(6, abs=0.1)
    assert surface(parts, 159.3, 0)[0] == pytest.approx(9, abs=0.1)


def test_a_standing_roof_is_not_rubble():
    """Noise (chimneys, dormers, aerials) on a roof that still stands goes to its two slopes (rubble=False)."""
    rng = np.random.default_rng(3)
    x, y = rng.uniform(0, 40, 1300), rng.uniform(0, 12, 1300)
    z = 10 - np.abs(y - 6) * 0.8 + rng.normal(0, 0.05, 1300)
    junk = rng.random(1300) < 0.3
    z[junk] += rng.uniform(0.3, 1.6, junk.sum())
    p, low, fp = np.c_[x, y, z], np.zeros((0, 3)), box(0, 0, 40, 12)
    calm = pm.surfaces(p, low, fp, 2.7, rubble=False)
    assert len(calm) < len(pm.surfaces(p, low, fp, 2.7))
    assert abs(sum(g.area for g, _ in calm) - 480) < 5
    best = sorted(calm, key=lambda s: -s[0].area)[:2]
    assert sum(g.area for g, _ in best) > 380
    assert best[0][1][1] * best[1][1][1] < 0   # one slope each way


def test_no_surface_at_all_still_gives_a_roof():
    rng = np.random.default_rng(4)
    p = np.c_[rng.uniform(0, 12, 300), rng.uniform(0, 12, 300), rng.uniform(3, 9, 300)]
    assert sum(g.area for g, _ in pm.surfaces(p, np.zeros((0, 3)), box(0, 0, 12, 12), 2.1, rubble=False)) > 120


def test_a_spire_is_not_part_of_the_nave():
    """What stands well clear of every surface keeps its own height, also with rubble=False."""
    rng = np.random.default_rng(5)
    x, y = rng.uniform(0, 40, 1500), rng.uniform(0, 12, 1500)
    z = 10 - np.abs(y - 6) * 0.8 + rng.normal(0, 0.05, 1500)
    r = np.hypot(x - 5, y - 6)
    z = np.where(r < 3.5, 30 - 4.5 * r, z)
    parts = pm.surfaces(np.c_[x, y, z], np.zeros((0, 3)), box(0, 0, 40, 12), 3.1, rubble=False)
    top = max(float(w[0] * 5 + w[1] * 6 + w[2]) for g, w in parts if g.buffer(0.3).contains(shapely.Point(5, 6)))
    assert top > 16


def outline(b):
    return shapely.Polygon(np.array(b["w"][0]).reshape(-1, 3)[:, :2] / 100, [np.array(r).reshape(-1, 3)[:, :2] / 100 for r in b["w"][1:]])


@pytest.mark.parametrize("turn", [0, 24, 61])
def test_a_step_in_a_roof_runs_along_the_walls_however_the_building_stands(turn):
    a = np.radians(turn)
    fp = shapely.affinity.rotate(box(-20, -6, 20, 6), turn, origin=(0, 0))
    across = lambda x, y: -x * np.sin(a) + y * np.cos(a)
    parts = pm.mesh_building(cloud(lambda x, y: np.where(across(x, y) > 1, 12.0, 8.0), fp), world(fp), frame(), shift=(0, 0), rubble=False)
    assert len(parts) == 2
    for b in parts:
        c = np.array(outline(b).exterior.coords)
        d = np.diff(c, axis=0)
        long = np.hypot(*d.T) > 0.3
        off = (np.degrees(np.arctan2(-d[long, 1], d[long, 0])) - turn + 45) % 90 - 45        # z runs south
        assert np.abs(off).max() < 2
        assert len(shapely.simplify(outline(b), 0.05).exterior.coords) == 5                  # a plain oblong


def test_surfaces_leave_no_gaps_and_no_overlaps():
    fp = shapely.affinity.rotate(box(-20, -10, 20, 10), 33, origin=(0, 0))
    def roof(x, y):                                          # two pitched wings and a tower where they meet
        u, v = x * np.cos(0.576) + y * np.sin(0.576), -x * np.sin(0.576) + y * np.cos(0.576)
        z = np.where(u < 0, 11 - 0.6 * np.abs(v), 9 - 0.5 * np.abs(u - 10))
        return np.where((np.abs(u) < 3) & (v > 3), 16.0, z)
    parts = pm.mesh_building(cloud(roof, fp, density=4), world(fp), frame(), shift=(0, 0), rubble=False)
    g = [outline(b) for b in parts]
    assert all(q.is_valid for q in g)
    whole = shapely.union_all(g)
    assert abs(whole.area - fp.area) < 0.01 * fp.area
    assert sum(q.area for q in g) - whole.area < 0.5
    assert whole.buffer(0.02).geom_type == "Polygon" and not whole.buffer(0.02).interiors


def test_a_corner_on_a_neighbours_edge_becomes_its_corner():
    w = np.zeros(3)
    parts = pm._share([(box(0, 0, 10, 5), w), (box(0, 5, 4, 9), w), (box(4, 5, 10, 9), w)])
    assert (4.0, 5.0) in parts[0][0].exterior.coords
    moved = {pm._key(c): pm._key(c) for g, _ in parts for c in g.exterior.coords} | {(4.0, 5.0): (4.0, 6.0)}
    out = pm._move(parts, moved)
    assert abs(sum(g.area for g, _ in out) - shapely.union_all([g for g, _ in out]).area) < 1e-6
    assert abs(sum(g.area for g, _ in out) - 90) < 1e-6
    # one that would turn a surface inside out goes back for all of them
    moved[(4.0, 5.0)] = (20.0, 30.0)
    assert [g.area for g, _ in pm._move(parts, moved)] == [50, 16, 24] and moved[(4.0, 5.0)] == (4.0, 5.0)


def test_corners_that_end_up_together_have_one_height():
    a, b, c = np.array([0, 0, 10.0]), np.array([0.25, 0, 8.75]), np.array([0, 0, 10.3])
    parts = [(box(0, 0, 5, 5), a), (shapely.Polygon([(5, 0), (10, 0), (10, 5), (6, 5), (5, 5)]), b), (shapely.Polygon([(0, 5), (5, 5), (6, 5), (10, 5), (10, 9), (0, 9)]), c)]
    moved = {pm._key(k): pm._key(k) for g, _ in parts for k in g.exterior.coords} | {(6.0, 5.0): (5.0, 5.0)}
    h = pm._heights(parts, moved)
    assert h[(6.0, 5.0)] == h[(5.0, 5.0)] and len(h[(5.0, 5.0)]) == 1


def test_a_light_well_stays_away_from_the_wall():
    fp, w, v = box(-20, -10, 20, 10), np.array([0, 0, 8.0]), np.array([0, 0, 12.0])
    hole = box(-2, 5, 2, 9)
    parts = pm._share([(box(-20, -10, 0, 10) - hole, w), (box(0, -10, 20, 10) - hole, v)])
    out = pm._square(parts, fp)
    assert abs(shapely.union_all([g for g, _ in out]).area - 784) < 0.5


def test_crumbs_find_their_way_in_any_order():
    w = np.zeros(3)
    near, far = box(5, 0, 5.5, 1), box(5.5, 0, 6, 1)
    for crumbs in ([(near, w), (far, w)], [(far, w), (near, w)]):
        (g, _), = pm._sweep([(box(0, 0, 5, 5), w)], crumbs)
        assert abs(g.area - 26) < 1e-6


def test_a_ring_that_is_turned_still_ends_where_it_began():
    """On Apple's processors a matrix product rounds the last rows its own way: 645 of 2,800 rings came out open there."""
    from spotfinder.pointmesh import _turned

    rng = np.random.default_rng(1)
    for n in range(4, 60):
        p = rng.random((n, 2)) * 100
        p[-1] = p[0]
        a = rng.random() * 3
        m = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
        q = _turned(p, m)
        assert (q[0] == q[-1]).all()
        assert np.allclose(q, p @ m)
