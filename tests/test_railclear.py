import unittest

import numpy as np
import shapely

from spotfinder import railclear
from spotfinder.rooftops import square_frame


class RailClear(unittest.TestCase):
    def setUp(self):
        self.f = square_frame(10, 10)
        self.y = self.f.cy
        self.tracks = shapely.STRtree([shapely.LineString([(self.f.cx - 200, self.y + d), (self.f.cx + 200, self.y + d)]) for d in (0, 3.4)])

    def off(self, s):
        t = np.array(s["trees"], float).reshape(-1, 5) / 100
        x, y = self.f.to_bng(t[:, 0], t[:, 1])
        return np.array([min(p.distance(g) for g in self.tracks.geometries) for p in shapely.points(x, y)]), t

    def test_trees_go_beside_both_tracks_and_the_rest_stay(self):
        s = {"trees": [0, 0, 1000, 250, 30, 5000, -170, 800, 200, 30, 2000, 3000, 900, 220, 30], "poles": [{"k": "lamp", "x": 100, "z": 20}]}
        was = list(s["trees"])
        self.assertEqual(railclear.clear(s, self.f, self.tracks), 3)
        d, t = self.off(s)
        self.assertGreaterEqual(d.min(), railclear.CLEAR_M - 0.02)
        self.assertEqual(s["trees"][10:], was[10:])
        self.assertEqual(t[:, 2:].tolist(), (np.reshape(was, (-1, 5))[:, 2:] / 100).tolist())
        self.assertGreater(abs(s["poles"][0]["z"]), 260)

    def test_it_stays_in_its_square(self):
        s = {"trees": [15990, 0, 1000, 250, 30]}
        railclear.clear(s, self.f, self.tracks)
        self.assertLess(s["trees"][0], 16000)
        self.assertGreater(self.off(s)[0].min(), 2.6)

    def test_a_second_time_changes_nothing(self):
        s = {"trees": [v for x in range(-900, 900, 7) for v in (x, x % 340 - 170, 900, 220, 30)]}
        railclear.clear(s, self.f, self.tracks)
        self.assertEqual(railclear.clear(s, self.f, self.tracks), 0)

    def test_trains_that_look_like_buildings_go(self):
        def house(z, k="", top=400):
            return {"k": k, "base": 0, "ridge": top, "v": [-900, top, z - 140, 900, top, z - 140, 900, top, z + 140, -900, top, z + 140], "f": [0, 2, 1, 0, 3, 2]}
        s = {"b": [house(0), house(0, "house"), house(0, top=900), house(900)]}
        stay = s["b"][1:]
        self.assertEqual(railclear.clear(s, self.f, self.tracks), 1)
        self.assertEqual(s["b"], stay)

    def test_nothing_without_a_railway(self):
        s = {"trees": [0, 0, 1000, 250, 30]}
        self.assertEqual(railclear.clear(s, self.f, shapely.STRtree([])), 0)


if __name__ == "__main__":
    unittest.main()
