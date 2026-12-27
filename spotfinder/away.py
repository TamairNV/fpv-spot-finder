"""What stands further away than the simulator's squares reach (over 1.1 km): every building as one box with a ridge, trees as clumps.

One small file for four by four squares, `d<I>_<J>.bin` beside them (I = floor(tx / 4)), and `away` in index.json. Little-endian:
  8 x uint32: buildings, how many of them come first and show from afar, clumps of 10 m, clumps of 22 m, strips of water, points, corners of
      triangles, ends of lines
  buildings, 12 bytes each: int16 x, z (0.1 m from the block's middle), uint16 height of the eaves (0.1 m),
      uint8 half length, half width (0.5 m), angle (0..255 = half a turn), ridge over the eaves (0.1 m), material (MATERIALS), kind of roof (0 flat, 1 ridge)
  clumps, 8 bytes each: int16 x, z, uint8 height (0.25 m), radius (0.1 m), 2 spare
  water, 4 bytes each: uint8 row, column (from the north-west, cells of 10 m), how many cells long (4 at most), 1 spare
  points, 8 bytes each: int16 x, z, height ABOVE THE SEA (0.1 m), uint8 which of LOOKS, uint8 its square (0..15, rows from the south-west)
  then uint32 for every corner of a triangle, and for both ends of every line: which point. Bridges, landmarks, tanks, pylons and big power lines
Colours come from the satellite picture, streamed as ever; heights above the ground only, the page has the ground.

python -m spotfinder.away <region> <world dir>      (the very last step: it reads the finished squares, and can be run again)"""
import argparse
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
import shapely
import shapely.affinity

SIDE, TILE, VERSION = 4, 320, 5          # VERSION: of the file's layout, which the page checks (sim/atlas.js)
MATERIALS = ["brick", "stone", "render", "concrete", "metal", "glass", "ruin"]
SMALL_M2, LOW_M, FAR_M2, FAR_M = 28.0, 2.6, 90.0, 11.0
NEAR_CELL, FAR_CELL = 10.0, 22.0
SKIP = {"jetty", "boat", "pier"}
BUILDING = np.dtype([("x", "<i2"), ("z", "<i2"), ("eave", "<u2"), ("l", "u1"), ("w", "u1"), ("turn", "u1"), ("rise", "u1"), ("m", "u1"), ("roof", "u1")])
WET_CELL, STRIP = 10, 4
# what each kind of part is drawn in (LOOKS in web/src/sim/away.js, the same order), and how coarse it may get (metres; 0: as it is)
LOOKS = ["deck", "side", "stone", "cover", "pier", "canopy", "steel", "green", "blue", "white", "red", "rust", "ashlar", "timber", "granite", "shell", "tank", "tin", "vat", "concrete", "pylon", "wire"]
COARSE = {"deck": 3.0, "side": 3.0, "stone": 2.5, "cover": 3.0, "canopy": 2.5}
LONG_M, TANK_M, PYLON_M, SLACK_M = 22.0, 5.0, 14.0, 0.7
POINT = np.dtype([("x", "<i2"), ("z", "<i2"), ("y", "<i2"), ("look", "u1"), ("square", "u1")])
CLUMP = np.dtype([("x", "<i2"), ("z", "<i2"), ("h", "u1"), ("r", "u1"), ("spare", "<u2")])


def box(poly) -> tuple[float, float, float, float, float]:
    """(x, z, half length, half width, angle) of the smallest box round it"""
    q = shapely.get_coordinates(shapely.oriented_envelope(poly))
    if len(q) < 4:
        return 0.0, 0.0, 0.0, 0.0, 0.0
    a, b = q[1] - q[0], q[2] - q[1]
    if np.hypot(*a) < np.hypot(*b):
        a, b = b, a
    x, z = q[:4].mean(axis=0)
    return x, z, np.hypot(*a) / 2, np.hypot(*b) / 2, float(np.arctan2(a[1], a[0]) % np.pi)


def boxes(poly, depth: int = 3):
    """An L or a U is several boxes: cut across its length while it fills less than three quarters of one"""
    x, z, l, w, turn = b = box(poly)
    if depth == 0 or l < 5 or poly.area > 0.74 * 4 * l * w:
        return [(b, poly.area)] if l > 0 else []
    c, s = np.cos(turn), np.sin(turn)
    out = []
    for side in (-1, 1):
        half = shapely.affinity.translate(shapely.affinity.rotate(shapely.box(0 if side > 0 else -2 * l, -2 * w, 2 * l if side > 0 else 0, 2 * w), turn, origin=(0, 0), use_radians=True), x, z)
        for p in shapely.get_parts(poly.intersection(half)):
            if p.geom_type == "Polygon" and p.area > 6:
                out += boxes(p, depth - 1)
    return out


