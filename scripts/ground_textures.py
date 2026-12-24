"""Paint the ground of a region's spots from raw laser tiles (spotfinder/groundtex.py).

  ground_textures.py paint <web dir> <region> <laz dir> <out dir> [--procs 3] [--only a,b] [--scenes dir]   pictures + report.json
                                                    (scenes: finished scene files, for the beaches in them)
  ground_textures.py install <web dir> <region> <out dir>                                    put them live

Each tile is read once, whatever the number of spots on it. Nothing under <web dir> changes until install, which copies
the pictures to <region>/ground/ and sets "ground": 1 in the scene files (that's what makes the browser load one)."""
import argparse
import json
import shutil
import sys
import tempfile
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from spotfinder import groundtex as G  # noqa: E402
from spotfinder.scene3d import discover_previews  # noqa: E402
from spotfinder.scene_frame import Frame  # noqa: E402
from spotfinder.sources.lidar_laz import bng_to_os_tile  # noqa: E402


def cut_tile(laz: str, squares: dict, tmp: str) -> str:
    """One tile's ground points, cut into the squares that touch it."""
    for name, pts in G.read_squares(Path(laz), squares).items():
        np.savez(Path(tmp) / f"{name}.{Path(laz).stem}.npz", *pts)
    return Path(laz).stem


def paint_spot(name: str, png: str, preview: dict, cx: float, cy: float, tmp: str, out: str, surveys: dict, scenes: str | None = None) -> dict:
    fr = Frame.from_preview(Path(png), preview, cx, cy)
    s = Path(scenes) / f"{name}.json" if scenes else None
    dry = json.loads(s.read_text()).get("dry", []) if s and s.exists() else []
    for r0, c0, k in np.reshape(dry, (-1, 3)).astype(int):
        fr.cls[r0, c0:c0 + k] = np.where(fr.cls[r0, c0:c0 + k] == G.WATER, G.BEACH, fr.cls[r0, c0:c0 + k])
    parts, seen = [], {}
    for f in sorted(Path(tmp).glob(f"{name}.*.npz")):
        with np.load(f) as z:
            x, y, v, s = (z[k] for k in ("arr_0", "arr_1", "arr_2", "arr_3"))
        # strip numbers start again in every survey
        survey = surveys.get(f.name.split(".")[-2])
        parts.append((x, y, v, s.astype("int64") + 100_000 * seen.setdefault(survey, len(seen))))
    r = {"points": int(sum(len(p[0]) for p in parts)), "tiles": len(parts), "surveys": len(seen)}
    rgb = G.texture(fr, *(np.concatenate(p) for p in zip(*parts))) if parts else None
    if rgb is not None:
        r["bytes"] = G.save(rgb, Path(out) / f"{name}.webp")
    return r


def paint(a) -> int:
    web, laz, out = Path(a.web) / a.region, Path(a.laz), Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    spots = discover_previews(web)
    if a.only:
        spots = {k: spots[k] for k in a.only.split(",")}
    by_tile: dict[str, dict] = {}
    lacking = set()
    for name, s in spots.items():
        x0, y0, x1, y1 = b = Frame.from_preview(s.png, s.preview, s.cx, s.cy).bounds
        for t in {bng_to_os_tile(x, y) for x in (x0, x1 - 1) for y in (y0, y1 - 1)}:
            if (laz / f"{t}.laz").exists():
                by_tile.setdefault(t, {})[name] = b
            else:
                lacking.add(name)
    surveys = {}
    for t in by_tile:
        j = laz / f"{t}.json"
        # NZ0545_P_11465_20190108_20190215.laz: P_11465 is the survey
        surveys[t] = "_".join(json.loads(j.read_text()).get("member", t).split("_")[1:3]) if j.exists() else t
    report = {}
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp, ProcessPoolExecutor(a.procs) as ex:
        jobs = [ex.submit(cut_tile, str(laz / f"{t}.laz"), sq, tmp) for t, sq in by_tile.items()]
        for q, f in enumerate(as_completed(jobs), 1):
            print(f"tile {q}/{len(jobs)} {f.result()}", flush=True)
        jobs = {ex.submit(paint_spot, k, str(s.png), s.preview, s.cx, s.cy, tmp, str(out), surveys, a.scenes): k
                for k, s in spots.items() if k not in lacking}
        for f in as_completed(jobs):
            report[jobs[f]] = f.result()
    for k in lacking:
        report[k] = {"missing_tile": True}
    (out / "report.json").write_text(json.dumps(report))
    done = sum("bytes" in r for r in report.values())
    print(f"DONE {done} painted, {len(lacking)} missing a tile, {len(report) - done - len(lacking)} not usable", flush=True)
    return 0


def install(a) -> int:
    web, n = Path(a.web) / a.region, 0
    (web / "ground").mkdir(exist_ok=True)
    for pic in sorted(Path(a.out).glob("*.webp")):
        scene = web / "scene" / f"{pic.stem}.json"
        if not scene.exists():
            continue
        shutil.copyfile(pic, web / "ground" / pic.name)
        d = json.loads(scene.read_text())
        if d.get("ground") != a.version:
            d["ground"] = a.version
            tmp = scene.with_suffix(".tmp")      # a new file: the old one may be hard-linked elsewhere
            tmp.write_text(json.dumps(d, separators=(",", ":")))
            tmp.replace(scene)
        n += 1
    print("installed", n)
    return 0


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(required=True)
    q = sub.add_parser("paint")
    for k in ("web", "region", "laz", "out"):
        q.add_argument(k)
    q.add_argument("--procs", type=int, default=3)
    q.add_argument("--only")
    q.add_argument("--scenes")
    q.set_defaults(run=paint)
    q = sub.add_parser("install")
    for k in ("web", "region", "out"):
        q.add_argument(k)
    q.add_argument("--version", type=int, default=1, help="goes into the picture's address: browsers keep them a week")
    q.set_defaults(run=install)
    a = p.parse_args()
    raise SystemExit(a.run(a))
