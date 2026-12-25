import unittest
from unittest.mock import patch

import numpy as np
import shapely

from spotfinder import hazards3d as hz
from spotfinder.scene_frame import Frame
from spotfinder.world import ground_grid


def frame(cx, datum=0):
    g = np.full((160, 160), 98 - datum)
    return Frame(cx, 0, 320, 2, datum, g, g, g)


class WholeLines(unittest.TestCase):
    def fit(self, paths, tags, heights):
        lines = np.array([shapely.LineString(p) for p in paths])
        layer = hz._LineLayer(lines, ["line"] * len(lines), tags, shapely.STRtree(lines))
        rc = hz._RegionCache(None, power_lines=layer)
        network = hz._power_network(rc, [frame(0).bounds])
        with patch.object(hz, "_sample_dtm_asl", side_effect=lambda rc, x, y, **kw: np.full_like(x, 100)), \
             patch.object(hz, "_measure_support_height", side_effect=[(h, False) for h in heights]) as measure:
            result = hz._fit_power(rc, network, lambda a, b: None)
            self.assertEqual(measure.call_count, len(heights))
            return result

    def test_substation_is_low_frames_and_not_a_forest_of_pylons(self):
        tags = {"voltage": "400000"}
        paths = [[(-150, 0), (0, 0), (12, 0), (12, 14)], [(0, 14), (12, 14)]]
        power = hz._cut_power(self.fit(paths, [tags, tags], [46] * 5), frame(0))
        tall = {(t["x"], t["z"]): t["h"] for t in power["towers"]}
        self.assertEqual({k: v for k, v in tall.items() if k[0] >= 0}, {(0, 0): 1300, (1200, 0): 1300, (1200, -1400): 1300, (0, -1400): 1300})
        self.assertEqual(tall[(-15000, 0)], 4800)

    def test_reversed_way_changes_circuits_at_missing_support(self):
        paths = [[(-100, 0), (0, 0)], [(100, 20), (2, 1)], [(20, 50), (25, 50)]]
        fit = self.fit(paths, [{"circuits": "2"}, {"circuits": "1"}, {}], [30, 65, 30])
        power = hz._cut_power(fit, frame(0))
        self.assertEqual(len(power["towers"]), 3)
        centre = next(t for t in power["towers"] if t["x"] == 0)
        self.assertEqual(centre["h"], 3200)
        ends = [tuple(c["p"][-3:]) for c in power["cables"]]
        self.assertEqual(len(ends), 11)
        self.assertEqual(len(set(ends)), 7)
        for x, y, z in ends:
            if x or z:
                width = dict(centre["arms"])[y - centre["y"]]
                self.assertAlmostEqual(np.hypot(x, z), width, delta=1)

    def test_horizontal_to_stacked_uses_three_different_tips(self):
        paths = [[(-100, 0), (0, 0)], [(100, 0), (0, 0)]]
        fit = self.fit(paths, [{"circuits": "1"}, {"circuits": "2"}], [15, 21, 21])
        power = hz._cut_power(fit, frame(0))
        ends = [tuple(c["p"][-3:]) for c in power["cables"]]
        self.assertEqual(len(set(ends[:3])), 3)
        self.assertTrue(set(ends[:3]) <= set(ends[3:]))

    def test_cut_keeps_absolute_top_and_sag(self):
        fit = self.fit([[(-100, 0), (100, 0)]], [{"cables": "1"}], [27, 27])
        left = hz._cut_power(fit, frame(-160), ground_grid([9600] * 4, 2, 320))
        right = hz._cut_power(fit, frame(160, 90))
        self.assertEqual(left["towers"][0]["y"], 9600)
        self.assertEqual(right["towers"][0]["y"], 800)
        for part, datum in [(left, 0), (right, 9000)]:
            t = part["towers"][0]
            self.assertEqual(t["y"] + t["h"] + datum, 12700)
        self.assertEqual(left["cables"][0]["p"][-2], right["cables"][0]["p"][1] + 9000)

    def test_ground_uses_triangles(self):
        at = ground_grid([0, 0, 0, 1000], 2, 320)
        self.assertEqual(at(0, 0), 0)
        self.assertEqual(at(80, 80), 5)
