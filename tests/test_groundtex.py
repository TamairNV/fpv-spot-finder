import unittest

import numpy as np

from spotfinder import groundtex as G
from spotfinder.scene_frame import Frame


def field(cls, bright, gain=lambda x: 1.0, n=60_000, seed=1):
    """Random ground points over a preview's square: BNG x, y, intensity from bright(local x, local z)."""
    rng = np.random.default_rng(seed)
    size = cls.shape[0] * 2.0
    fr = Frame(1000.0, 2000.0, size, 2.0, 0.0, np.zeros(cls.shape), np.zeros(cls.shape), cls)
    lx, lz = rng.uniform(0, size, n), rng.uniform(0, size, n)
    v = np.array([bright(a, b) for a, b in zip(lx, lz)]) * rng.normal(1, 0.08, n)
    return fr, lx, lx - fr.half + fr.cx, fr.cy - (lz - fr.half), v


def road_cls(n=60):
    c = np.zeros((n, n), "uint8")
    c[:, 28:32] = G.ROAD          # x 56 to 64 m, north to south
    return c


class GroundTexture(unittest.TestCase):
    def test_road_edge_follows_the_laser_not_the_map(self):
        fr, _, x, y, v = field(road_cls(), lambda a, b: 40 if 58 <= a <= 66 else 200)   # really 2 m further east
        rgb = G.texture(fr, x, y, v, np.zeros(len(x))).astype(int)
        px = lambda m: int((m - 1) / G.RES)
        green = lambda m: np.median(rgb[40:-40, px(m), 1] - rgb[40:-40, px(m), 2])   # grass has far more green than blue
        self.assertLess(abs(green(65)), 15)
        self.assertGreater(green(56.5), 40)
        self.assertGreater(green(70), 40)

    def test_lane_marking_is_painted_and_a_dot_is_not(self):
        def b(a, z):
            if 59.5 <= a <= 60.3 or (62 <= a <= 62.8 and 60 <= z <= 61): return 160
            return 40 if 56 <= a <= 64 else 200
        fr, _, x, y, v = field(road_cls(), b, n=200_000)
        rgb = G.texture(fr, x, y, v, np.zeros(len(x))).astype(int).mean(-1)
        line, dot = rgb[60:-60, int(58.9 / G.RES)], rgb[int(59.5 / G.RES), int(61.4 / G.RES)]
        self.assertGreater(np.median(line), dot + 30)

    def test_strips_with_other_scales_leave_no_seam(self):
        cls = np.zeros((60, 60), "uint8"); cls[28:32] = G.ROAD
        fr, lx, x, y, v = field(cls, lambda a, z: 50 if 56 <= z <= 64 else 200, n=90_000)
        rng = np.random.default_rng(2)
        strip = np.where(lx < 50, 0, np.where(lx > 70, 1, rng.integers(0, 2, len(lx))))
        rgb = G.texture(fr, x, y, np.where(strip == 1, v * 3, v), strip).astype(int)
        self.assertLess(np.abs(rgb[20:80, 20:80].mean((0, 1)) - rgb[20:80, -80:-20].mean((0, 1))).max(), 6)

    def test_surveys_that_only_meet_along_a_line_leave_no_seam(self):
        cls = np.zeros((60, 60), "uint8"); cls[28:32] = G.ROAD
        fr, lx, x, y, v = field(cls, lambda a, z: 50 if 56 <= z <= 64 else 200, n=90_000)
        strip = (lx > 60).astype(int) * 100_000
        rgb = G.texture(fr, x, y, np.where(strip > 0, v * 4, v), strip).astype(int)
        self.assertLess(np.abs(rgb[20:80, 20:100].mean((0, 1)) - rgb[20:80, -100:-20].mean((0, 1))).max(), 6)

    def test_nothing_is_painted_without_usable_brightness(self):
        fr, _, x, y, v = field(road_cls(), lambda a, b: 100)          # tarmac and grass look the same
        self.assertIsNone(G.texture(fr, x, y, v, np.zeros(len(x))))
        self.assertIsNone(G.texture(fr, x, y, v * 0, np.zeros(len(x))))
        self.assertIsNone(G.texture(fr, x[:500], y[:500], v[:500], np.zeros(500)))

    def test_picture_covers_cell_centres_north_up(self):
        fr, _, x, y, v = field(np.zeros((60, 60), "uint8"), lambda a, z: 60 if z < 40 else 200)
        rgb = G.texture(fr, x, y, v, np.zeros(len(x)))
        self.assertEqual(rgb.shape, (236, 236, 3))                    # 120 m less one 2 m cell
        self.assertLess(rgb[:60].mean(), rgb[-60:].mean() - 10)


if __name__ == "__main__":
    unittest.main()
