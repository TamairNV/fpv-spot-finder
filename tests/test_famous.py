import unittest

from spotfinder.famous import choose, tags, worth


class Famous(unittest.TestCase):
    def test_what_counts(self):
        self.assertGreater(worth({"name": "Durham Cathedral", "building": "cathedral"}, 8000)[0], worth({"name": "Raby Castle", "historic": "castle", "building": "yes"}, 3000)[0])
        self.assertGreater(worth({"name": "Raby Castle", "historic": "castle", "building": "yes"}, 3000)[0], worth({"name": "Victoria Park", "leisure": "stadium"}, 9000)[0])
        for t in ({"name": "Castle Court"}, {"historic": "castle"}, {"name": "Castle School", "historic": "castle"}, {"name": "High Street", "highway": "primary"}):
            self.assertEqual(worth(t, 5000)[0], 0)

    def test_choice(self):
        found = [(6, "bridge", "A Viaduct", 1000, 1000), (6.5, "bridge", "The A Viaduct", 1400, 1000), (9, "castle", "B Castle", 1010, 1020), (10, "cathedral", "Far Cathedral", 9000, 9000), (3, "ground", "Ground", 700, 700)]
        got = choose(found, {(3, 3), (4, 3), (2, 2)})
        self.assertEqual([g[0] for g in got], ["B Castle", "The A Viaduct", "Ground"])
        self.assertEqual(len(choose(found, {(3, 3), (4, 3), (2, 2)}, 1)), 1)

    def test_variety(self):
        found = [(9 - i / 10, "cathedral", f"C{i}", 400 + 200 * i, 400) for i in range(6)] + [(4, "sight", "Wheel", 400, 900)]
        self.assertEqual([g[0] for g in choose(found, {(i, j) for i in range(9) for j in range(9)}, 5)], ["C0", "C1", "C2", "C3", "Wheel"])

    def test_tags(self):
        self.assertEqual(tags("[('name', 'X'), ('historic', 'castle')]"), {"name": "X", "historic": "castle"})
        self.assertEqual(tags([("a", 1)]), {"a": "1"})


if __name__ == "__main__":
    unittest.main()