def buildings(parts: list, dx: float, dz: float) -> list[tuple]:
    out = []
    for p in parts:
        base, eave, ridge = p["base"] / 100, p["eave"] / 100, p["ridge"] / 100
        if p.get("k") in SKIP or ridge - base < LOW_M or not p.get("w"):
            continue
        ring = np.asarray(p["w"][0], float).reshape(-1, 3)[:, :2] / 100
        if len(ring) < 3:
            continue
        poly = shapely.Polygon(ring)
        if not poly.is_valid:
            poly = max(shapely.get_parts(poly.buffer(0)), key=lambda q: q.area, default=None)
        if poly is None or poly.is_empty or poly.area < SMALL_M2:
            continue
        v = np.asarray(p["v"], float)[1::3] / 100
        pitched = p["t"] in ("gable", "hip") or (p["t"] == "complex" and ridge - eave < 5 and len(v) > 3 and poly.area < 400)
        top = eave if pitched else (float(np.median(v)) if len(v) else ridge)
        for (x, z, l, w, turn), area in boxes(poly):
            if area < SMALL_M2 * 0.6:
                continue
            k = min(1.0, area / max(1e-6, 4 * l * w)) ** 0.5
            rise = min(25.0, max(0.0, ridge - top)) if pitched else 0.0
            out.append((x + dx, z + dz, max(0.5, top - base), min(127, l * k), min(127, w * k), turn, rise, MATERIALS.index(p["m"]) if p.get("m") in MATERIALS else 0, int(pitched), area))
    return out


def clumps(t: np.ndarray, cell: float, least_m2: float) -> np.ndarray:
    """t: n x 4, x, z, height, radius. One for every cell with enough crown in it"""
    none = np.zeros(0, CLUMP)
    if not len(t):
        return none
    k = np.floor(t[:, 0] / cell).astype(int) * 100_000 + np.floor(t[:, 1] / cell).astype(int)
    _, k = np.unique(k, return_inverse=True)
    n, area = k.max() + 1, t[:, 3] ** 2
    a = np.bincount(k, area, n)
    mean = lambda v: np.bincount(k, v * area, n) / a
    top = np.zeros(n)
    np.maximum.at(top, k, t[:, 2])
    h, r = 0.5 * top + 0.5 * mean(t[:, 2]), np.sqrt(a)
    x, z = mean(t[:, 0]), mean(t[:, 1])
    keep = (np.pi * a >= least_m2) & (h > 3.5)
    out = np.zeros(int(keep.sum()), CLUMP)
    out["x"], out["z"] = np.round(x[keep] * 10), np.round(z[keep] * 10)
    out["h"], out["r"] = np.clip(np.round(h[keep] * 4), 1, 255), np.clip(np.round(np.minimum(r[keep], cell * 0.72) * 10), 1, 255)
    return out


