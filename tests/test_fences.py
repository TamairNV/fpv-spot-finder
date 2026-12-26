import unittest

import numpy as np
import shapely

from spotfinder import fences as F
from spotfinder.rooftops import square_frame


class Pts:
    src = "laz"

    def __init__(self, xyzc):
        a = np.array(xyzc, float)
        self.x, self.y, self.z, self.cls = a[:, 0], a[:, 1], a[:, 2], a[:, 3].astype(int)

    def __len__(self):
        return len(self.x)


FR = square_frame(1364, 1763)
X, Y = FR.cx, FR.cy


def garden(extra=(), house=(-12, 0, 8, 10)):
    """Flat ground, a house (its middle x, y, width, depth) and what stands in the garden; metres from the middle of the square."""
    x, y, w, d = house
    ring = []
    for u, v in ((x - w / 2, y - d / 2), (x + w / 2, y - d / 2), (x + w / 2, y + d / 2), (x - w / 2, y + d / 2)):
        a, b = FR.to_local(X + u, Y + v)
        ring += [round(100 * float(a)), round(100 * float(b)), 0]
    g = [(X + a, Y + b, 50, 2) for a in np.arange(-40, 40, 0.8) for b in np.arange(-40, 40, 0.8)]
    return {"b": [{"w": [ring], "k": "house", "m": "brick", "eave": 500}]}, Pts(g + [(X + a, Y + b, 50 + h, c) for a, b, h, c in extra])


def fence(x0, y0, x1, y1, h=1.8, step=0.8, seed=1):
    n = int(np.hypot(x1 - x0, y1 - y0) / step)
    r = np.random.default_rng(seed).normal(0, 0.06, (n + 1, 2))
    return [(x0 + (x1 - x0) * i / n + r[i, 0], y0 + (y1 - y0) * i / n + r[i, 1], h, 1) for i in range(n + 1)]


def run(extra, **kw):
    s, p = garden(extra)
    n = F.add(s, FR, p, **kw)
    assert n == len(s.get("gd", []))
    return s.get("gd", [])


def long(r):
    return np.hypot(r[4] - r[2], r[5] - r[3]) / 10


class Fences(unittest.TestCase):
    def test_a_row_of_points_is_a_fence_and_reaches_the_house(self):
        got = run(fence(-7, 2, 6, 2))
        self.assertEqual(len(got), 1)
        self.assertEqual(got[0][0], F.BOARD)
        self.assertAlmostEqual(got[0][1], 180, delta=8)
        self.assertAlmostEqual(long(got[0]), 14, delta=0.4)          # from the wall at -8 to 6

    def test_low_is_a_brick_wall(self):
        self.assertEqual([r[0] for r in run(fence(-6, 2, 6, 2, h=0.9))], [F.BRICK])

    def test_a_car_and_a_bush_are_not(self):
        car = [(a, b, 1.4, 1) for a in np.arange(0, 4.4, 0.7) for b in np.arange(0, 1.9, 0.6)]
        self.assertEqual(run(car), [])
        r = np.random.default_rng(3).uniform(-2, 2, (60, 2))
        self.assertEqual(run([(a + 3, b + 3, 1.2, 4) for a, b in r if np.hypot(a, b) < 2]), [])

    def test_two_rows_close_together_are_a_hedge(self):
        got = run(fence(0, 0, 14, 0) + fence(0, 1.0, 14, 1.0, seed=2))
        self.assertEqual([r[0] for r in got], [F.HEDGE])

    def test_corner_closes(self):
        got = run(fence(0, 2, 9, 2) + fence(10, 3, 10, 12, seed=2))
        ends = {tuple(r[2:4]) for r in got} | {tuple(r[4:6]) for r in got}
        self.assertEqual((len(got), len(ends)), (2, 3))

    def test_back_of_a_row_of_gardens(self):
        got = run(fence(-7, 4, 6, 4) + fence(-7, -4, 6, -4, seed=2))
        self.assertEqual(len(got), 3)
        self.assertAlmostEqual(min(map(long, got)), 8, delta=0.5)

    def test_not_across_a_path_nor_on_a_known_wall(self):
        path = shapely.box(X + 1, Y - 20, X + 3, Y + 20)
        got = run(fence(-6, 2, 8, 2), paths=path)
        self.assertEqual(len(got), 2)
        self.assertAlmostEqual(sum(map(long, got)), 14, delta=0.6)
        s, p = garden(fence(-6, 2, 8, 2))
        a, b = FR.to_local(np.array([X - 10, X + 10]), np.array([Y + 2.4, Y + 2.4]))
        s["bar"] = [{"k": "wall", "h": 100, "p": [round(100 * float(v)) for v in (a[0], b[0], a[1], b[1])]}]
        self.assertEqual(F.add(s, FR, p), 0)

    def test_far_from_any_house(self):
        s, p = garden([(a, b + 100, h, c) for a, b, h, c in fence(0, 0, 14, 0)] + [(a, b, 0, 2) for a in np.arange(-5, 20, 0.8) for b in np.arange(90, 110, 0.8)])
        self.assertEqual(F.add(s, FR, p), 0)

    def test_only_at_homes(self):
        row = fence(-7, 2, 6, 2)
        for b, land, n in (({"k": "industrial"}, None, 0), ({"k": ""}, None, 0), ({"k": ""}, shapely.box(X - 50, Y - 50, X + 50, Y + 50), 1)):
            s, p = garden(row)
            s["b"][0].update(b)
            self.assertEqual(F.add(s, FR, p, housing=land), n)

    def test_not_in_a_car_park_nor_in_a_wood(self):
        row = fence(-7, 2, 6, 2)
        self.assertEqual(run(row, parks=shapely.box(X - 8, Y - 8, X + 20, Y + 20)), [])
        self.assertEqual(run(row + [(a, 2 + b, 6, 5) for a, b, _, _ in fence(-7, 0, 6, 0, seed=4)]), [])

    def test_cars_along_the_kerb(self):
        row = fence(-7, 2, 6, 2)
        self.assertEqual(run(row, roads=shapely.box(X - 30, Y + 3, X + 30, Y + 9)), [])
        self.assertEqual(len(run(row, roads=shapely.box(X - 30, Y + 5, X + 30, Y + 11))), 1)

    def test_again_gives_the_same(self):
        s, p = garden(fence(-7, 2, 6, 2))
        F.add(s, FR, p)
        one = s["gd"]
        F.add(s, FR, p)
        self.assertEqual(one, s["gd"])


if __name__ == "__main__":
    unittest.main()


def test_a_house_on_a_hill_is_as_much_a_home_as_one_by_the_sea():
    from spotfinder.fences import maybe_home
    assert maybe_home({"m": "brick", "base": 5000, "eave": 5500}) and maybe_home({"m": "brick", "base": 0, "eave": 500})
    assert not maybe_home({"m": "brick", "base": 5000, "eave": 6500})
