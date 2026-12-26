import unittest

import numpy as np
import shapely

from spotfinder import landmarks as L


class Landmarks(unittest.TestCase):
    def setUp(self):
        self.all = {a.name: a for a in L.newcastle()}

    def test_every_mesh_is_sound(self):
        for a in (k for k in self.all.values() if k.build):
            for kind, (v, f) in a.mesh().items():
                self.assertIn(kind, L.KINDS)
                self.assertTrue(np.isfinite(v).all(), a.name)
                self.assertTrue((f >= 0).all() and (f < len(v)).all(), a.name)
            top = max(v[:, 2].max() for v, _ in a.mesh().values())
            self.assertLess(top, 160, a.name)

    def test_a_pier_stands_on_legs(self):
        pier = next(k for k in L.teesside() if k.name == "saltburn")
        parts = {k: np.array(v) for k, (v, f) in pier.mesh().items()}
        self.assertEqual(set(parts), {"timber", "white"})
        self.assertAlmostEqual(parts["white"][:, 2].max(), 8.17, delta=0.1)
        self.assertLess(parts["timber"][:, 2].min(), 0)
        self.assertTrue(pier.legs.covers(L.SALT_DECK) and pier.clear.area < 2.9 * L.SALT_DECK.area)

    def test_steetley_pier_has_its_gap_and_legs(self):
        pier = next(k for k in L.teesside() if k.name == "steetley")
        v, f = pier.mesh()["timber"]
        x = (v[:, :2] - L.STEET.c) @ L.STEET.u
        self.assertFalse(((x > -21) & (x < -3)).any(), "the 20 m that were taken out")
        mid = v[f].mean(1)
        self.assertFalse(((mid[:, :2] - L.STEET.c) @ L.STEET.u > -21)[((mid[:, :2] - L.STEET.c) @ L.STEET.u) < -3].any(), "nothing spans it either")
        self.assertAlmostEqual(v[(x > 50) & (x < 250), 2].max(), 11.08, delta=0.05)
        self.assertLess(v[:, 2].min(), -2)
        low = v[(v[:, 2] < -2) & (x > 0) & (x < 440)]
        rows = np.unique(np.round((((low[:, :2] - L.STEET.c) @ L.STEET.u) - 2.43) / 7.66, 1) % 1)
        self.assertTrue(all(min(r, 1 - r) < 0.11 for r in rows), rows)          # where the laser saw them
        self.assertNotIn("white", pier.mesh())
        self.assertFalse(pier.legs.contains(shapely.Point(L.STEET(-12, 0, 0)[:2])))

    def test_heights_are_the_laser_points(self):
        for name, top in (("angel", 109.15), ("penshaw", 154.65), ("stmarys", 43.75), ("souter", 52.0), ("monument", 82.8), ("tyne", 62.0), ("wearmouth", 51.5), ("millennium", 50.7)):
            self.assertAlmostEqual(max(v[:, 2].max() for v, _ in self.all[name].mesh().values()), top, delta=0.8, msg=name)

    def square(self, name):
        x, y = self.all[name].clear.centroid.coords[0]
        return int(x // 320), int(y // 320)

    def test_the_castle_gate_is_open_right_through(self):
        a = self.all["castle"]
        v, f = a.mesh()["ashlar"]
        u, n = L.CASTLE_U, np.array([-L.CASTLE_U[1], L.CASTLE_U[0]])
        q = np.column_stack([(v[:, :2] - L.CASTLE) @ u, (v[:, :2] - L.CASTLE) @ n, v[:, 2]])
        for i in range(0, len(q), 8):          # every block has 8 corners: none reaches into the way through, 1.8 m over the road and 2 m wide
            lo, hi = q[i:i + 8].min(0), q[i:i + 8].max(0)
            self.assertFalse(lo[1] < 2.3 and hi[1] > 0.3 and lo[2] < 34 and hi[2] > 32 and hi[0] > -17 and lo[0] < 16, (lo, hi))
        self.assertAlmostEqual(v[:, 2].max(), 49.1)

    def test_into_a_square_and_again(self):
        i, j = self.square("angel")
        cx, cy = i * 320 + 160.0, j * 320 + 160.0
        x, z = (L.ANGEL[0] - cx) * 100, (cy - L.ANGEL[1]) * 100
        s = {"size": 32000, "trees": [round(x), round(z), 1800, 200, 900, 0, 0, 900, 200, 300], "tk": [0, 1], "g": [8900] * 65 * 65, "br": [{"k": "deck", "v": [0] * 9, "f": [0, 1, 2]}]}
        self.assertTrue(L.put(s, list(self.all.values()), cx, cy, 0.0))
        self.assertEqual(len(s["trees"]), 5 if abs(x) < 16000 else 10)
        self.assertEqual(s["tk"], [1])
        self.assertEqual([p["k"] for p in s["br"]], ["deck", "rust"])
        v = np.asarray(s["br"][1]["v"]).reshape(-1, 3)
        self.assertLessEqual(np.abs(v[:, [0, 2]]).max(), 16000)
        once = [dict(p) for p in s["br"]]
        L.put(s, list(self.all.values()), cx, cy, 0.0)
        self.assertEqual(s["br"], once)

    def test_squares_share_a_bridge_without_a_gap(self):
        a = self.all["tyne"]
        pts = np.concatenate([v[:, :2] for v, _ in a.mesh().values()])
        area = 0.0
        full = sum(_area(v, f) for v, f in a.mesh().values())
        for i in range(int(pts[:, 0].min() // 320), int(pts[:, 0].max() // 320) + 1):
            for j in range(int(pts[:, 1].min() // 320), int(pts[:, 1].max() // 320) + 1):
                s = {"size": 32000}
                L.put(s, [a], i * 320 + 160.0, j * 320 + 160.0, 0.0)
                area += sum(_area(np.asarray(p["v"], float).reshape(-1, 3) / 100, np.asarray(p["f"]).reshape(-1, 3)) for p in s.get("br", []))
        self.assertAlmostEqual(area / full, 1, delta=0.01)

    def test_far_away_nothing_changes(self):
        s = {"size": 32000, "trees": [0, 0, 500, 100, 100], "br": [{"k": "side", "v": [0] * 9, "f": [0, 1, 2]}]}
        self.assertFalse(L.put(s, list(self.all.values()), 400160.0, 500160.0, 0.0))

    def test_what_stands_under_a_bridge_stays(self):
        a = self.all["tyne"]
        c = L.TYNE
        house = lambda top: {"k": "", "v": [-300, top, -300, 300, top, -300, 300, top, 300], "f": [0, 1, 2], "w": [[-300, -300, top, 300, -300, top, 300, 300, top]], "base": 300}  # noqa: E731
        s = {"size": 32000, "b": [house(2000), house(4200)]}
        L.put(s, [a], float(c[0]), float(c[1]), 0.0)
        self.assertEqual([p["v"][1] for p in s["b"]], [2000])

    def test_a_tree_on_a_hill_counts_from_the_ground(self):
        a = self.all["tyne"]
        s = lambda: {"size": 32000, "trees": [0, 0, 600, 100, 100]}  # noqa: E731
        low, high = s(), s()
        L.put(low, [a], *map(float, L.TYNE), 0.0, np.zeros((160, 160)))
        L.put(high, [a], *map(float, L.TYNE), 0.0, np.full((160, 160), 30.0))
        self.assertEqual((len(low["trees"]), len(high["trees"])), (5, 0))

    def test_a_pier_is_no_row_of_houses(self):
        sq = lambda x0, z0, x1, z1, tall: {"k": "", "m": "brick", "t": "flat", "base": 100, "eave": 100 + tall, "v": [x0, tall, z0, x1, tall, z0, x1, tall, z1, x0, tall, z1], "f": [0, 1, 2, 0, 2, 3], "w": []}  # noqa: E731
        s = {"size": 32000, "b": [sq(-500, -500, 500, 500, 270), sq(-500, -500, 500, 500, 900), sq(5000, 0, 6000, 900, 270)], "trees": [0, 0, 600, 200, 100, 5500, 0, 600, 200, 100], "tk": [1, 0], "bush": [80, 80, 9, 120, 80, 9]}
        a = [L.Landmark("p", None, shapely.Point(), pier=shapely.box(990, 990, 1010, 1010))]
        self.assertTrue(L.put(s, a, 1000, 1000, 0.0))
        self.assertEqual([p["k"] for p in s["b"]], ["pier", "", ""])
        self.assertEqual((s["trees"], s["tk"], s["bush"]), ([5500, 0, 600, 200, 100], [0], [120, 80, 9]))
        self.assertFalse(L.put(s, a, 1000, 1000, 0.0))
        ship = {"size": 32000, "b": [{**sq(-500, -500, 500, 500, 270), "k": "ship"}]}
        self.assertFalse(L.put(ship, a, 1000, 1000, 0.0))
        self.assertEqual(ship["b"][0]["k"], "ship")

    def test_an_old_place_is_stone_and_ruins_have_no_chimneys(self):
        def house(x, k=""):
            return {"k": k, "m": "brick", "t": "flat", "base": 0, "eave": 500, "v": [x, 500, 0, x + 400, 500, 0, x + 400, 500, 400], "f": [0, 1, 2], "o": [1, 2, 3]}
        s = {"size": 32000, "b": [house(0), house(2000), house(9000), house(0, "rock")]}
        a = [L.Landmark("p", None, shapely.Point(), old=((shapely.box(1000, 990, 1010, 1001), "ruin"), (shapely.box(1000, 990, 1040, 1001), "stone")))]
        self.assertTrue(L.put(s, a, 1000, 1000, 0.0))
        self.assertEqual([p["m"] for p in s["b"]], ["ruin", "stone", "brick", "brick"])
        self.assertEqual(["o" in p for p in s["b"]], [False, True, True, True])
        self.assertFalse(L.put(s, a, 1000, 1000, 0.0))

    def test_the_staiths_leave_the_burnt_gap_and_stand_in_the_river(self):
        m = L.Mesh()
        L.staiths(m)
        v, f = m.parts()["timber"]
        gap = (v[:, 0] > 423701) & (v[:, 0] < 423738)
        self.assertLess(v[gap, 2].max(), 4.0)
        self.assertAlmostEqual(v[~gap, 2].min(), L.STAITHS_FOOT, delta=0.2)
        self.assertLess(len(f), 40000)
        a = L._staiths_area()
        self.assertGreater(shapely.contains_xy(a, v[:, 0], v[:, 1]).mean(), 0.99)


def _area(v, f):
    return float(np.linalg.norm(np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]]), axis=1).sum() / 2)


if __name__ == "__main__":
    unittest.main()
