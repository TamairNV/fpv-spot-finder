"""One level for the open sea, and beaches where the map draws high-water sea.

The ground model isn't flat under the sea: it holds whatever tide the laser flew at (-2 to +1.3 m), and far out the seabed (-43 m). So the sea
lay in slopes and steps, and a beach the laser saw dry was under water because the map's sea begins at the high-water mark. Here the sea
stands at half tide, LEVEL_M: mapped sea that lies above it and hangs on to the land is beach or rock, all the rest is flat water. The
last kilometres of the rivers rise to meet it. Everything is a function of the position, so neighbouring squares and spots agree.

Used by waterside.py, before it looks at what stands in the water. That step is for files that haven't been through it: jetties and
boats it has made keep the height they were made at."""
from __future__ import annotations

import numpy as np
import shapely
from scipy import ndimage

LEVEL_M = 0.7          # above sea level (OD). Sea the laser saw at a higher tide is told by its flatness (surface)
ROCK_M = 1.6           # what stands alone in the sea has to be this high to be a rock and not a wave or another tide
FULL_M, REACH_M = 800.0, 3000.0     # rivers: raised all the way this near the sea, not at all from there on, in between by a share
UNDER_M = 0.12         # the page draws water this far above the ground it finds under it (waterarrays.js)
RES = 5.0
FLAT_WIDE, FLAT_M, FLAT_CELLS = 11, 0.4, 1200          # the sea's surface: this level (m) over so many cells of 5 m, at least 3 ha of it
TOP_M, BESIDE_M = 3.0, 150.0          # no tide lies higher; this far from it what's as low is water too


SHALLOWS_M = 250.0   # land the map has, lower than the tide and joined to the sea: this far from the mapped sea at most


def surface(z: np.ndarray, sea: np.ndarray) -> np.ndarray:
    """Where the ground model holds the sea's own surface, whatever the tide: level over FLAT_WIDE cells and over a good area, which no beach is;
    and what lies as low as that next to it, up to the waterline of that day."""
    n = ndimage.uniform_filter(sea.astype("float32"), 3)
    even = np.where(sea, ndimage.uniform_filter(np.where(sea, z, 0).astype("float32"), 3) / np.maximum(n, 0.01), 0)          # without the waves
    top = ndimage.maximum_filter(np.where(sea, even, -99), FLAT_WIDE)
    low = ndimage.minimum_filter(np.where(sea, even, 99), FLAT_WIDE)
    core = sea & (top - low < FLAT_M) & (z < TOP_M) & (ndimage.uniform_filter(sea.astype("float32"), FLAT_WIDE) > 0.6)
    lab, k = ndimage.label(core)
    if not k:
        return core
    core = (np.bincount(lab.ravel()) >= FLAT_CELLS)[lab] & core
    if not core.any():
        return core
    away, (i, j) = ndimage.distance_transform_edt(~core, return_indices=True)
    return core | (sea & (away * RES < BESIDE_M) & (z < even[i, j] + 0.25))


SWELL_WIDE, SWELL_FLAT_M, SWELL_ROUGH_M, SWELL_CELLS, SWELL_BESIDE_M = 31, 0.35, 0.20, 8000, 400.0          # cells of 5 m; 8,000 are 20 ha
SCRAP_M2, SCRAP_TOP_M, SCRAP_OFF_M, CREST_M = 10_000, 4.5, 250.0, 0.3


