"""Paint the ground of some spots from raw laser tiles: ground_textures.py <web dir> <region> <laz dir> <preview...>
Writes <region>/ground/<preview>.webp and sets "ground": 1 in the scene file, which is what makes the browser load it."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from spotfinder import groundtex as G  # noqa: E402
from spotfinder.scene3d import discover_previews  # noqa: E402
from spotfinder.scene_frame import Frame  # noqa: E402
from spotfinder.sources.lidar_laz import bng_to_os_tile  # noqa: E402


def main() -> int:
    web, laz, names = Path(sys.argv[1]) / sys.argv[2], Path(sys.argv[3]), sys.argv[4:]
    found, bad = discover_previews(web), 0
    for name in names:
        s = found[name]
        fr = Frame.from_preview(web / "previews" / f"{name}.png", s.preview, s.cx, s.cy)
        x0, y0, x1, y1 = fr.bounds
        tiles = {bng_to_os_tile(x, y) for x in (x0, x1 - 1) for y in (y0, y1 - 1)}
        parts = [G.read_square(laz / f"{t}.laz", fr.bounds) for t in sorted(tiles) if (laz / f"{t}.laz").exists()]
        rgb = G.texture(fr, *(G.np.concatenate(p) for p in zip(*parts))) if parts else None
        if rgb is None:
            bad += 1
            print(name, "no usable brightness", sorted(tiles))
            continue
        size = G.save(rgb, web / "ground" / f"{name}.webp")
        scene = web / "scene" / f"{name}.json"
        d = json.loads(scene.read_text())
        d["ground"] = 1
        tmp = scene.with_suffix(".tmp")      # a new file: the old one may be hard-linked elsewhere
        tmp.write_text(json.dumps(d, separators=(",", ":")))
        tmp.replace(scene)
        print(name, sum(len(p[0]) for p in parts), "ground points", rgb.shape, f"{size / 1000:.0f} KB")
    return bad


if __name__ == "__main__":
    raise SystemExit(main())
