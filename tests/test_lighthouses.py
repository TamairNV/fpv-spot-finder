import unittest

import numpy as np

from spotfinder import lighthouses as H
from spotfinder.landmarks import KINDS, Mesh


def tower(rng, at=(100.0, 200.0), foot=5.0, high=20.0, r=2.2, n=140):
    a, h = rng.uniform(0, 2 * np.pi, n), rng.uniform(0, 1, n) ** 0.6 * high
    x, y = at[0] + np.cos(a) * r, at[1] + np.sin(a) * r
    g = rng.uniform(-14, 14, (400, 2))
    g = g[np.hypot(*g.T) > r]
    return np.r_[x, at[0] + g[:, 0]], np.r_[y, at[1] + g[:, 1]], np.r_[h + foot, np.full(len(g), foot) + rng.normal(0, 0.05, len(g))]


class Lights(unittest.TestCase):
    def test_measures_a_tower_a_little_off_the_map(self):
        x, y, z = tower(np.random.default_rng(3))
        got = H.fit(x, y, z, (102.5, 198.5))
        self.assertLess(np.hypot(got["at"][0] - 100, got["at"][1] - 200), 0.5)
        self.assertAlmostEqual(got["top"] - got["foot"], 20, delta=0.6)
        self.assertAlmostEqual((got["r0"] + got["r1"]) / 2, 2.2, delta=0.4)
        self.assertGreater(got["r0"], got["r1"])
        m = Mesh()
        H.build(got, "white")(m)
        for kind, (v, f) in m.parts().items():
            self.assertIn(kind, KINDS)
            self.assertTrue(np.isfinite(v).all())
        self.assertAlmostEqual(max(v[:, 2].max() for v, _ in m.parts().values()), got["top"], delta=0.05)

    def test_leaves_out_what_is_no_tower(self):
        rng = np.random.default_rng(4)
        x, y, z = tower(rng, high=3.0)
        self.assertIsNone(H.fit(x, y, z, (100, 200)))                           # a stump
        x, y = rng.uniform(88, 112, 900), rng.uniform(188, 212, 900)
        self.assertIsNone(H.fit(np.r_[x, x], np.r_[y, y], np.r_[np.zeros(900), rng.uniform(4, 12, 900)], (100, 200)))         # a big house or a wood
        self.assertIsNone(H.fit([100.0], [200.0], [5.0], (100, 200)))

    def test_the_head_of_a_pier_is_no_house(self):
        import shapely
        from spotfinder.landmarks import _old
        v = [0, 700, 0, 800, 700, 0, 800, 700, 800, 0, 700, 800]
        s = {"b": [{"k": "house", "m": "brick", "v": v, "o": [1]}, {"k": "house", "m": "brick", "v": [q + 9000 for q in v]}]}
        self.assertTrue(_old(s, ((shapely.Point(0, 0).buffer(16), "pier"),), 0, 0))
        self.assertEqual([(p["k"], p["m"], "o" in p) for p in s["b"]], [("pier", "stone", False), ("house", "brick", False)])
        self.assertFalse(_old(s, ((shapely.Point(0, 0).buffer(16), "pier"),), 0, 0))

    def test_paint(self):
        self.assertEqual([H.paint(t) for t in ({}, {"building:colour": "red"}, {"building:material": "stone"}, {"building:material": "stone", "building:colour": "white"})],
                         ["white", "red", "granite", "white"])


if __name__ == "__main__":
    unittest.main()
