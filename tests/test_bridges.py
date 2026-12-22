import unittest
from unittest import mock

import numpy as np
import shapely

from spotfinder import bridges
from spotfinder.bridges import Site, Surface
from spotfinder.laserfill import BRIDGE, LaserFill
from spotfinder.scene_frame import Frame


def make():
    z = np.zeros((80, 80), "float32")
    return Frame(1000.0, 1000.0, 160.0, 2.0, 0.0, z, z, z.astype("uint8"))


def slab(rng, x0, x1, y0, y1, z, n, noise=0.03):
    return np.c_[rng.uniform(x0, x1, n), rng.uniform(y0, y1, n), z + rng.normal(0, noise, n)]


class Bridges(unittest.TestCase):
    def setUp(self):
        self.rng = r = np.random.default_rng(3)
        self.f = make()
        self.deck = slab(r, 940, 1060, 995, 1005, 12, 6000)
        self.floor = slab(r, 921, 1079, 921, 1079, 0, 20000)
        self.site = Site(shapely.box(940, 995, 1060, 1005), True, "road", "1", False)

    def build(self, *extra, site=None):
        P = np.concatenate([self.deck, self.floor, *extra])
        s = [site or self.site]
        with mock.patch.object(bridges, "sites", return_value=(s, shapely.STRtree([q.geom for q in s]))):
            return bridges.build(object(), self.f, dict(x=P[:, 0], y=P[:, 1], z=P[:, 2])), P

    def part(self, b, k):
        return np.concatenate([np.array(p["v"], float).reshape(-1, 3) / 100 for p in b.parts if p["k"] == k] or [np.zeros((0, 3))])

    def test_flat_deck_with_open_air_under_it(self):
        out, _ = self.build()
        self.assertEqual(len(out), 1)
        self.assertLess(np.abs(self.part(out[0], "deck")[:, 1] - 12).max(), 0.1)
        s = self.part(out[0], "side")
        self.assertGreater(s[s[:, 1] > 12.5][:, 2].__abs__().min(), 4)      # parapets along it, none across its ends
        self.assertGreater(self.part(out[0], "side")[:, 1].min(), 9)      # nothing hangs down to the ground
        self.assertEqual(len(self.part(out[0], "pier")) + len(self.part(out[0], "steel")), 0)

    def test_cars_and_the_road_below_do_not_bend_it(self):
        r = self.rng
        out, _ = self.build(slab(r, 990, 1000, 996, 999, 14, 500), slab(r, 940, 1060, 995, 1005, 0, 1500))
        self.assertLess(np.abs(self.part(out[0], "deck")[:, 1] - 12).max(), 0.25)

    def test_pier_and_arch_only_where_hit(self):
        r = self.rng
        pier = np.c_[r.uniform(999, 1001, 200), r.uniform(996, 1004, 200), r.uniform(0.5, 10, 200)]
        x = r.uniform(960, 1040, 1500)
        arch = np.c_[x, np.full(1500, 995.5) + r.normal(0, 0.1, 1500), 12 + 14 * (1 - ((x - 1000) / 42) ** 2) + r.normal(0, 0.1, 1500)]
        out, _ = self.build(pier, arch)
        p, s = self.part(out[0], "pier"), self.part(out[0], "steel")
        self.assertTrue(len(p) and np.all(np.abs(p[:, 0]) < 3), p)
        self.assertAlmostEqual(s[:, 1].max(), 26, delta=1)

    def test_road_on_the_ground_is_no_bridge(self):
        self.deck[:, 2] -= 11.5
        self.assertEqual(self.build()[0], [])

    def test_mapped_line_gets_its_measured_width(self):
        out, _ = self.build(site=Site(shapely.LineString([(940, 1001), (1060, 1001)]), False, "road", "1", False))
        self.assertAlmostEqual(np.ptp(self.part(out[0], "deck")[:, 2]), 10, delta=1.2)

    def test_broken_hits_and_a_long_flagged_road(self):
        self.floor[:50, 2] = np.nan
        self.deck = np.concatenate([slab(self.rng, 980, 1020, 995, 1005, 8, 3000), slab(self.rng, 921, 980, 995, 1005, 0.1, 3000)])
        out, _ = self.build(site=Site(shapely.LineString([(922, 1000), (1078, 1000)]), False, "road", "1", False, None, 2))
        x = self.part(out[0], "deck")[:, 0]
        self.assertTrue(-30 < x.min() and x.max() < 30, (x.min(), x.max()))      # the span, not the whole road

    def test_short_wide_bridge_has_no_wall_across_its_road(self):
        self.deck = slab(self.rng, 994, 1006, 995, 1005, 8, 3000)
        g = shapely.box(994, 995, 1006, 1005)
        out, _ = self.build(site=Site(g, True, "road", "1", False, shapely.multilinestrings([shapely.LineString([(994, 1000), (1006, 1000)])])))
        s = self.part(out[0], "side")
        self.assertGreater(np.abs(s[s[:, 1] > 8.5][:, 2]).min(), 4)

    def test_two_halves_of_an_outline_are_not_drawn_again_from_the_road(self):
        s = [Site(shapely.box(940, 995, 1000, 1005), True, "road", "1", False), Site(shapely.box(1000, 995, 1060, 1005), True, "road", "1", False),
             Site(shapely.LineString([(940, 1000), (1060, 1000)]), False, "road", "1", False, None, 2)]
        P = np.concatenate([self.deck, self.floor])
        with mock.patch.object(bridges, "sites", return_value=(s, shapely.STRtree([q.geom for q in s]))):
            self.assertEqual(len(bridges.build(object(), self.f, dict(x=P[:, 0], y=P[:, 1], z=P[:, 2]))), 2)

    def test_treetops_and_cables_are_no_arch(self):
        r = self.rng
        x = r.uniform(955, 1045, 6000)
        trees = np.c_[x, r.uniform(1003, 1012, 6000), 18 + 3 * np.sin((x - 950) / 30) - r.uniform(0, 2, 6000)]
        x = r.uniform(960, 1040, 800)
        cable = np.c_[x, np.full(800, 1000.0) + r.normal(0, 0.1, 800), 20 + 0.02 * (x - 1000) ** 2]
        for extra in (trees, cable):
            self.assertEqual(len(self.part(self.build(extra)[0][0], "steel")), 0)

    def test_beams_face_outwards(self):
        for a, b in (([0, 0, 0], [5, 0, 0]), ([5, 3, 0], [0, 0, 4]), ([0, 0, 9], [0, 0, 0])):
            v, f = bridges._box(a, b, 1, 1)
            self.assertGreater(np.linalg.det(v[f] - v.mean(0)).sum(), 0)

    def test_a_bridge_is_not_a_building(self):
        out, P = self.build()
        c = np.where(P[:, 2] > 5, 6, 2).astype("uint8")
        fill = LaserFill(dict(x=P[:, 0], y=P[:, 1], z=P[:, 2], cls=c), self.f, [], out)
        self.assertEqual(int((fill.c == 6).sum()), 0)
        self.assertGreater(int((fill.c == BRIDGE).sum()), 5000)

    def test_surface_without_hits_says_so(self):
        self.assertFalse(Surface(np.zeros((3, 3)), shapely.box(0, 0, 20, 10)).ok)

    def test_tree_through_a_deck_goes_and_one_beside_it_stays(self):
        out, _ = self.build()
        scene = {"trees": [0, 0, 1500, 300, 0, 0, 4000, 1500, 300, 0, 1000, 0, 500, 200, 0]}
        bridges.clear(scene, out, self.f)
        self.assertEqual(len(scene["trees"]), 10)


if __name__ == "__main__":
    unittest.main()