def swell(z: np.ndarray, sea: np.ndarray) -> np.ndarray:
    """The same for a sea with waves on it, flown at high tide (Redcar, Saltburn: 2 m up and 2 m of swell). A beach goes on sloping when it is averaged
    over 150 m, the sea is level then; and flat sands, which are too, have no waves."""
    if not (sea & (z >= LEVEL_M)).any():
        return np.zeros_like(sea)
    def mean(v, w, share):
        return np.where(sea, ndimage.uniform_filter(np.where(sea, v, 0).astype("float32"), w) / np.maximum(share, 0.01), 0)
    part = ndimage.uniform_filter(sea.astype("float32"), SWELL_WIDE)
    level = mean(z, SWELL_WIDE, part)
    even = ndimage.maximum_filter(np.where(sea, level, -99), SWELL_WIDE) - ndimage.minimum_filter(np.where(sea, level, 99), SWELL_WIDE) < SWELL_FLAT_M
    rough = np.sqrt(mean((z - level) ** 2, SWELL_WIDE, part))
    core = sea & even & (rough > SWELL_ROUGH_M) & (level < TOP_M) & (part > 0.6)
    lab, k = ndimage.label(core)
    core = (np.bincount(lab.ravel()) >= SWELL_CELLS)[lab] & core
    if not core.any():
        return core
    # and on from there to that day's waterline and to the edge of what was flown: nowhere higher than the waves go
    away, (i, j) = ndimage.distance_transform_edt(~core, return_indices=True)
    near = mean(z, 9, ndimage.uniform_filter(sea.astype("float32"), 9))
    got = core | (sea & (away * RES < SWELL_BESIDE_M) & (near < level[i, j] + 2 * rough[i, j]))
    # scraps at the corners of what was flown, a breaking wave: small, low, and nowhere near the land. A rock is higher or nearer
    lab, k = ndimage.label(sea & ~got & (z >= LEVEL_M), np.ones((3, 3), bool))
    if k:
        n = np.arange(k + 1)
        scrap = (np.bincount(lab.ravel()) * RES * RES < SCRAP_M2) & (ndimage.maximum(z, lab, n) < SCRAP_TOP_M) & (ndimage.minimum(ndimage.distance_transform_edt(sea), lab, n) * RES > SCRAP_OFF_M) & (ndimage.minimum(away, lab, n) * RES < SWELL_BESIDE_M)
        scrap[0] = False
        got |= scrap[lab]
    return got & (z < level[i, j] + CREST_M + 3 * rough[i, j])          # a breakwater, a rock: higher than any wave


def shallows(z: np.ndarray, sea: np.ndarray, other: np.ndarray) -> np.ndarray:
    """The map's sea can start 150 m out in a bay (Blast Beach). Land as low as this that is joined to the sea is under it at half tide.
    Not far, and never past a bank: the Fens lie lower than the sea."""
    if not sea.any():
        return sea.copy()
    low = ~sea & ~other & (z < LEVEL_M - 0.2) & (ndimage.distance_transform_edt(~sea) * RES < SHALLOWS_M)
    lab, _ = ndimage.label(low)
    on = np.unique(lab[ndimage.binary_dilation(sea) & low])
    return np.isin(lab, on[on > 0])