def strips(water: list, col: int, row: int) -> list[tuple[int, int, int, int]]:
    """A square's water (runs on its 2 m grid) as strips of 10 m cells that are mostly wet. col, row: the square's first cell in the block"""
    if not water:
        return []
    n, k = TILE // 2, WET_CELL // 2
    m = np.zeros((n, n))
    for r, c, w in np.reshape(water, (-1, 3)):
        m[r, c:c + w] = 1
    wet, out = m.reshape(n // k, k, n // k, k).mean(axis=(1, 3)) >= 0.5, []
    for r in range(len(wet)):
        c = 0
        while c < len(wet):
            if not wet[r, c]:
                c += 1
                continue
            e = c
            while e < len(wet) and e - c < STRIP and wet[r, e]:
                e += 1
            out.append((row + r, col + c, e - c, 0))
            c = e
    return out


def coarser(v: np.ndarray, f: np.ndarray, cell: float) -> tuple[np.ndarray, np.ndarray]:
    """Points of a cell fall together (heights in cells a third as high); triangles that vanish by it, or lie twice in one place, go"""
    if cell > 0:
        _, k = np.unique(np.floor(v / [cell, cell / 3, cell]).astype(int), axis=0, return_inverse=True)
        k = k.ravel()
        n = np.bincount(k)
        v, f = np.stack([np.bincount(k, v[:, i]) / n for i in range(3)], 1), k[f]
        f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
        if len(f):
            f = f[np.unique(np.sort(f, axis=1), axis=0, return_index=True)[1]]
    used, f = np.unique(f, return_inverse=True)
    return v[used], f.reshape(-1, 3)


def drum(row: list) -> tuple[np.ndarray, np.ndarray] | None:
    """A tank or a cooling tower (spotfinder/tanks.py) as rings of ten"""
    kind, x, z, r, base, eave, top = [q / 100 if i else q for i, q in enumerate(row[:7])]
    if kind > 2 or r < TANK_M or not (-TILE / 2 <= x < TILE / 2 and -TILE / 2 <= z < TILE / 2):          # it's in every square near it
        return None
    rings = [(r, base - 3), (r, eave), (0.01, top if kind == 0 else eave)]
    if kind == 2:
        q = np.reshape(row[9:], (-1, 2)) / 100
        rings = [(r, base - 3), *[tuple(p) for p in q[::2]], tuple(q[-1])]
    n, a = 10, np.arange(10) / 10 * 2 * np.pi
    v = np.concatenate([np.column_stack([x + np.cos(a) * w, np.full(n, y), z + np.sin(a) * w]) for w, y in rings])
    f = [t for i in range(len(rings) - 1) for j in range(n) for t in ((i * n + j, i * n + n + j, i * n + (j + 1) % n), (i * n + (j + 1) % n, i * n + n + j, i * n + n + (j + 1) % n))]
    return v, np.array(f)


def pylon(t: dict) -> list[tuple]:
    """Its lines, in metres in its square: four legs that meet in a slim body, bracing, arms"""
    x, z, y, h, c, s = t["x"] / 100, t["z"] / 100, t["y"] / 100, t["h"] / 100, np.cos(t["a"]), np.sin(t["a"])
    p = lambda along, across, up: (x + c * along - s * across, y + up, z + s * along + c * across)
    rings = [(-0.02, 0.084), (0.26, 0.051), (0.54, 0.026), (0.97, 0.012)]
    out = []
    for i, j in ((1, 1), (1, -1), (-1, 1), (-1, -1)):
        for (a, w), (b, u) in zip(rings, rings[1:]):
            out.append((p(i * w * h, j * w * h, a * h), p(i * u * h, j * u * h, b * h)))
            out.append((p(i * w * h, j * w * h, a * h), p(-i * u * h, j * u * h, b * h)))
    for up, half in t.get("arms") or []:
        up, half = min(0.98 * h, up / 100 + 0.055 * h), half / 100
        out += [(p(0, -half, up), p(0, half, up)), (p(0, -half, up), p(0, 0, up + 0.03 * h)), (p(0, half, up), p(0, 0, up + 0.03 * h))]
    return out


def slack(p: np.ndarray) -> np.ndarray:
    """A cable with as few points as it can have and still hang like that"""
    if len(p) < 3:
        return p
    t = np.linspace(0, 1, len(p))[:, None]
    d = np.linalg.norm(p[0] + (p[-1] - p[0]) * t - p, axis=1)
    k = int(d.argmax())
    return p[[0, -1]] if d[k] < SLACK_M else np.concatenate([slack(p[:k + 1])[:-1], slack(p[k:])])


def solids(s: dict) -> tuple[list, list]:
    """[(points x, y, z in metres in the square, triangles, look)], [((x, y, z), (x, y, z), look)]"""
    out, lines = [], []
    for p in s.get("br") or []:
        if p["k"] not in LOOKS or not p.get("f"):
            continue
        v, f = np.asarray(p["v"], float).reshape(-1, 3) / 100, np.asarray(p["f"], int).reshape(-1, 3)
        if p["k"] in COARSE and np.ptp(v[:, [0, 2]], axis=0).max() < LONG_M:
            continue          # a footbridge, a canopy
        v, f = coarser(v, f, COARSE.get(p["k"], 0))
        if len(f):
            out.append((v, f, LOOKS.index(p["k"])))
    for row in s.get("tn") or []:
        if d := drum(row):
            out.append((*d, LOOKS.index("concrete" if row[0] == 2 else ["tank", "tin", "vat", "tank"][row[8] & 3])))
    power = s.get("power") or {}
    for t in power.get("towers") or []:
        if t["k"] == "tower" and t["h"] >= PYLON_M * 100:
            lines += [(a, b, LOOKS.index("pylon")) for a, b in pylon(t)]
    for c in power.get("cables") or []:
        if c["k"] == "line":
            q = slack(np.asarray(c["p"], float).reshape(-1, 3) / 100)
            lines += [(a, b, LOOKS.index("wire")) for a, b in zip(q, q[1:])]
    return out, lines


def points(xyz: np.ndarray, dx: float, dz: float, look: int, square: int) -> np.ndarray:
    p = np.zeros(len(xyz), POINT)
    p["x"], p["z"], p["y"] = np.round((xyz[:, 0] + dx) * 10), np.round((xyz[:, 2] + dz) * 10), np.round(xyz[:, 1] * 10)
    p["look"], p["square"] = look, square
    return p


def block(squares: list[tuple[int, int, dict]], bx: int, by: int) -> bytes:
    """squares: (tx, ty, the file) of the ones in it"""
    houses, trees, water, per = [], [], [], TILE // WET_CELL
    dots, tris, ends, count = [], [], [], 0
    for tx, ty, s in squares:
        dx, dz = (tx + 0.5 - (bx + 0.5) * SIDE) * TILE, -(ty + 0.5 - (by + 0.5) * SIDE) * TILE
        water += strips(s.get("water") or [], (tx - bx * SIDE) * per, (by * SIDE + SIDE - 1 - ty) * per)
        shapes, lines = solids(s)
        q = (ty - by * SIDE) * SIDE + tx - bx * SIDE
        for v, f, look in shapes:
            dots.append(points(v, dx, dz, look, q))
            tris.append(f.ravel() + count)
            count += len(v)
        for look in {k for *_, k in lines}:
            v = np.array([p for a, b, k in lines if k == look for p in (a, b)], float)
            dots.append(points(v, dx, dz, look, q))
            ends.append(np.arange(len(v)) + count)
            count += len(v)
        houses += buildings(s.get("b") or [], dx, dz)
        t = np.asarray(s.get("trees") or [], float).reshape(-1, 5)
        if len(t):
            trees.append(np.column_stack([t[:, 0] / 100 + dx, t[:, 1] / 100 + dz, t[:, 2] / 100, t[:, 3] / 100]))
    q = np.array(houses, float).reshape(-1, 10)
    big = (q[:, 9] >= FAR_M2) | (q[:, 2] + q[:, 6] >= FAR_M)
    q = q[np.lexsort((-q[:, 9], ~big))]
    b = np.zeros(len(q), BUILDING)
    b["x"], b["z"], b["eave"] = np.round(q[:, 0] * 10), np.round(q[:, 1] * 10), np.round(q[:, 2] * 10)
    b["l"], b["w"] = np.clip(np.round(q[:, 3] * 2), 1, 255), np.clip(np.round(q[:, 4] * 2), 1, 255)
    b["turn"], b["rise"], b["m"], b["roof"] = np.round(q[:, 5] / np.pi * 255), np.round(q[:, 6] * 10), q[:, 7], q[:, 8]
    t = np.concatenate(trees) if trees else np.zeros((0, 4))
    near, far = clumps(t, NEAR_CELL, 7.0), clumps(t, FAR_CELL, 30.0)
    return np.array([len(b), int(big.sum()), len(near), len(far), len(water), count, sum(map(len, tris)), sum(map(len, ends))], "<u4").tobytes() + b.tobytes() + near.tobytes() + far.tobytes() + np.array(water, "u1").tobytes() + b"".join(d.tobytes() for d in dots) + b"".join(np.asarray(t, "<u4").tobytes() for t in [*tris, *ends])


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    a = ap.parse_args(argv)
    groups, total = defaultdict(list), [0] * 9
    for f in a.dir.glob("*_*.json"):
        if m := re.fullmatch(r"(\d+)_(\d+)", f.stem):
            groups[int(m[1]) // SIDE, int(m[2]) // SIDE].append((int(m[1]), int(m[2]), f))
    for old in a.dir.glob("d*_*.bin"):
        if m := re.fullmatch(r"d(\d+)_(\d+)", old.stem):
            if (int(m[1]), int(m[2])) not in groups:
                old.unlink()
    for (bx, by), files in sorted(groups.items()):
        data = block([(x, y, json.loads(f.read_text())) for x, y, f in sorted(files)], bx, by)
        out = a.dir / f"d{bx}_{by}.bin"
        tmp = out.with_name("." + out.name)          # a new file: the old one may be hard-linked elsewhere
        tmp.write_bytes(data)
        tmp.replace(out)
        for i, n in enumerate(np.frombuffer(data[:32], "<u4")):
            total[i] += int(n)
        total[8] += len(data)
    f = a.dir / "index.json"
    index = json.loads(f.read_text())
    index["away"] = VERSION
    tmp = f.with_name(".index.tmp")
    tmp.write_text(json.dumps(index, separators=(",", ":")))
    tmp.replace(f)
    print(f"{len(groups)} blocks, {total[0]} buildings ({total[1]} seen from afar), {total[2]} clumps of trees, {total[3]} big ones, {total[4]} strips of water, {total[6] // 3} triangles of bridges and such, {total[7] // 2} lines, {total[8] / 1e6:.1f} MB")


if __name__ == "__main__":
    main(sys.argv[1:])
