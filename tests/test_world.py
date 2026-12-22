import unittest

import numpy as np

from spotfinder import world as W


class World(unittest.TestCase):
    def test_tiles_near_covers_the_reach_and_stays_inside(self):
        t = W.tiles_near([(1000.0, 1000.0)], 400, (0, 0, 1600, 1600))
        self.assertIn((3, 3), t)
        self.assertIn((2, 3), t)
        self.assertNotIn((5, 3), t)                 # not whole: 1600..1920
        far = [k for k in t if k == (0, 0)]
        self.assertEqual(far, [])                    # its nearest corner is 509 m away
        self.assertTrue(all(0 <= a and 0 <= b and (a + 1) * 320 <= 1600 for a, b in t))

    def test_heights_meet_at_the_edge_and_follow_a_slope(self):
        y, x = np.mgrid[0:200, 0:200]
        h = W.Heights((x * 0.5 + 10).astype("float32"), (0, 0, 1000, 1000))
        a, b = h.at(np.array([640.0, 320.0]), np.array([500.0, 500.0]))[0], h.at(np.array([[640.0]]), np.array([[500.0]]))[0, 0]
        self.assertAlmostEqual(float(a), float(b))
        self.assertAlmostEqual(float(a), 10 + (640 / 5 - 0.5) * 0.5, places=3)

    def test_runs(self):
        m = np.zeros((4, 6), bool)
        m[1, 2:5] = m[3, 0] = m[3, 5] = True
        self.assertEqual(W.runs(m), [1, 2, 3, 3, 0, 1, 3, 5, 1])


if __name__ == "__main__":
    unittest.main()