class Tide:
    def __init__(self, sea, rivers, z: np.ndarray, bbox, inland=None):
        """sea, rivers, inland (all other water): BNG geometries; z: the region's 5 m ground (Heights.z), row 0 north"""
        from rasterio.features import rasterize
        from rasterio.transform import from_origin

        def grid(g):
            t = from_origin(bbox[0], bbox[3], RES, RES)
            return np.zeros(z.shape, bool) if g is None or g.is_empty else rasterize([(g, 1)], out_shape=z.shape, transform=t).astype(bool)
        self.x0, self.y1 = bbox[0], bbox[3]
        self.sea = grid(sea)
        self.any = bool(self.sea.any())
        if not self.any:
            return
        self.river = grid(rivers) & ~self.sea
        other = grid(inland)
        self.more = shallows(z, self.sea, self.river | other)
        self.sea |= self.more
        self.more = ndimage.binary_dilation(self.more, structure=np.ones((3, 3), bool), iterations=2)
        z = np.where(surface(z, self.sea) | swell(z, self.sea), np.minimum(z, LEVEL_M - 0.5), z)          # flown at a higher tide: water all the same
        high = self.sea & (z >= LEVEL_M)
        lab, n = ndimage.label(high)
        on = np.zeros(n + 1, bool)
        on[np.unique(lab[ndimage.binary_dilation(~self.sea, iterations=2) & high])] = True
        on[0] = False
        dry = on[lab] | (self.sea & (z >= ROCK_M))
        # the 5 m cells and the 2 m ones of a square don't end in the same place: what the finer ones have as water just outside is sea too
        self.wide = self.sea | (ndimage.binary_dilation(self.sea, structure=np.ones((3, 3), bool), iterations=2) & ~self.river & ~other)
        # corners of dry land that hold the low tide next door: not below the sea
        flat = self.sea & ~dry
        self.by = ndimage.binary_dilation(flat, structure=np.ones((3, 3), bool)) & ~flat & ~self.river & ~other
        # heights with the sea's own surface out of the way: under the level wherever it's wet
        self.z = np.where(self.sea & ~dry, np.minimum(z, LEVEL_M - 0.5), z).astype("float32")
        self.off = ndimage.distance_transform_edt(~self.sea[::8, ::8]).astype("float32") * RES * 8

    def _rc(self, x, y, res):
        return [(self.y1 - np.asarray(y, dtype="float64")) / res - 0.5, (np.asarray(x, dtype="float64") - self.x0) / res - 0.5]

    def _is(self, mask, x, y):
        r, c = (np.clip(np.floor((np.asarray(v)) / RES).astype(int), 0, n - 1) for v, n in ((self.y1 - np.asarray(y), mask.shape[0]), (np.asarray(x) - self.x0, mask.shape[1])))
        return mask[r, c]

    def raised(self, x, y, h):
        """The bed of a tidal river at x, y, whose surface was seen at h."""
        d = ndimage.map_coordinates(self.off, self._rc(x, y, RES * 8), order=1, mode="nearest")
        return h + np.maximum(0, LEVEL_M - UNDER_M - h) * np.clip((REACH_M - d) / (REACH_M - FULL_M), 0, 1)

    def near(self, x, y) -> bool:
        return self.any and self.off[tuple(int(np.clip(v, 0, n - 1)) for v, n in zip(np.ravel(self._rc(x, y, RES * 8)), self.off.shape))] < REACH_M + 400

    def at(self, x, y):
        """-> sea (mapped), dry (sea by the map, beach or rock in truth), river, and the ground's height there"""
        h = ndimage.map_coordinates(self.z, self._rc(x, y, RES), order=1, mode="nearest")
        sea = self._is(self.wide, x, y)
        return sea, sea & (h >= LEVEL_M), self._is(self.river, x, y), h


def cells(frame, n: int):
    """BNG of the middles of n x n cells, row 0 north"""
    v = (np.arange(n) + 0.5) * frame.size_m / n - frame.half
    x, z = np.meshgrid(v, v)
    return frame.to_bng(x, z)


def square(scene: dict, frame, tide: Tide, wet: np.ndarray) -> np.ndarray:
    """A world square: raises `g` under the sea to its level. Returns the water without what is beach."""
    x, y = cells(frame, len(wet))
    sea, dry, _, _ = tide.at(x, y)
    n = int(np.sqrt(len(scene["g"])))
    v = np.linspace(-frame.half, frame.half, n)
    gx, gy = frame.to_bng(*np.meshgrid(v, v))
    _, _, r, h = tide.at(gx, gy)
    g = np.asarray(scene["g"], dtype="float64").reshape(n, n) / 100
    flat = tide._is(tide.sea, gx, gy) & (h < LEVEL_M)
    g = np.where(flat, LEVEL_M - UNDER_M, np.where(r, tide.raised(gx, gy, g), g))
    g = np.where(tide._is(tide.by, gx, gy) & ~flat & ~r, np.maximum(g, LEVEL_M - UNDER_M), g)
    scene["g"] = np.round(g * 100).astype("int64").ravel().tolist()
    return (wet | (tide._is(tide.more, x, y) & sea)) & ~(sea & dry)


