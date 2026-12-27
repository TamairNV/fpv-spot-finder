"""What stands further away than the simulator's squares reach (over 1.1 km): every building as one box with a ridge, trees as clumps.

One small file for four by four squares, `d<I>_<J>.bin` beside them (I = floor(tx / 4)), and `away: 4` in index.json. Little-endian:
  5 x uint32: buildings, how many of them come first and show from afar, clumps of 10 m, clumps of 22 m, strips of water
  buildings, 12 bytes each: int16 x, z (0.1 m from the block's middle), uint16 height of the eaves (0.1 m),
      uint8 half length, half width (0.5 m), angle (0..255 = half a turn), ridge over the eaves (0.1 m), material (MATERIALS), kind of roof (0 flat, 1 ridge)
  clumps, 8 bytes each: int16 x, z, uint8 height (0.25 m), radius (0.1 m), 2 spare
  water, 4 bytes each: uint8 row, column (from the north-west, cells of 10 m), how many cells long (4 at most), 1 spare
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

SIDE, TILE = 4, 320
MATERIALS = ["brick", "stone", "render", "concrete", "metal", "glass", "ruin"]
SMALL_M2, LOW_M, FAR_M2, FAR_M = 28.0, 2.6, 90.0, 11.0
NEAR_CELL, FAR_CELL = 10.0, 22.0
SKIP = {"jetty", "boat", "pier"}
BUILDING = np.dtype([("x", "<i2"), ("z", "<i2"), ("eave", "<u2"), ("l", "u1"), ("w", "u1"), ("turn", "u1"), ("rise", "u1"), ("m", "u1"), ("roof", "u1")])
WET_CELL, STRIP = 10, 4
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


def block(squares: list[tuple[int, int, dict]], bx: int, by: int) -> bytes:
    """squares: (tx, ty, the file) of the ones in it"""
    houses, trees, water, per = [], [], [], TILE // WET_CELL
    for tx, ty, s in squares:
        dx, dz = (tx + 0.5 - (bx + 0.5) * SIDE) * TILE, -(ty + 0.5 - (by + 0.5) * SIDE) * TILE
        water += strips(s.get("water") or [], (tx - bx * SIDE) * per, (by * SIDE + SIDE - 1 - ty) * per)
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
    return np.array([len(b), int(big.sum()), len(near), len(far), len(water)], "<u4").tobytes() + b.tobytes() + near.tobytes() + far.tobytes() + np.array(water, "u1").tobytes()


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    a = ap.parse_args(argv)
    groups, total = defaultdict(list), [0, 0, 0, 0, 0, 0]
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
        for i, n in enumerate(np.frombuffer(data[:20], "<u4")):
            total[i] += int(n)
        total[5] += len(data)
    f = a.dir / "index.json"
    index = json.loads(f.read_text())
    index["away"] = SIDE
    tmp = f.with_name(".index.tmp")
    tmp.write_text(json.dumps(index, separators=(",", ":")))
    tmp.replace(f)
    print(f"{len(groups)} blocks, {total[0]} buildings ({total[1]} seen from afar), {total[2]} clumps of trees, {total[3]} big ones, {total[4]} strips of water, {total[5] / 1e6:.1f} MB")


if __name__ == "__main__":
    main(sys.argv[1:])
