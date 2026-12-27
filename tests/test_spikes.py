from spotfinder.hazards3d import _spikes_to_masts as f

OAK = [0, 0, 2500, 600, 300]


def test_thin_giants_become_one_mast():
    trees, poles = f(OAK + [5000, 5000, 6350, 80, 2222] + [5700, 5800, 6250, 90, 2188], None, [])
    assert trees == OAK
    assert poles == [{"k": "mast", "x": 5000, "z": 5000, "h": 6350}]


def test_tall_but_wide_is_a_tree():
    t = [0, 0, 4675, 458, 268]
    assert f(t, None, []) == (t, [])


def test_mapped_things_are_not_doubled():
    spike = [5000, 5000, 6350, 80, 2222]
    assert f(spike, [{"k": "mast", "x": 5300, "z": 5000, "h": 2000}], []) == ([], [{"k": "mast", "x": 5300, "z": 5000, "h": 6350}])
    assert f(spike, None, [{"k": "tower", "x": 5000, "z": 5400}]) == ([], [])
    lamp = {"k": "lamp", "x": 5100, "z": 5000, "h": 800}
    assert f(spike, [lamp], []) == ([], [lamp, {"k": "mast", "x": 5000, "z": 5000, "h": 6350}])


def test_no_building_where_the_laser_saw_bare_ground():
    import numpy as np
    from shapely.geometry import box
    from spotfinder.laz_points import PointCloud
    from spotfinder.roofs import fit_building
    from spotfinder.scene_frame import Frame

    n = 160
    fr = Frame(1000.0, 1000.0, 320.0, 2.0, 0.0, np.full((n, n), 10.0), np.zeros((n, n)), np.zeros((n, n), "uint8"))
    gx, gy = np.meshgrid(np.arange(970, 1030, 0.5), np.arange(970, 1030, 0.5))

    def cloud(top):
        inside = (abs(gx - 1000) < 8) & (abs(gy - 1000) < 5)
        return PointCloud(gx.ravel(), gy.ravel(), np.where(inside, top, 10.0).ravel().astype("float32"),
                          np.where(inside, 6, 2).ravel().astype("uint8"))

    house = box(992, 995, 1008, 1005)
    assert len(fit_building(house, cloud(15.0), fr, cls="house")) == 1
    assert all(b["ridge"] - b["base"] >= 100 for b in fit_building(house, cloud(10.3), fr, cls="house"))


def test_a_pylon_is_not_a_tree():
    from spotfinder.hazards3d import pylons_are_not_trees as g
    pylon, wood = {"k": "tower", "x": 0, "z": 0, "h": 4660}, {"k": "pole", "x": 0, "z": 0, "h": 900}
    inside, low, beside = [10, 350, 4393, 615, 244], [0, 100, 900, 300, 100], [900, 0, 4000, 600, 300]
    assert g(inside + low + beside, [pylon]) == low + beside
    assert g([0, 0, 850, 200, 100], [wood]) == [0, 0, 850, 200, 100]
    assert g([], [pylon]) == [] and g(low, []) == low