def spot(scene: dict, frame, tide: Tide, wet: np.ndarray, runs) -> np.ndarray:
    """A spot's own model, whose ground is in its preview: `tide` = [[level in cm, row, first, count, ...], ...] and `dry` = runs of
    cells the preview has as water. Also puts the level into frame.ground, for what stands in the water."""
    x, y = cells(frame, len(wet))
    sea, dry, river, h = tide.at(x, y)
    out = (wet | (tide._is(tide.more, x, y) & sea)) & ~(sea & dry)
    flat, up = out & sea, out & river & ~sea
    got = []
    bed = tide.raised(x, y, h)
    up &= bed > h + 0.05
    for m, level in ((flat, LEVEL_M), (up, float(np.median(bed[up])) + UNDER_M if up.any() else 0)):
        if m.any():
            got.append([int(round((level - frame.ground_min) * 100)), *runs(m)])
            frame.ground[m] = level - UNDER_M - frame.ground_min
    if got:
        scene["tide"] = got
    off = (sea & dry) & (wet | (frame.cls == 1))
    if off.any():
        scene["dry"] = runs(off)
    return out


def basin(scene: dict, frame, m: np.ndarray, level: float, runs, area, spot_: bool) -> None:
    """A dock at a height of its own, m: its cells, area: in BNG. The bed goes where the page finds the water's level from (see square, spot)"""
    if spot_:
        if not m.any():
            return
        scene.setdefault("tide", []).append([int(round((level - frame.ground_min) * 100)), *runs(m)])
        frame.ground[m] = level - UNDER_M - frame.ground_min
        return
    n = int(np.sqrt(len(scene["g"])))
    v = np.linspace(-frame.half, frame.half, n)
    x, y = frame.to_bng(*np.meshgrid(v, v))          # by position, so that squares side by side agree on the points they share
    g = np.asarray(scene["g"], dtype="int64").reshape(n, n)
    scene["g"] = np.where(shapely.contains_xy(area, x, y), round((level - UNDER_M) * 100), g).ravel().tolist()


def lone(m: np.ndarray, z: np.ndarray) -> np.ndarray:
    """One low point 80 m from the next with water nearly all round it is a pier or a rock: as a hill it would be a slab of 160 m in the sea."""
    near = ndimage.convolve(m.astype("int8"), np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], "int8"), mode="constant")
    return m | ((near >= 6) & (z < 12))


def far(folder, tide: Tide) -> int:
    """The hills to the horizon (far.png, world.write_far): the sea in them lies a little under the squares' water, not on the seabed."""
    import json

    from PIL import Image
    f = json.loads((folder / "index.json").read_text()).get("far")
    if not f or not tide.any:
        return 0
    p = folder / f["file"]
    a = np.asarray(Image.open(p).convert("RGB")).astype("int64")
    z = (a[..., 0] * 256 + a[..., 1]) / 10 + f["min"]
    x, y = np.meshgrid(f["x0"] + np.arange(f["w"]) * f["step"], f["y1"] - np.arange(f["h"]) * f["step"])
    sea, dry, _, _ = tide.at(x, y)
    m = lone(sea & ~dry, z)
    v = np.where(m, max(0, round((LEVEL_M - 1.0 - f["min"]) * 10)), a[..., 0] * 256 + a[..., 1])
    if np.allclose(z[m], LEVEL_M - 1.0, atol=0.06):
        return 0
    tmp = p.with_name(f".{p.name}.tmp")          # never in place: folders share their files
    Image.fromarray(np.stack([v >> 8, v & 255, np.zeros_like(v)], -1).astype("uint8"), "RGB").save(tmp, format="PNG", optimize=True)
    tmp.replace(p)
    return int(m.sum())
