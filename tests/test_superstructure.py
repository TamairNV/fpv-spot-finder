import numpy as np
import shapely

from spotfinder import bridges, superstructure


class Deck:
    def at(self, xy):
        return 10 + 0.02 * np.asarray(xy)[:, 0]


def fit(*rows):
    rng = np.random.default_rng(811)
    p = np.vstack([np.column_stack(np.broadcast_arrays(*row)) for row in rows]).astype(float)
    p += rng.normal(0, 0.06, p.shape)
    p[:, 2] += Deck().at(p[:, :2])
    mesh = bridges.Mesh()
    lines = superstructure.fit(shapely.box(-65, -6, 65, 6), Deck(), p, mesh, [])
    return lines, np.vstack(mesh.v) if mesh.n else np.empty((0, 3))


def test_arch():
    x = np.linspace(-50, 50, 420)
    lines, v = fit(*[(x, t, 18 - 0.0072 * x*x) for t in (-5, 5)])
    assert len(lines) == 2
    assert abs(v[:, 2].max() - 28) < 0.5
    assert abs(np.ptp(v[:, 0]) - 100) < 2


def test_truss():
    x = np.linspace(-40, 40, 500)
    rows = [(x, 5, 7), (x, 5, 0.4)]
    for a in range(-40, 40, 8):
        u = np.linspace(0, 1, 45)
        rows.extend([(a, 5, 7*u), (a + 8*u, 5, 7*u)])
    lines, v = fit(*rows)
    assert len(lines) == 1 and len(v) >= 8 * 30
    assert 17 < v[:, 2].max() < 19


def test_tower_and_stay():
    z = np.linspace(0, 32, 500)
    x = np.linspace(0, 48, 160)
    lines, v = fit((np.sin(z*8)*0.55, 0, z), (x, 0, 31 - x*31/48))
    assert len(lines) and v[:, 2].max() > 41
    assert v[:, 0].max() > 45


def test_trees():
    r = np.random.default_rng(45)
    x = r.uniform(-48, 48, 5000)
    assert not fit((x, r.uniform(4, 10, len(x)), 14 - 0.005*x*x - r.uniform(0, 4, len(x))))[0]


def test_wires_posts_and_roof():
    x = np.linspace(-60, 60, 500)
    z = np.linspace(0, 9, 50)
    assert not fit((x, 0, 6), *[(a, 0, z) for a in range(-60, 61, 30)])[0]
    assert not fit(*[(x, t, 9) for t in np.arange(5, 11, 0.25)])[0]


def test_suspension():
    z = np.linspace(0, 30, 500)
    x = np.linspace(-40, 40, 300)
    towers = [(a + 0.6*np.sin(z*8), 5, z) for a in (-40, 40)]
    lines, v = fit(*towers, (x, 5, 10 + x*x / 80))
    assert len(lines) == 2
    assert np.any((abs(v[:, 0]) < 1) & (abs(v[:, 2]-20) < 1))


def test_parallel_wires():
    x = np.linspace(-44, 44, 350)
    assert not fit((x, 5, 8), (x, 5, 6.9))[0]


def test_portal():
    z = np.linspace(0, 28, 500)
    t = np.linspace(-5, 5, 60)
    columns = [(0.55*np.sin(z*8), side, z) for side in (-5, 5)]
    lines, v = fit(*columns, (0, t, 28))
    assert len(lines) == 2
    assert any(np.ptp(beam[:, 1]) > 9 for beam in v.reshape(-1, 8, 3))


def test_lattice_arch_and_gap():
    x = np.linspace(-58, 58, 600)
    x = x[(x < -30) | (x > -12)]
    lines, v = fit((x, 5, 28 - 0.008*x*x), (x, 5, 22 - 0.008*x*x))
    assert len(lines) == 1
    assert np.any((abs(v[:, 0]) < 1) & (abs(v[:, 2]-32) < 1))


def test_partial_arc():
    x = np.linspace(-15, 20, 200)
    assert not fit((x, -5, 26 - 0.01*x*x))[0]


def test_two_wires_far_apart():
    x = np.linspace(-45, 45, 400)
    assert not fit((x, 5, 9), (x, 5, 5))[0]


def test_gantry_and_lamps():
    z = np.linspace(0, 12, 100)
    t = np.linspace(-5, 5, 200)
    assert not fit((0, t, 12), (0, -5, z), (0, 5, z), *[(x, 5, z) for x in range(-60, 61, 15)])[0]


def test_lift_bridge():
    z = np.linspace(0, 37, 320)
    x = np.linspace(-42, 42, 550)
    rows = []
    for side in (-5, 5):
        for a in (-45, 45):
            rows.append((a + 2*np.sin(5*z), side, z))
        rows.extend([(x, side, 11 - 0.002*x*x), (x[::5], side, 5)])
    lines, v = fit(*rows)
    assert len(lines) == 2 and v[:, 2].max() > 47
    assert any(np.ptp(beam[:, 1]) > 9 for beam in v.reshape(-1, 8, 3))


def test_no_duplicate_on_neighbouring_track():
    x = np.linspace(-50, 50, 350)
    p = np.c_[x, x*0 + 5, Deck().at(np.c_[x, x*0]) + 18 - 0.0072*x*x]
    poly = shapely.box(-65, -6, 65, 6)
    drawn = superstructure.fit(poly, Deck(), p, bridges.Mesh(), [])
    assert len(drawn) == 1
    assert not superstructure.fit(poly, Deck(), p, bridges.Mesh(), drawn)


def test_misclassified_footbridge(monkeypatch):
    from spotfinder.scene_frame import Frame

    z = np.zeros((80, 80), 'float32')
    frame = Frame(0, 0, 160, 2, 0, z, z, z.astype('uint8'))
    line = shapely.LineString([(-60, 0), (60, 0)])
    site = bridges.Site(line, False, 'foot', '1', False)
    monkeypatch.setattr(bridges, 'sites', lambda _: ([site], shapely.STRtree([line])))
    rng = np.random.default_rng(11)
    deck = np.c_[rng.uniform(-60, 60, 4000), rng.uniform(-3, 3, 4000), np.full(4000, 12)]
    x = np.linspace(-50, 50, 500)
    arch = np.c_[x, np.full(len(x), 2.7), 30 - 0.0072*x*x]

    def build(p):
        return bridges.build(object(), frame, dict(x=p[:, 0], y=p[:, 1], z=p[:, 2], cls=np.full(len(p), 5)))

    assert not build(deck)
    result = build(np.vstack([deck, arch]))
    assert len(result) == 1 and len(result[0].ribs) == 1


def test_adjacent_arch_ends_meet():
    x = np.linspace(-48, 48, 800)
    h = 16 - 0.02*(abs(x)-24)**2
    p = np.c_[x, x*0, 10 + 0.02*x + h]
    mesh = bridges.Mesh()
    lines = superstructure.fit(shapely.box(-60, -3, 60, 3), Deck(), p, mesh, [])
    assert len(lines) == 2
    assert lines[0].distance(lines[1]) < 0.01
    assert abs(sum(line.length for line in lines) - 104.6) < 1
