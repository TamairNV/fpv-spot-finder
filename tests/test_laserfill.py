import numpy as np
import pytest
import shapely
from shapely.geometry import box

from spotfinder.laserfill import LaserFill
from spotfinder.scene_frame import Frame

CX, CY = 425000.0, 564000.0


def scene(mapped=()):
    """A shed at (20, 20), a wood at (-40..-20, 0..20), a mapped house with a 2 m echo, a wire and a tank."""
    rng = np.random.default_rng(3)
    x, y = rng.uniform(-80, 80, 80_000), rng.uniform(-80, 80, 80_000)
    z, c = rng.normal(0, 0.03, len(x)), np.full(len(x), 2)
    def put(m, h, cls):
        z[m] = h[m] if isinstance(h, np.ndarray) else h
        c[m] = cls
    put((abs(x - 20) < 6) & (abs(y - 20) < 4), 5 - 0.4 * abs(y - 20), 6)
    wood = (x > -40) & (x < -20) & (y > 0) & (y < 20) & (rng.random(len(x)) < 0.7)
    put(wood, 9 + 2 * np.sin(x), 5)
    put((x > 40) & (x < 52) & (abs(y + 30) < 5), 6.0, 6)
    put((abs(y - 60) < 0.12), 11.0, 1)
    put((abs(x - 60) < 2) & (abs(y - 40) < 2), 7.0, 1)
    n = 80
    e = np.zeros((n, n), "float32")
    fr = Frame(CX, CY, 160, 2, 0.0, e, e, e.astype("uint8"))
    return LaserFill({"x": x + CX, "y": y + CY, "z": z, "cls": c}, fr,
                     [shapely.affinity.translate(box(42, -35, 54, -25), CX, CY)])


def test_shed_nobody_mapped_becomes_a_building():
    parts = scene().buildings()
    v = np.concatenate([np.array(b["v"]).reshape(-1, 3) for b in parts]) / 100
    assert v[:, 0].min() == pytest.approx(14, abs=0.8) and v[:, 0].max() == pytest.approx(26, abs=0.8)
    assert v[:, 2].min() == pytest.approx(-24, abs=0.8) and v[:, 2].max() == pytest.approx(-16, abs=0.8)   # north is -z
    assert v[:, 1].max() == pytest.approx(5, abs=0.3)


def test_wood_the_tree_map_missed():
    c = scene().canopy()
    assert (c[62:78, 42:58] > 6).mean() > 0.95       # rows run south from y = 80
    c[59:81, 39:61] = 0
    assert not c.any()


def test_lumps_are_solid_things_only():
    f = scene()
    f.buildings()
    p = np.array(f.lumps()).reshape(-1, 3) / 100
    assert len(p) and (np.hypot(p[:, 0] - 60, p[:, 1] + 40) < 4).all()   # the tank: no wire, wood, shed or echo
    assert p[:, 2] == pytest.approx(7, abs=0.2)
