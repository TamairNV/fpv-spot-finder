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

    def test_a_building_across_the_border_is_drawn_whole(self):
        import geopandas as gpd
        import shapely

        from spotfinder.laz_points import PointCloud
        from spotfinder.roofs import fit_scene_buildings
        from spotfinder.scene_frame import Frame

        b = W.Builder.__new__(W.Builder)
        b.heights = W.Heights(np.full((400, 400), 20.0, "float32"), (0, 0, 2000, 2000))
        b.prints = gpd.GeoDataFrame({"class": ["industrial", "industrial"]}, geometry=[shapely.box(560, 400, 700, 440), shapely.box(660, 500, 700, 540)])
        b.owner = np.array([[1, 1], [2, 1]])
        z0 = np.zeros((160, 160), "float32")
        fr, own = Frame(480.0, 480.0, 320.0, 2.0, 0.0, z0 + 20, z0, z0.astype("uint8")), b.own(1, 1)
        self.assertEqual(len(own), 1)
        self.assertAlmostEqual(W.overhang(fr, own), 60)
        rng = np.random.default_rng(1)
        x, y = rng.uniform(560, 700, 12000), rng.uniform(400, 440, 12000)
        pts = PointCloud(x=x, y=y, z=np.full(12000, 30.0, "float32"), cls=np.full(12000, 6, "uint8"), src="laz", year=2020)
        got, _ = fit_scene_buildings(own, pts, b.roof_frame(fr, own))
        v = np.array(got[0]["v"]).reshape(-1, 3)
        self.assertEqual((v[:, 0].min(), v[:, 0].max()), (8000, 22000))      # not cut at 16000
        self.assertAlmostEqual(got[0]["base"], 2000, delta=2)


if __name__ == "__main__":
    unittest.main()
