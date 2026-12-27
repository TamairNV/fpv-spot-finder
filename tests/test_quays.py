import unittest

import numpy as np
import shapely

from spotfinder import quays


class Step:
    """5 m over the sea on land, 1 m in a 200 x 60 m river; `soft` = a bank that rises over 12 m instead"""

    def __init__(self, river, soft=False):
        self.river, self.soft = river, soft

    def at(self, x, y):
        d = shapely.distance(shapely.points(x, y), self.river)
        return 1 + 4 * np.clip(d / 12, 0, 1) if self.soft else np.where(d > 0, 5.0, 1.0)


RIVER = shapely.box(1000, 1000, 1200, 1060)
YES = lambda x, y: np.ones(len(x), bool)  # noqa: E731
NO = lambda x, y: np.zeros(len(x), bool)  # noqa: E731


def built(ground, town=YES, green=NO, tree=NO):
    return [m for q in quays.edges(RIVER) for m in quays.quay(q, ground, ground, town, green, tree)]


class Quays(unittest.TestCase):
    def test_a_wall_all_round_facing_the_water_with_paving_on_top(self):
        got = built(Step(RIVER))
        self.assertEqual(len(got), 1)
        v, f = got[0]
        a, b, c = (v[f[:, i]] for i in range(3))
        n = np.cross(b - a, c - a)
        n /= np.maximum(np.linalg.norm(n, axis=1), 1e-9)[:, None]
        top, wall = n[:, 2] > 0.8, np.abs(n[:, 2]) < 0.05
        self.assertFalse((n[:, 2] < -0.3).any())
        mid = (a + b + c) / 3
        self.assertTrue((np.abs(v[f[top]][:, :, 2] - 5) < 0.4).all())
        front = wall & (shapely.distance(shapely.points(mid[:, :2]), RIVER) == 0)
        to_middle = np.array([1100, 1030]) - mid[front][:, :2]
        self.assertTrue(((n[front][:, :2] * to_middle).sum(1) > 0).all())
        self.assertLess(v[:, 2].min(), 0)          # down into the water

    def test_no_quay_on_a_sloping_bank_in_a_wood_on_a_green_or_out_of_town(self):
        self.assertEqual(built(Step(RIVER, soft=True)), [])
        self.assertEqual(built(Step(RIVER), tree=YES), [])
        self.assertEqual(built(Step(RIVER), green=YES), [])
        self.assertEqual(built(Step(RIVER), town=NO), [])

    def test_only_the_stretch_in_town_and_a_little_on(self):
        got = built(Step(RIVER), town=lambda x, y: (np.asarray(x) < 1005) & (np.asarray(y) > 1060))
        self.assertEqual(len(got), 1)
        self.assertLess(got[0][0][:, 0].max(), 1112)
        self.assertGreater(got[0][0][:, 0].max(), 1095)

    def test_runs_round_a_ring(self):
        ok = np.ones(100, bool)
        ok[[0, 40, 41, 42, 43, 44, 45, 46, 47]] = False          # one short break where the ring starts, one real one
        got = quays.runs(ok)
        self.assertEqual([(int(a[0]), int(a[-1]), len(a)) for a in got], [(48, 39, 92)])
        ok[40:48] = True
        self.assertEqual(len(quays.runs(ok)[0]), 101)
        self.assertEqual(quays.runs(np.zeros(100, bool)), [])

    def test_a_whole_ring_meets_itself_at_one_height(self):
        class Hills(Step):
            def at(self, x, y):
                return np.where(super().at(x, y) > 1, 5 + np.asarray(x) / 100 - 10, 1.0)
        v, _ = built(Hills(RIVER))[0]
        m = len(v) // (len(quays.ACROSS) + 3)
        self.assertEqual(v[m:2 * m, 2][0], v[m:2 * m, 2][-1])

    def test_put_cuts_to_the_scene_and_can_run_again(self):
        got = built(Step(RIVER))
        s = {"size": 32000, "br": [{"k": "deck", "v": [0] * 9, "f": [0, 1, 2]}]}
        self.assertTrue(quays.put(s, got, 1000, 1000, 2.0))
        self.assertFalse(quays.put(s, got, 1000, 1000, 2.0))
        self.assertEqual([p["k"] for p in s["br"]], ["deck", "quay"])
        v = np.reshape(s["br"][1]["v"], (-1, 3))
        self.assertLessEqual(np.abs(v[:, [0, 2]]).max(), 16000)
        self.assertEqual(int(round(np.median(v[:, 1]), -2)), 300)
        self.assertTrue(quays.put(s, [], 1000, 1000, 2.0))
        self.assertEqual(len(s["br"]), 1)


if __name__ == "__main__":
    unittest.main()
