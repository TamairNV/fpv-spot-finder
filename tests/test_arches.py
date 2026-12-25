import unittest
from collections import Counter

import numpy as np
import shapely

from spotfinder import arches
from spotfinder.bridges import Mesh

DECK, HIGH = 20.0, 18.0


class Arches(unittest.TestCase):
    """A straight viaduct, 200 m long and 8 wide, on flat ground, piers every 18 m."""

    def setUp(self):
        self.rng = np.random.default_rng(5)
        self.poly = shapely.box(0, 0, 200, 8)
        self.p = arches.profile(self.poly, lambda xy: np.full(len(xy), DECK), lambda x, y: np.zeros(len(x)), DECK - HIGH)
        self.x0 = float((np.array([0.0, 0.0]) - self.p.origin) @ self.p.axis)
        self.sign = 1 if self.p.axis[0] > 0 else -1

    def along(self, x):
        return self.x0 + self.sign * np.asarray(x, float)

    def floor(self, pitch=None, at=7.0, n=9000):
        q = np.c_[self.rng.uniform(0, 200, n), self.rng.uniform(-10, 18, n), self.rng.normal(0, 0.05, n)]
        under = (q[:, 1] > 0) & (q[:, 1] < 8)
        edge = under & ((q[:, 1] < 1) | (q[:, 1] > 7))                       # the laser reaches a little way in under the deck
        keep = ~under | edge
        if pitch:
            keep &= ~(edge & (np.abs((q[:, 0] - at + pitch / 2) % pitch - pitch / 2) < 1.2))
        return q[keep]

    def test_piers_are_found_by_the_ground_nobody_hit(self):
        near = self.floor(18.0)
        piers, how = arches.layout(self.p, self.poly, near, near)
        self.assertEqual(how, "measured")
        self.assertAlmostEqual(float(np.median(np.diff([x for x, _ in piers]))), 18.0, delta=0.4)
        real = self.along(np.arange(7, 200, 18.0))
        self.assertTrue(all(np.abs(real - x).min() < 1.0 for x, _ in piers))

    def test_no_sign_of_piers_gives_typical_ones(self):
        near = self.floor()
        piers, how = arches.layout(self.p, self.poly, near, near)
        self.assertEqual(how, "typical")
        gap = np.diff([x for x, _ in piers])
        self.assertTrue(8 < gap.min() and gap.max() < 24)

    def test_typical_piers_keep_off_a_road(self):
        near = self.floor()
        for road in (50.0, 57.0, 64.0):
            piers, _ = arches.layout(self.p, self.poly, near, near, [float(self.along(road))])
            self.assertGreater(min(abs(x - float(self.along(road))) for x, _ in piers), 3.4)

    def test_wide_water_has_no_made_up_piers(self):
        near = self.floor()
        self.assertEqual(arches.layout(self.p, self.poly, near, near, water=120.0), ([], ""))

    def test_wide_arches_stand_on_the_piers_that_were_seen(self):
        x = np.repeat([30.0, 75.0, 130.0], 60)
        pier = np.c_[x + self.rng.uniform(-1, 1, 180), np.full(180, 8.1), self.rng.uniform(0.5, 17, 180)]
        near = self.floor()
        piers, how = arches.layout(self.p, self.poly, near, np.r_[near, pier])
        self.assertEqual(how, "seen")
        for v in self.along([30, 75, 130]):
            self.assertLess(min(abs(a - v) for a, _ in piers), 1.1)
        self.assertFalse([a for a, _ in piers if 35 < abs(a - self.x0) < 70])

    def test_low_ones_stay_a_wall(self):
        p = arches.profile(self.poly, lambda xy: np.full(len(xy), 7.0), lambda x, y: np.zeros(len(x)), 2.0)
        self.assertEqual(arches.layout(p, self.poly, self.floor(), self.floor())[0], [])

    def test_the_masonry_is_solid_and_the_arches_are_open(self):
        m = Mesh()
        piers = [(float(x), 2.0) for x in np.sort(self.along(np.arange(10, 200, 18.0)))]
        n = arches.build(self.p, piers, m)
        self.assertEqual(n, 12)                            # eleven piers, half an arch or so at either end
        v, f = np.concatenate(m.v), np.concatenate(m.f)
        t = v[f]

        def column(x, y):
            """Heights where a plumb line at (x, y) goes through the masonry, and whether the face looks up."""
            out = []
            for a, b, c in t:
                d = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
                if abs(d) < 1e-9:
                    continue
                p = ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / d
                q = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / d
                if p >= 0 and q >= 0 and p + q <= 1:
                    out.append((float(a[2] + p * (b[2] - a[2]) + q * (c[2] - a[2])), bool(d > 0)))
            return sorted(out)

        mid, pier = column(19.03, 3.1), column(28.03, 3.1)
        self.assertEqual([u for _, u in mid], [False, True])
        self.assertTrue(HIGH - 2.5 < mid[0][0] < HIGH - 0.5)
        self.assertEqual([u for _, u in pier], [False, True])
        self.assertLess(pier[0][0], 0)
        side = [a for a in t if np.ptp(a[:, 1]) < 1e-6 and a[0, 1] > 7]       # the face at y = 8 looks to +y
        self.assertTrue(side and all(np.cross(a[1] - a[0], a[2] - a[0])[1] > 0 for a in side))
        self.assertEqual(Counter(np.isfinite(v).all(1).tolist()), {True: len(v)})


if __name__ == "__main__":
    unittest.main()
