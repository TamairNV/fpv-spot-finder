"""Tests for web/scripts/publish_regions.py on small synthetic trees in temp folders."""

from __future__ import annotations

import importlib.util
import json
import os
import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

SCRIPT_PATH = Path(__file__).resolve().parents[1] / "web" / "scripts" / "publish_regions.py"
_SPEC = importlib.util.spec_from_file_location("publish_regions", SCRIPT_PATH)
assert _SPEC and _SPEC.loader
pr = importlib.util.module_from_spec(_SPEC)
sys.modules["publish_regions"] = pr
_SPEC.loader.exec_module(pr)

PROFILES = pr.PROFILES


def _make_heat_png(path: Path, value: int = 120) -> None:
    arr = np.zeros((8, 8), dtype=np.uint8)
    arr[2:6, 2:6] = value
    im = Image.fromarray(arr, "P")
    palette = [0, 0, 0] + [198, 244, 50] * 255
    im.putpalette(palette)
    trans = bytes([0] + [180] * 255)
    im.save(path, format="PNG", optimize=True, transparency=trans)


def _make_preview_png(path: Path, seed: int = 1) -> None:
    arr = np.full((8, 8, 3), seed % 250 + 1, dtype=np.uint8)
    Image.fromarray(arr, "RGB").save(path, format="PNG")


def make_world_dir(
    root: Path,
    key: str,
    *,
    tiles: list[str] | None = None,
    rev: str | None = None,
    with_far: bool = True,
    tag: str = "w1",
) -> Path:
    """Create a synthetic world/<region> folder matching docs/world-contract.md."""
    tiles = tiles if tiles is not None else ["1266_1711", "1266_1712", "1267_1711"]
    wdir = root / key
    wdir.mkdir(parents=True, exist_ok=True)
    for tk in tiles:
        tx, ty = map(int, tk.split("_"))
        sq = {"v": 1, "t": [tx, ty], "g": [1000, 1000, 1000, 1000], "b": [], "tag": tag}
        (wdir / f"{tk}.json").write_text(json.dumps(sq, separators=(",", ":")), encoding="utf-8")
    index: dict = {
        "v": 1,
        "size": 320,
        "gn": 65,
        "bng": {
            "o": [425000.0, 565000.0, -1.61, 54.98],
            "e": [0.0, 1.0],
            "n": [0.0, 1.0],
            "lon": [0.0, 1.0],
            "lat": [0.0, 1.0],
        },
        "tiles": list(tiles),
    }
    if with_far:
        arr = np.full((8, 8, 3), 50, dtype=np.uint8)
        Image.fromarray(arr, "RGB").save(wdir / "far.png", format="PNG")
        index["far"] = {"file": "far.png", "x0": 405000, "y1": 585000, "step": 80, "min": 0.0, "w": 8, "h": 8}
    if rev is not None:
        index["rev"] = rev
    (wdir / "index.json").write_text(json.dumps(index, separators=(",", ":")), encoding="utf-8")
    return wdir


def make_region(
    root: Path,
    key: str,
    *,
    name: str | None = None,
    center: tuple[float, float] = (-1.6, 55.0),
    half_deg: float = 0.2,
    bbox_bng: list[int] | None = None,
    counts: dict[str, int] | None = None,
    id_offset: int = 0,
    generated_at: str = "2026-12-20T10:00:00+00:00",
    score_base: int = 80,
    with_tiles: bool = False,
    with_places: list | None = None,
    with_buildings: bool = False,
    buildings3d_meta: dict | None = None,
    with_bandos: bool = True,
    with_heat: bool = True,
    scene3d_meta: bool | None = None,
    world_meta: int | None = None,
    tag: str = "v1",
) -> Path:
    """Create a complete synthetic region folder matching spotfinder/export.py's layout."""
    counts = counts if counts is not None else {p: 10 for p in PROFILES}
    rdir = root / key
    (rdir / "previews").mkdir(parents=True, exist_ok=True)
    cx, cy = center
    w, s, e, n = cx - half_deg, cy - half_deg, cx + half_deg, cy + half_deg
    corners = [[w, n], [e, n], [e, s], [w, s]]

    sources: dict = {"computed_at": generated_at, "tag": tag}
    if buildings3d_meta is not None:
        sources["buildings3d"] = buildings3d_meta
    if with_bandos:
        sources["bandos"] = {"standing": 1, "unknown": 0}
    if scene3d_meta is not None:
        sources["scene3d"] = scene3d_meta
    if world_meta is not None:
        sources["world"] = world_meta

    reg_obj: dict = {
        "key": key,
        "name": name or f"Region {key}",
        "corners": corners,
        "center": [cx, cy],
        "heat_corners": corners,
        "heat_lo_corners": corners,
        "legal_corners": corners,
        "legal_res_m": 20,
        "cell_m": 50,
    }
    if bbox_bng is not None:
        reg_obj["bbox_bng"] = list(bbox_bng)

    meta = {
        "region": reg_obj,
        "generated_at": generated_at,
        "sources": sources,
        "profiles": {p: {"label": p, "short": p, "drone": p, "category": "Open A3"} for p in PROFILES},
        "seeds": [],
    }
    (rdir / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")

    # Spots & details per drone; share previews across drones when count matches, unique IDs per index
    for p_idx, prof in enumerate(PROFILES):
        n_spots = counts.get(prof, 0)
        feats = []
        details = {}
        for i in range(n_spots):
            idx_id = i + id_offset
            sid = f"{idx_id}-{p_idx}" if p_idx == 0 else f"{idx_id}-0"
            if i >= counts.get("freestyle5", 0):
                sid = f"{idx_id}-{p_idx}"
            lon = round(cx + ((i % 5) - 2) * (half_deg * 0.15), 6)
            lat = round(cy + ((i // 5) - 1) * (half_deg * 0.15), 6)
            pfile = f"previews/{sid}.png"
            ppath = rdir / pfile
            if not ppath.exists():
                _make_preview_png(ppath, seed=i + p_idx * 10 + (1 if tag == "v1" else 99))
            feats.append({
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [lon, lat]},
                "properties": {
                    "id": sid,
                    "profile": prof,
                    "rank": i + 1,
                    "score": max(1, score_base - i),
                    "title": f"{key} spot {i} ({tag})",
                    "locality": key,
                    "preview": {"file": pfile, "size": 8, "res": 2, "ground_min": 10.0, "lidar": True},
                },
            })
            details[sid] = {"why": [{"key": "gaps", "text": f"detail {tag}", "pts": 10.0}]}
        (rdir / f"spots_{prof}.geojson").write_text(
            json.dumps({"type": "FeatureCollection", "features": feats}, separators=(",", ":")),
            encoding="utf-8",
        )
        (rdir / f"spot_details_{prof}.json").write_text(
            json.dumps(details, separators=(",", ":")),
            encoding="utf-8",
        )
        (rdir / f"spots_{prof}.gpx").write_text("<gpx/>", encoding="utf-8")
        if with_heat:
            _make_heat_png(rdir / f"heatlo_{prof}.png", value=100 + p_idx * 30 + (0 if tag == "v1" else 20))

    if with_bandos:
        b_prev = "previews/b-w100.png"
        _make_preview_png(rdir / b_prev, seed=77)
        bandos = {
            "type": "FeatureCollection",
            "features": [{
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [cx, cy]},
                "properties": {
                    "k": "Old factory",
                    "s": 1,
                    "h": 9.0,
                    "a": 500,
                    "n": f"{key} Mill",
                    "osm": "https://www.openstreetmap.org/way/100",
                    "p": {"file": b_prev, "size": 8, "res": 1, "ground_min": 5.0, "lidar": True},
                },
            }],
        }
        (rdir / "bandos.geojson").write_text(json.dumps(bandos, separators=(",", ":")), encoding="utf-8")

    (rdir / "zones.geojson").write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")

    if with_tiles:
        tp = rdir / "tiles" / "10" / "500" / "300.pbf"
        tp.parent.mkdir(parents=True, exist_ok=True)
        tp.write_bytes(f"tile-{key}-{tag}".encode("utf-8"))

    if with_places is not None:
        (rdir / "places.json").write_text(json.dumps(with_places, separators=(",", ":")), encoding="utf-8")

    if with_buildings:
        bp = rdir / "buildings" / "14" / "8100" / "5100.pbf"
        bp.parent.mkdir(parents=True, exist_ok=True)
        bp.write_bytes(f"bld-{key}-{tag}".encode("utf-8"))

    return rdir


def hardlink_tree(src: Path, dst: Path) -> None:
    """Create a full hard-link clone of `src` at `dst` (like `rsync -a --link-dest`)."""
    dst.mkdir(parents=True, exist_ok=True)
    for cur, dirs, files in os.walk(src):
        cur_p = Path(cur)
        rel_dir = cur_p.relative_to(src)
        (dst / rel_dir).mkdir(parents=True, exist_ok=True)
        for fn in files:
            os.link(cur_p / fn, dst / rel_dir / fn)


def tree_bytes(root: Path) -> dict[str, bytes]:
    out: dict[str, bytes] = {}
    for cur, dirs, files in os.walk(root):
        dirs.sort()
        cur_p = Path(cur)
        for fn in sorted(files):
            p = cur_p / fn
            out[p.relative_to(root).as_posix()] = p.read_bytes()
    return out


def init_live(tmp_path: Path) -> Path:
    """Bootstrap a realistic live tree with two regions (`alpha`, `beta`) via an initial publish."""
    seed_src = tmp_path / "seed_src"
    live = tmp_path / "live"
    live.mkdir()
    make_region(
        seed_src, "alpha", name="Alpha Area", center=(-1.6, 55.0),
        with_tiles=True,
        with_places=[["AlphaTown", -1.6, 55.0, 1]],
        with_buildings=True,
        buildings3d_meta={"tiles": 1, "count": 42, "zoom": 14},
        tag="v1",
    )
    make_region(
        seed_src, "beta", name="Beta Area", center=(-1.35, 55.0),
        with_tiles=True,
        with_places=[["BetaTown", -1.35, 55.0, 1]],
        tag="v1",
    )
    res = pr.publish_regions(from_dir=seed_src, to_dir=live)
    assert res.changed is True
    # Remove bootstrap rollback so tests start with a clean parent dir
    if res.rollback_dir and res.rollback_dir.exists():
        import shutil
        shutil.rmtree(res.rollback_dir)
    return live


# ---------------------------------------------------------------- Tests

def test_happy_path_preserves_live_assets_and_rollback(tmp_path: Path, capsys):
    live = init_live(tmp_path)
    live_dir_ino = live.stat().st_ino
    pre_snapshot = tree_bytes(live)

    # New source: updated `alpha` (without tiles/places/buildings) + brand-new grid region `gzz00`
    src = tmp_path / "incoming"
    make_region(
        src, "alpha", name="Alpha Area", center=(-1.6, 55.0),
        generated_at="2026-12-21T12:00:00+00:00",
        score_base=88,
        with_tiles=False, with_places=None, with_buildings=False,
        tag="v2",
    )
    make_region(
        src, "gzz00", name="Fallback (ZZ00)", center=(-2.2, 54.8),
        generated_at="2026-12-21T12:00:00+00:00",
        with_tiles=True,
        with_places=[["Weston", -2.21, 54.8, 1], ["Easton", -2.19, 54.8, 1]],
        tag="v2",
    )

    swap_events: list[tuple[str, str]] = []
    res = pr.publish_regions(
        from_dir=src,
        to_dir=live,
        before_swap=lambda kind, name: swap_events.append((kind, name)),
    )
    out = capsys.readouterr().out

    assert res.changed is True
    assert res.rollback_dir is not None and res.rollback_dir.is_dir()
    assert res.rollback_cmd and "--rollback" in res.rollback_cmd
    assert "Left to do by hand" in out
    assert "gen_seo_pages.py" in out
    assert "docker compose restart api" in out
    assert "smoke-test" in out

    # Bind-mount invariant: live directory inode itself is unchanged!
    assert live.stat().st_ino == live_dir_ino

    # Swap order: ALL regions swapped before ANY top-level file, and regions.json VERY LAST
    region_idxs = [i for i, (k, _) in enumerate(swap_events) if k == "region"]
    file_idxs = [i for i, (k, _) in enumerate(swap_events) if k == "file"]
    assert region_idxs and file_idxs
    assert max(region_idxs) < min(file_idxs)
    assert swap_events[-1] == ("file", "regions.json")

    # Scoring-independent assets kept from live for alpha, including meta.sources.buildings3d
    assert (live / "alpha" / "tiles" / "10" / "500" / "300.pbf").read_bytes() == b"tile-alpha-v1"
    assert json.loads((live / "alpha" / "places.json").read_text()) == [["AlphaTown", -1.6, 55.0, 1]]
    assert (live / "alpha" / "buildings" / "14" / "8100" / "5100.pbf").read_bytes() == b"bld-alpha-v1"
    alpha_meta = json.loads((live / "alpha" / "meta.json").read_text())
    assert alpha_meta["sources"]["tag"] == "v2"
    assert alpha_meta["sources"]["buildings3d"] == {"tiles": 1, "count": 42, "zoom": 14}

    # Untouched region beta preserved
    beta_meta = json.loads((live / "beta" / "meta.json").read_text())
    assert beta_meta["sources"]["tag"] == "v1"

    # Regenerated regions.json (grid region named from places.json)
    regs = json.loads((live / "regions.json").read_text())
    reg_by_key = {r["key"]: r for r in regs}
    assert set(reg_by_key) == {"alpha", "beta", "gzz00"}
    assert reg_by_key["gzz00"]["name"] == "Easton and Weston" or reg_by_key["gzz00"]["name"] == "Weston and Easton"

    # Regenerated national_*, dots_*, national_heat*, offline.json
    for prof in PROFILES:
        nat = json.loads((live / f"national_{prof}.json").read_text())
        assert nat["regions"] == [r["key"] for r in regs]
        assert len(nat["spots"]) > 0
        dots_a = json.loads((live / "alpha" / f"dots_{prof}.json").read_text())
        assert all("(v2)" in row[4] for row in dots_a)
        hp = live / f"national_heat_{prof}.png"
        assert hp.is_file()
        with Image.open(hp) as im:
            assert im.mode == "P"
    nh = json.loads((live / "national_heat.json").read_text())
    assert nh["regions"] == 3 and len(nh["corners"]) == 4

    off_a = json.loads((live / "alpha" / "offline.json").read_text())
    assert off_a["generated_at"] == "2026-12-21T12:00:00+00:00"
    assert "tiles/10/500/300.pbf" in off_a["files"]
    assert "places.json" in off_a["files"]
    assert "buildings/14/8100/5100.pbf" in off_a["files"]
    assert "dots_freestyle5.json" in off_a["files"]
    assert not any(f.startswith("previews/") or f.endswith(".gpx") for f in off_a["files"])

    # World-readable permissions for nginx container
    assert ((live / "regions.json").stat().st_mode & 0o444) == 0o444
    assert ((live / "alpha").stat().st_mode & 0o555) == 0o555

    # Rollback snapshot matches pre-publish live byte-for-byte
    assert tree_bytes(res.rollback_dir) == pre_snapshot

    # Executing rollback restores live completely (including removing newly added gzz00) & keeps live inode
    rb_res = pr.rollback_live(to_dir=live, rollback_dir=res.rollback_dir)
    assert rb_res.changed is True
    assert live.stat().st_ino == live_dir_ino
    assert tree_bytes(live) == pre_snapshot
    assert not (live / "gzz00").exists()


def test_new_buildings_override_live_when_present(tmp_path: Path):
    live = init_live(tmp_path)
    src = tmp_path / "incoming"
    make_region(
        src, "alpha", name="Alpha Area", center=(-1.6, 55.0),
        generated_at="2026-12-21T12:00:00+00:00",
        with_buildings=True,
        buildings3d_meta={"tiles": 2, "count": 99, "zoom": 14},
        tag="v2",
    )
    pr.publish_regions(from_dir=src, to_dir=live, regions=["alpha"])
    assert (live / "alpha" / "buildings" / "14" / "8100" / "5100.pbf").read_bytes() == b"bld-alpha-v2"
    alpha_meta = json.loads((live / "alpha" / "meta.json").read_text())
    assert alpha_meta["sources"]["buildings3d"] == {"tiles": 2, "count": 99, "zoom": 14}


def test_hardlinked_staging_copy_unchanged_after_publish(tmp_path: Path):
    live = init_live(tmp_path)

    # Staging mirror shares every inode with live (like ~/apps/fpv-spotter-staging)
    staging_mirror = tmp_path / "staging_mirror"
    hardlink_tree(live, staging_mirror)
    mirror_before = tree_bytes(staging_mirror)

    # Confirm hard links actually share inodes before publish
    assert (live / "regions.json").stat().st_ino == (staging_mirror / "regions.json").stat().st_ino
    assert (live / "alpha" / "meta.json").stat().st_ino == (staging_mirror / "alpha" / "meta.json").stat().st_ino
    assert (live / "alpha" / "dots_freestyle5.json").stat().st_ino == (staging_mirror / "alpha" / "dots_freestyle5.json").stat().st_ino
    assert (live / "national_heat_freestyle5.png").stat().st_ino == (staging_mirror / "national_heat_freestyle5.png").stat().st_ino

    # Also give `--from` a hard-linked twin to prove `--from` is never mutated even when meta.json is updated!
    src = tmp_path / "incoming"
    make_region(
        src, "alpha", name="Alpha Area v2", center=(-1.6, 55.0),
        generated_at="2026-12-21T12:00:00+00:00",
        tag="v2",
    )
    src_twin = tmp_path / "incoming_twin"
    hardlink_tree(src, src_twin)
    src_before = tree_bytes(src_twin)

    # Add scenes so meta.json gets updated with BOTH buildings3d (from live) and scene3d (from scenes)
    scenes = tmp_path / "scenes"
    (scenes / "alpha").mkdir(parents=True)
    for p in (src / "alpha" / "previews").glob("*.png"):
        (scenes / "alpha" / f"{p.stem}.json").write_text('{"mesh": 1}', encoding="utf-8")

    res = pr.publish_regions(from_dir=src, to_dir=live, regions=["alpha"], scenes_dir=scenes)
    assert res.changed is True

    # Staging mirror & source twin MUST be 100% byte-for-byte unchanged!
    assert tree_bytes(staging_mirror) == mirror_before
    assert tree_bytes(src_twin) == src_before

    # Live got the new data with new inodes for EVERY modified file, while untouched beta still shares inodes!
    assert (live / "alpha" / "meta.json").stat().st_ino != (staging_mirror / "alpha" / "meta.json").stat().st_ino
    assert (live / "alpha" / "dots_freestyle5.json").stat().st_ino != (staging_mirror / "alpha" / "dots_freestyle5.json").stat().st_ino
    assert (live / "regions.json").stat().st_ino != (staging_mirror / "regions.json").stat().st_ino
    assert (live / "national_freestyle5.json").stat().st_ino != (staging_mirror / "national_freestyle5.json").stat().st_ino
    assert (live / "national_heat_freestyle5.png").stat().st_ino != (staging_mirror / "national_heat_freestyle5.png").stat().st_ino
    assert (live / "beta" / "meta.json").stat().st_ino == (staging_mirror / "beta" / "meta.json").stat().st_ino
    assert json.loads((live / "alpha" / "meta.json").read_text())["sources"]["scene3d"] is True
    assert "scene3d" not in json.loads((src / "alpha" / "meta.json").read_text())["sources"]


# ---------------------------------------------------------------- Stop conditions

def test_stop_missing_meta(tmp_path: Path):
    live = init_live(tmp_path)
    before = tree_bytes(live)
    src = tmp_path / "src"
    r = make_region(src, "alpha", tag="v2")
    (r / "meta.json").unlink()
    with pytest.raises(pr.PublishError, match="missing meta.json"):
        pr.publish_regions(from_dir=src, to_dir=live)
    assert tree_bytes(live) == before


def test_stop_missing_drone_spots_and_details(tmp_path: Path):
    live = init_live(tmp_path)
    before = tree_bytes(live)
    src = tmp_path / "src"
    r = make_region(src, "alpha", tag="v2")
    (r / "spots_cine5.geojson").unlink()
    (r / "spot_details_cine85.json").unlink()
    with pytest.raises(pr.PublishError) as ei:
        pr.publish_regions(from_dir=src, to_dir=live)
    msg = str(ei.value)
    # Reports ALL errors in one pass
    assert "missing spots_cine5.geojson" in msg
    assert "missing spot_details_cine85.json" in msg
    assert tree_bytes(live) == before


def test_stop_missing_detail_entry(tmp_path: Path):
    live = init_live(tmp_path)
    before = tree_bytes(live)
    src = tmp_path / "src"
    r = make_region(src, "alpha", tag="v2")
    det = json.loads((r / "spot_details_freestyle5.json").read_text())
    det.pop(next(iter(det)))
    (r / "spot_details_freestyle5.json").write_text(json.dumps(det), encoding="utf-8")
    with pytest.raises(pr.PublishError, match="spot_details_freestyle5.json missing 1 spot id"):
        pr.publish_regions(from_dir=src, to_dir=live)
    assert tree_bytes(live) == before


def test_stop_missing_preview(tmp_path: Path):
    live = init_live(tmp_path)
    before = tree_bytes(live)
    src = tmp_path / "src"
    r = make_region(src, "alpha", tag="v2")
    (r / "previews" / "0-0.png").unlink()
    with pytest.raises(pr.PublishError, match="missing .* preview"):
        pr.publish_regions(from_dir=src, to_dir=live)
    assert tree_bytes(live) == before


def test_stop_invalid_json_and_nan(tmp_path: Path):
    live = init_live(tmp_path)
    before = tree_bytes(live)

    # Broken JSON
    src1 = tmp_path / "src1"
    r1 = make_region(src1, "alpha", tag="v2")
    (r1 / "spots_freestyle5.geojson").write_text("{broken json", encoding="utf-8")
    with pytest.raises(pr.PublishError, match="invalid spots_freestyle5.geojson"):
        pr.publish_regions(from_dir=src1, to_dir=live)
    assert tree_bytes(live) == before

    # NaN inside spot_details JSON (which Python json.loads accepts unless parse_constant is set!)
    src2 = tmp_path / "src2"
    r2 = make_region(src2, "alpha", tag="v2")
    txt = (r2 / "spot_details_cine5.json").read_text().replace("10.0", "NaN", 1)
    (r2 / "spot_details_cine5.json").write_text(txt, encoding="utf-8")
    with pytest.raises(pr.PublishError, match="disallowed JSON constant: NaN"):
        pr.publish_regions(from_dir=src2, to_dir=live)
    assert tree_bytes(live) == before


def test_stop_spot_loss_threshold_and_accept(tmp_path: Path):
    live = init_live(tmp_path)  # alpha has 10 spots per drone
    before = tree_bytes(live)

    # 10 -> 5 (50% loss > 40%) MUST STOP
    src_bad = tmp_path / "src_bad"
    make_region(src_bad, "alpha", counts={"freestyle5": 10, "cine5": 5, "cine85": 10}, tag="v2")
    with pytest.raises(pr.PublishError, match="lost 50.0%"):
        pr.publish_regions(from_dir=src_bad, to_dir=live)
    assert tree_bytes(live) == before

    # With --accept alpha, 10 -> 5 SUCCEEDS
    res = pr.publish_regions(from_dir=src_bad, to_dir=live, accept={"alpha"})
    assert res.changed is True
    assert len(json.loads((live / "alpha" / "spots_cine5.geojson").read_text())["features"]) == 5

    # 10 -> 6 (exact 40% loss, not *more* than 40%) on beta SUCCEEDS without --accept
    src_edge = tmp_path / "src_edge"
    make_region(src_edge, "beta", center=(-1.35, 55.0), counts={"freestyle5": 6, "cine5": 10, "cine85": 10}, tag="v2")
    res2 = pr.publish_regions(from_dir=src_edge, to_dir=live)
    assert res2.changed is True
    assert len(json.loads((live / "beta" / "spots_freestyle5.geojson").read_text())["features"]) == 6


def test_stop_drop_to_zero_and_already_zero(tmp_path: Path):
    live = init_live(tmp_path)
    before = tree_bytes(live)

    # Dropping from 10 -> 0 MUST STOP
    src_zero = tmp_path / "src_zero"
    make_region(src_zero, "alpha", counts={"freestyle5": 10, "cine5": 10, "cine85": 0}, tag="v2")
    with pytest.raises(pr.PublishError, match="dropped to 0"):
        pr.publish_regions(from_dir=src_zero, to_dir=live)
    assert tree_bytes(live) == before

    # Accepted 10 -> 0 SUCCEEDS
    res = pr.publish_regions(from_dir=src_zero, to_dir=live, accept={"alpha"})
    assert res.changed is True

    # Subsequent publish where cine85 is STILL 0 (0 -> 0) MUST NOT stop!
    src_still_zero = tmp_path / "src_still_zero"
    make_region(src_still_zero, "alpha", counts={"freestyle5": 10, "cine5": 10, "cine85": 0}, tag="v3")
    res2 = pr.publish_regions(from_dir=src_still_zero, to_dir=live)
    assert res2.changed is True


def test_scenes_orphan_stop_and_95_percent_threshold_and_only_scenes(tmp_path: Path):
    live = tmp_path / "live"
    live.mkdir()
    src = tmp_path / "src"
    # 20 unique previews (19 spot previews + 1 bando preview = 20 previews!)
    make_region(src, "alpha", counts={"freestyle5": 19, "cine5": 19, "cine85": 19}, with_bandos=True, tag="v1")
    pr.publish_regions(from_dir=src, to_dir=live)
    stems = sorted(p.stem for p in (live / "alpha" / "previews").glob("*.png"))
    assert len(stems) == 20

    # Orphan scene (does not belong to any preview) -> STOP
    sc_orphan = tmp_path / "sc_orphan"
    (sc_orphan / "alpha").mkdir(parents=True)
    (sc_orphan / "alpha" / "999-999.json").write_text('{"v": 1}', encoding="utf-8")
    before = tree_bytes(live)
    with pytest.raises(pr.PublishError, match="do not match any preview"):
        pr.publish_regions(from_dir=None, to_dir=live, scenes_dir=sc_orphan, only_scenes=True)
    assert tree_bytes(live) == before

    # Scene with NaN -> STOP
    sc_nan = tmp_path / "sc_nan"
    (sc_nan / "alpha").mkdir(parents=True)
    (sc_nan / "alpha" / f"{stems[0]}.json").write_text('{"h": NaN}', encoding="utf-8")
    with pytest.raises(pr.PublishError, match="disallowed JSON constant: NaN"):
        pr.publish_regions(from_dir=None, to_dir=live, scenes_dir=sc_nan, only_scenes=True)
    assert tree_bytes(live) == before

    # 18 / 20 = 90% (< 95%) -> publishes scenes, sets sources.scene3d = False
    sc_90 = tmp_path / "sc_90"
    (sc_90 / "alpha").mkdir(parents=True)
    for stem in stems[:18]:
        (sc_90 / "alpha" / f"{stem}.json").write_text('{"ok": true}', encoding="utf-8")
    res90 = pr.publish_regions(from_dir=None, to_dir=live, scenes_dir=sc_90, only_scenes=True)
    assert res90.changed is True
    assert json.loads((live / "alpha" / "meta.json").read_text())["sources"]["scene3d"] is False
    assert len(list((live / "alpha" / "scene").glob("*.json"))) == 18
    # scene/, ground/ and world/ must NOT be listed in offline.json
    off = json.loads((live / "alpha" / "offline.json").read_text())
    assert not any(f.split("/", 1)[0] in ("scene", "scenes", "ground", "world") for f in off["files"])

    # 19 / 20 = 95% (>= 95%) -> sets sources.scene3d = True
    (sc_90 / "alpha" / f"{stems[18]}.json").write_text('{"ok": true}', encoding="utf-8")
    res95 = pr.publish_regions(from_dir=None, to_dir=live, scenes_dir=sc_90, only_scenes=True)
    assert res95.changed is True
    assert json.loads((live / "alpha" / "meta.json").read_text())["sources"]["scene3d"] is True
    assert len(list((live / "alpha" / "scene").glob("*.json"))) == 19

    # Second identical --only-scenes run is a no-op
    res_noop = pr.publish_regions(from_dir=None, to_dir=live, scenes_dir=sc_90, only_scenes=True)
    assert res_noop.changed is False
    assert res_noop.rollback_dir is None


def test_lock_prevents_overlapping_runs(tmp_path: Path):
    live = init_live(tmp_path)
    before = tree_bytes(live)
    src = tmp_path / "src"
    make_region(src, "alpha", tag="v2")

    with pr.PublishLock(live):
        with pytest.raises(pr.LockError, match="Another publish is already running"):
            pr.publish_regions(from_dir=src, to_dir=live)

    assert tree_bytes(live) == before
    # Once released, publish succeeds cleanly
    res = pr.publish_regions(from_dir=src, to_dir=live)
    assert res.changed is True


# ---------------------------------------------------------------- Halfway failure rollback

def test_failure_halfway_through_regions_rolls_back(tmp_path: Path):
    live = init_live(tmp_path)
    before = tree_bytes(live)
    alpha_ino_before = (live / "alpha").stat().st_ino
    beta_ino_before = (live / "beta").stat().st_ino
    src = tmp_path / "src"
    make_region(src, "alpha", center=(-1.6, 55.0), tag="v2")
    make_region(src, "beta", center=(-1.35, 55.0), tag="v2")
    parent_before = {p.name for p in live.parent.iterdir()}

    def fail_on_beta(kind: str, name: str) -> None:
        if kind == "region" and name == "beta":
            raise OSError("simulated failure after alpha swapped")

    with pytest.raises(pr.PublishError, match="automatically rolled back"):
        pr.publish_regions(from_dir=src, to_dir=live, before_swap=fail_on_beta)

    assert tree_bytes(live) == before
    assert (live / "alpha").stat().st_ino == alpha_ino_before
    assert (live / "beta").stat().st_ino == beta_ino_before
    # No leftover staging or rollback directories
    assert {p.name for p in live.parent.iterdir()} == parent_before


def test_failure_halfway_through_index_files_rolls_back(tmp_path: Path):
    live = init_live(tmp_path)
    before = tree_bytes(live)
    regions_ino_before = (live / "regions.json").stat().st_ino
    nat_ino_before = (live / "national_freestyle5.json").stat().st_ino

    src = tmp_path / "src"
    make_region(src, "alpha", center=(-1.6, 55.0), tag="v2")
    make_region(src, "gamma", center=(-2.2, 54.8), tag="v2")

    def fail_on_regions_json(kind: str, name: str) -> None:
        if kind == "file" and name == "regions.json":
            raise OSError("simulated failure on final index file")

    with pytest.raises(pr.PublishError, match="automatically rolled back"):
        pr.publish_regions(from_dir=src, to_dir=live, before_swap=fail_on_regions_json)

    assert tree_bytes(live) == before
    assert not (live / "gamma").exists()
    assert (live / "regions.json").stat().st_ino == regions_ino_before
    assert (live / "national_freestyle5.json").stat().st_ino == nat_ino_before


# ---------------------------------------------------------------- Dry run & no-op

def test_dry_run_changes_nothing(tmp_path: Path, capsys):
    live = init_live(tmp_path)
    # Remove lock file left by bootstrap so we prove dry-run doesn't even create a lock file!
    lock_p = pr.lock_path_for(live)
    if lock_p.exists():
        lock_p.unlink()
    live_before = tree_bytes(live)
    parent_before = sorted(p.name for p in live.parent.iterdir())

    src = tmp_path / "src"
    make_region(src, "alpha", center=(-1.6, 55.0), tag="v2")

    rc = pr.main(["--from", str(src), "--to", str(live), "--dry-run"])
    out = capsys.readouterr().out

    assert rc == 0
    assert "DRY RUN" in out
    assert "alpha" in out
    assert "keep[tiles/, places.json, buildings/]" in out
    assert "Left to do by hand" in out
    assert tree_bytes(live) == live_before
    assert sorted(p.name for p in live.parent.iterdir()) == sorted(parent_before + ["src"])
    assert not lock_p.exists()

    # Dry run still fails on stop conditions without writing anything
    make_region(src, "alpha", center=(-1.6, 55.0), counts={"freestyle5": 1, "cine5": 10, "cine85": 10}, tag="v3")
    rc_bad = pr.main(["--from", str(src), "--to", str(live), "--dry-run"])
    assert rc_bad != 0
    assert tree_bytes(live) == live_before


def test_second_run_is_noop(tmp_path: Path, capsys):
    live = init_live(tmp_path)
    src = tmp_path / "src"
    make_region(src, "alpha", center=(-1.6, 55.0), generated_at="2026-12-21T12:00:00+00:00", tag="v2")

    res1 = pr.publish_regions(from_dir=src, to_dir=live)
    assert res1.changed is True
    assert res1.rollback_dir is not None

    inodes_after_first = {
        p.relative_to(live).as_posix(): p.stat().st_ino
        for p in live.rglob("*") if p.is_file()
    }
    rollbacks_after_first = sorted(p.name for p in live.parent.glob("live.rollback-*"))
    assert len(rollbacks_after_first) == 1

    capsys.readouterr()
    res2 = pr.publish_regions(from_dir=src, to_dir=live)
    out2 = capsys.readouterr().out

    assert res2.changed is False
    assert res2.changed_regions == []
    assert res2.changed_top_files == []
    assert res2.rollback_dir is None
    assert "Already up to date" in out2
    assert sorted(p.name for p in live.parent.glob("live.rollback-*")) == rollbacks_after_first
    inodes_after_second = {
        p.relative_to(live).as_posix(): p.stat().st_ino
        for p in live.rglob("*") if p.is_file()
    }
    assert inodes_after_second == inodes_after_first


def test_overlapping_region_updates_neighbour_dots_without_mutating_hardlinks(tmp_path: Path):
    live = tmp_path / "live"
    live.mkdir()
    src1 = tmp_path / "src1"
    make_region(src1, "alpha", center=(-1.6, 55.0), half_deg=0.25, counts={p: 5 for p in PROFILES}, tag="v1")
    # Put a spot at (-1.42, 55.0) inside alpha's box, closer to (-1.40, 55.0) than (-1.60, 55.0)
    sp = json.loads((src1 / "alpha" / "spots_freestyle5.geojson").read_text())
    sp["features"][0]["geometry"]["coordinates"] = [-1.42, 55.0]
    (src1 / "alpha" / "spots_freestyle5.geojson").write_text(json.dumps(sp), encoding="utf-8")
    pr.publish_regions(from_dir=src1, to_dir=live)

    mirror = tmp_path / "mirror"
    hardlink_tree(live, mirror)
    mirror_before = tree_bytes(mirror)
    assert len(json.loads((live / "alpha" / "dots_freestyle5.json").read_text())) == 5

    # Now publish overlapping `east` centred at (-1.40, 55.0) -> it takes ownership of (-1.42, 55.0)!
    src2 = tmp_path / "src2"
    make_region(src2, "east", center=(-1.40, 55.0), half_deg=0.25, counts={p: 5 for p in PROFILES}, tag="v1")
    res = pr.publish_regions(from_dir=src2, to_dir=live)
    assert res.changed is True
    assert "alpha" in res.changed_regions and "east" in res.changed_regions
    assert len(json.loads((live / "alpha" / "dots_freestyle5.json").read_text())) == 4
    # Mirror was hard-linked to live/alpha/dots_freestyle5.json and MUST remain unchanged!
    assert tree_bytes(mirror) == mirror_before


def test_fallback_two_step_rename_and_rollback(tmp_path: Path, monkeypatch):
    live = init_live(tmp_path)
    before = tree_bytes(live)
    monkeypatch.setattr(pr, "_rename_exchange", lambda a, b: False)

    src = tmp_path / "src"
    make_region(src, "alpha", center=(-1.6, 55.0), tag="v2")
    make_region(src, "beta", center=(-1.35, 55.0), tag="v2")

    # Halfway failure rolls back cleanly under fallback rename too
    def fail_on_beta(kind: str, name: str) -> None:
        if kind == "region" and name == "beta":
            raise OSError("boom")

    with pytest.raises(pr.PublishError, match="automatically rolled back"):
        pr.publish_regions(from_dir=src, to_dir=live, before_swap=fail_on_beta)
    assert tree_bytes(live) == before

    # Happy path succeeds under fallback rename
    res = pr.publish_regions(from_dir=src, to_dir=live)
    assert res.changed is True
    assert json.loads((live / "alpha" / "meta.json").read_text())["sources"]["tag"] == "v2"


def test_cli_flags_and_missing_region_errors(tmp_path: Path, capsys):
    live = init_live(tmp_path)
    src = tmp_path / "src"
    make_region(src, "alpha", center=(-1.6, 55.0), counts={"freestyle5": 1, "cine5": 10, "cine85": 10}, tag="v2")
    make_region(src, "beta", center=(-1.35, 55.0), tag="v2")

    # Missing requested region
    assert pr.main(["--from", str(src), "--to", str(live), "--regions", "nonexistent"]) != 0
    assert "not found in --from" in capsys.readouterr().err

    # --only-scenes without --scenes
    assert pr.main(["--to", str(live), "--only-scenes"]) != 0
    assert "--only-scenes requires --scenes" in capsys.readouterr().err

    # Comma-separated --regions and --accept
    rc = pr.main(["--from", str(src), "--to", str(live), "--regions", "alpha,beta", "--accept", "alpha"])
    assert rc == 0
    assert len(json.loads((live / "alpha" / "spots_freestyle5.geojson").read_text())["features"]) == 1



# ---------------------------------------------------------------- Borders (Requirement 1)

OPEN_WORLD_ROOT = Path("/home/tnv/apps/fpv-spotter-wt/open-world")


def test_owner_of_matches_open_world_on_random_points(monkeypatch):
    if not (OPEN_WORLD_ROOT / "spotfinder" / "export.py").is_file():
        pytest.skip("open-world reference tree not present")

    import random
    import tomllib

    open_world_str = str(OPEN_WORLD_ROOT)
    inserted = False
    if open_world_str not in sys.path:
        sys.path.insert(0, open_world_str)
        inserted = True
    try:
        from spotfinder import config as ow_config
        from spotfinder import export as ow_export
    finally:
        if inserted and open_world_str in sys.path:
            sys.path.remove(open_world_str)

    # Build a representative list of overlapping hand-made and grid regions from config.
    hand_raw = tomllib.loads((OPEN_WORLD_ROOT / "config" / "regions.toml").read_text(encoding="utf-8"))
    grid_raw = tomllib.loads((OPEN_WORLD_ROOT / "config" / "regions_grid.toml").read_text(encoding="utf-8"))
    sample_grid = ["gny82", "gnt80", "gny46", "gse28", "gse68", "gse20", "gse64", "gse60", "gsd84", "gsd88"]

    regions: list[dict] = []
    for key, val in hand_raw.items():
        r = ow_config.Region(key, val["name"], tuple(int(v) for v in val["bbox"]))
        cx, cy = ow_config.bng_to_lonlat((r.bbox[0] + r.bbox[2]) / 2, (r.bbox[1] + r.bbox[3]) / 2)
        regions.append({
            "key": key,
            "name": r.name,
            "center": [round(cx, 5), round(cy, 5)],
            "bbox": [round(v, 5) for v in r.lonlat_bbox()],
            "bbox_bng": list(r.bbox),
            "hand": True,
        })
    for key in sample_grid:
        val = grid_raw[key]
        r = ow_config.Region(key, val["name"], tuple(int(v) for v in val["bbox"]))
        cx, cy = ow_config.bng_to_lonlat((r.bbox[0] + r.bbox[2]) / 2, (r.bbox[1] + r.bbox[3]) / 2)
        regions.append({
            "key": key,
            "name": r.name,
            "center": [round(cx, 5), round(cy, 5)],
            "bbox": [round(v, 5) for v in r.lonlat_bbox()],
            "bbox_bng": list(r.bbox),
            "hand": False,
        })

    # Include random points across the North of England (covering hand/hand, hand/grid, grid/grid seams and outside)
    rng = random.Random(20261224)
    pts = [(rng.uniform(-2.7, -0.7), rng.uniform(53.1, 55.6)) for _ in range(600)]
    # Also test deliberate seam/border points (tilted BNG edge, half-open BNG edge, hand-vs-grid overlap)
    pts.extend([
        (-1.7000, 53.5680),
        (-1.7755, 53.5685),
        (-1.5730, 54.8620),
        (-1.5730, 54.8260),
        (-0.1278, 51.5074),
    ])

    for lon, lat in pts:
        assert pr.owner_of(regions, lon, lat) == ow_export.owner_of(regions, lon, lat), (
            f"owner_of mismatch at ({lon}, {lat})"
        )

    # Pure-Python Helmert fallback (without pyproj) agrees on points away from sub-millimetre borders
    monkeypatch.setattr(pr, "_TO_BNG_TRANSFORMER", False)
    for lon, lat in pts:
        assert pr.owner_of(regions, lon, lat) == ow_export.owner_of(regions, lon, lat), (
            f"Helmert fallback owner_of mismatch at ({lon}, {lat})"
        )


def test_borders_hand_beats_grid_tilted_edge_and_regions_json_fields(tmp_path: Path):
    live = tmp_path / "live"
    live.mkdir()
    src = tmp_path / "src"

    # Real overlapping BNG boxes: Sheffield (hand) and gse20 (grid)
    shef_bng = [415000, 370000, 455000, 410000]
    gse20_bng = [405000, 385000, 445000, 425000]
    make_region(
        src, "sheffield", name="Sheffield", center=(-1.475, 53.40566), half_deg=0.31,
        bbox_bng=shef_bng, counts={p: 2 for p in PROFILES}, with_bandos=True, tag="v1",
    )
    make_region(
        src, "gse20", name="Grid SE20", center=(-1.62423, 53.54105), half_deg=0.31,
        bbox_bng=gse20_bng, counts={p: 2 for p in PROFILES}, with_bandos=True, tag="v1",
    )

    # Place spots at exact seam test coordinates:
    # - (-1.7000, 53.5680): in Sheffield/gse20 overlap, much closer to gse20's centre -> Sheffield MUST win (hand > grid)
    # - (-1.7755, 53.5685): inside Sheffield's lon/lat bbox, outside Sheffield's tilted BNG box, inside gse20 -> gse20 MUST win
    for key in ("sheffield", "gse20"):
        for prof in PROFILES:
            sp_p = src / key / f"spots_{prof}.geojson"
            gj = json.loads(sp_p.read_text(encoding="utf-8"))
            gj["features"][0]["geometry"]["coordinates"] = [-1.7000, 53.5680]
            gj["features"][1]["geometry"]["coordinates"] = [-1.7755, 53.5685]
            sp_p.write_text(json.dumps(gj, separators=(",", ":")), encoding="utf-8")
        bp = src / key / "bandos.geojson"
        bgj = json.loads(bp.read_text(encoding="utf-8"))
        bgj["features"][0]["geometry"]["coordinates"] = [-1.7000, 53.5680]
        bp.write_text(json.dumps(bgj, separators=(",", ":")), encoding="utf-8")

    res = pr.publish_regions(from_dir=src, to_dir=live)
    assert res.changed is True

    # regions.json includes bbox_bng and hand, matching export.write_regions_index
    regs = json.loads((live / "regions.json").read_text(encoding="utf-8"))
    by_key = {r["key"]: r for r in regs}
    assert set(by_key) == {"sheffield", "gse20"}
    assert by_key["sheffield"]["bbox_bng"] == shef_bng
    assert by_key["sheffield"]["hand"] is True
    assert by_key["gse20"]["bbox_bng"] == gse20_bng
    assert by_key["gse20"]["hand"] is False

    # Each region's dots_* keeps ONLY the spot it owns under seams/export.owner_of
    for prof in PROFILES:
        sh_dots = json.loads((live / "sheffield" / f"dots_{prof}.json").read_text(encoding="utf-8"))
        g_dots = json.loads((live / "gse20" / f"dots_{prof}.json").read_text(encoding="utf-8"))
        assert len(sh_dots) == 1 and sh_dots[0][0] == -1.7 and sh_dots[0][1] == 53.568
        assert len(g_dots) == 1 and g_dots[0][0] == -1.7755 and g_dots[0][1] == 53.5685
        # Verify exact national_<prof>.json schema: {"regions": [...], "spots": [[lon, lat, score, ri, id, title], ...]}
        nat = json.loads((live / f"national_{prof}.json").read_text(encoding="utf-8"))
        assert nat["regions"] == [r["key"] for r in regs]
        assert len(nat["spots"]) == 2
        assert all(len(row) == 6 for row in nat["spots"])
        sh_idx = nat["regions"].index("sheffield")
        g_idx = nat["regions"].index("gse20")
        assert {(row[0], row[3]) for row in nat["spots"]} == {(-1.7, sh_idx), (-1.7755, g_idx)}

    # national_bandos.json deduplicates overlap using owner_of (Sheffield owns the overlap bando)
    nb = json.loads((live / "national_bandos.json").read_text(encoding="utf-8"))
    assert nb["regions"] == [r["key"] for r in regs]
    assert len(nb["bandos"]) == 1
    assert len(nb["bandos"][0]) == 9
    assert nb["bandos"][0][2] == nb["regions"].index("sheffield")
    assert nb["bandos"][0][8] == "w100"

    # Exact distance tie between two hand regions breaks by listing order
    tie_regs = [
        {"key": "first", "bbox_bng": [400000, 500000, 440000, 540000], "hand": True},
        {"key": "second", "bbox_bng": [400000, 500000, 440000, 540000], "hand": True},
    ]
    assert pr.owner_of(tie_regs, -1.7, 54.5) == 0


# ---------------------------------------------------------------- Simulator data (Requirement 2)

def test_rescore_prunes_stale_scenes_and_ground_and_keeps_world(tmp_path: Path, capsys):
    live = tmp_path / "live"
    live.mkdir()
    src1 = tmp_path / "src1"
    # 20 previews: 19 spots (0-0 .. 18-0) + 1 bando (b-w100)
    make_region(src1, "alpha", counts={p: 19 for p in PROFILES}, id_offset=0, with_bandos=True, tag="v1")
    scenes1 = tmp_path / "scenes1"
    (scenes1 / "alpha").mkdir(parents=True)
    for p in (src1 / "alpha" / "previews").glob("*.png"):
        (scenes1 / "alpha" / f"{p.stem}.json").write_text('{"v":1,"ground":1}', encoding="utf-8")
    world1 = tmp_path / "world1"
    make_world_dir(world1, "alpha", rev="2612201200", tag="w1")

    # Initial publish with scenes + world
    res1 = pr.publish_regions(from_dir=src1, to_dir=live, scenes_dir=scenes1, world_dir=world1)
    assert res1.changed is True
    # Also install painted ground/*.webp matching all 20 previews
    (live / "alpha" / "ground").mkdir(parents=True)
    for p in (live / "alpha" / "previews").glob("*.png"):
        (live / "alpha" / "ground" / f"{p.stem}.webp").write_bytes(b"RIFFwebp")

    initial_world_rev = json.loads((live / "alpha" / "world" / "index.json").read_text(encoding="utf-8"))["rev"]
    assert initial_world_rev != "2612201200"
    assert json.loads((live / "alpha" / "meta.json").read_text(encoding="utf-8"))["sources"]["scene3d"] is True
    assert json.loads((live / "alpha" / "meta.json").read_text(encoding="utf-8"))["sources"]["world"] == 1
    capsys.readouterr()

    # Re-score 1: id_offset=1 drops 0-0 and adds 19-0 -> 19 of 20 previews still match (95.0% >= 95%)
    # Source has NO scene/, NO ground/, NO world/, NO sources.scene3d, NO sources.world.
    src2 = tmp_path / "src2"
    make_region(src2, "alpha", counts={p: 19 for p in PROFILES}, id_offset=1, with_bandos=True, tag="v2")

    pr.publish_regions(from_dir=src2, to_dir=live, dry_run=True)
    plan_out = capsys.readouterr().out
    assert "keep 19 from live, drop 1 stale (19/20 = 95.0%)" in plan_out
    assert "sources.scene3d kept on (true)" in plan_out
    assert "ground/: keep 19 from live, drop 1 stale" in plan_out
    assert f"world/:  keep 3 tiles from live (rev={initial_world_rev}); sources.world kept on (1)" in plan_out

    res2 = pr.publish_regions(from_dir=src2, to_dir=live)
    assert res2.changed is True
    assert not (live / "alpha" / "scene" / "0-0.json").exists()
    assert not (live / "alpha" / "ground" / "0-0.webp").exists()
    assert len(list((live / "alpha" / "scene").glob("*.json"))) == 19
    assert len(list((live / "alpha" / "ground").glob("*.webp"))) == 19
    meta2 = json.loads((live / "alpha" / "meta.json").read_text(encoding="utf-8"))
    assert meta2["sources"]["scene3d"] is True
    assert meta2["sources"]["world"] == 1
    # World rev and files stayed completely intact
    assert json.loads((live / "alpha" / "world" / "index.json").read_text(encoding="utf-8"))["rev"] == initial_world_rev
    assert (live / "alpha" / "world" / "1266_1711.json").is_file()
    off2 = json.loads((live / "alpha" / "offline.json").read_text(encoding="utf-8"))
    assert not any(f.split("/", 1)[0] in ("scene", "ground", "world", "previews") for f in off2["files"])
    capsys.readouterr()

    # Re-score 2: id_offset=3 drops 1-0 and 2-0 too -> 17 of 20 previews match (85.0% < 95%)
    # scene3d MUST switch on -> off explicitly, while world/ and sources.world stay KEPT!
    src3 = tmp_path / "src3"
    make_region(src3, "alpha", counts={p: 19 for p in PROFILES}, id_offset=3, with_bandos=True, tag="v3")

    pr.publish_regions(from_dir=src3, to_dir=live, dry_run=True)
    plan_out3 = capsys.readouterr().out
    assert "keep 17 from live, drop 2 stale (17/20 = 85.0%)" in plan_out3
    assert "sources.scene3d switched on -> off (false)" in plan_out3
    assert "sources.world kept on (1)" in plan_out3

    res3 = pr.publish_regions(from_dir=src3, to_dir=live)
    assert res3.changed is True
    assert len(list((live / "alpha" / "scene").glob("*.json"))) == 17
    assert len(list((live / "alpha" / "ground").glob("*.webp"))) == 17
    meta3 = json.loads((live / "alpha" / "meta.json").read_text(encoding="utf-8"))
    assert meta3["sources"]["scene3d"] is False
    assert meta3["sources"]["world"] == 1
    assert json.loads((live / "alpha" / "world" / "index.json").read_text(encoding="utf-8"))["rev"] == initial_world_rev

    # Re-score 3: if live had sources.world=1 with NO world/ folder, flag is explicitly switched off (never lost silently)
    import shutil
    shutil.rmtree(live / "alpha" / "world")
    capsys.readouterr()
    src4 = tmp_path / "src4"
    make_region(src4, "alpha", counts={p: 19 for p in PROFILES}, id_offset=3, with_bandos=True, tag="v4")
    pr.publish_regions(from_dir=src4, to_dir=live, dry_run=True)
    plan_out4 = capsys.readouterr().out
    assert "world/:  none; sources.world switched on -> off (0)" in plan_out4
    pr.publish_regions(from_dir=src4, to_dir=live)
    meta4 = json.loads((live / "alpha" / "meta.json").read_text(encoding="utf-8"))
    assert meta4["sources"]["world"] == 0


# ---------------------------------------------------------------- --world (Requirement 3)

def test_world_validation_fresh_rev_flag_and_only_world(tmp_path: Path, capsys):
    live = init_live(tmp_path)
    # Give alpha existing scene/ + scene3d so we confirm --only-world preserves them untouched
    scenes = tmp_path / "scenes"
    (scenes / "alpha").mkdir(parents=True)
    for p in (live / "alpha" / "previews").glob("*.png"):
        (scenes / "alpha" / f"{p.stem}.json").write_text('{"v":1}', encoding="utf-8")
    pr.publish_regions(from_dir=None, to_dir=live, scenes_dir=scenes, only_scenes=True)
    assert json.loads((live / "alpha" / "meta.json").read_text(encoding="utf-8"))["sources"]["scene3d"] is True
    before = tree_bytes(live)

    # 1. Missing index.json -> STOP
    w_no_idx = tmp_path / "w_no_idx"
    (w_no_idx / "alpha").mkdir(parents=True)
    with pytest.raises(pr.PublishError, match="missing index.json"):
        pr.publish_regions(from_dir=None, to_dir=live, world_dir=w_no_idx, only_world=True)
    assert tree_bytes(live) == before

    # 2. Missing square listed in index.json -> STOP
    w_miss_sq = tmp_path / "w_miss_sq"
    make_world_dir(w_miss_sq, "alpha")
    (w_miss_sq / "alpha" / "1266_1712.json").unlink()
    with pytest.raises(pr.PublishError, match="missing 1 square"):
        pr.publish_regions(from_dir=None, to_dir=live, world_dir=w_miss_sq, only_world=True)
    assert tree_bytes(live) == before

    # 3. Square with NaN -> STOP
    w_nan = tmp_path / "w_nan"
    make_world_dir(w_nan, "alpha")
    (w_nan / "alpha" / "1266_1711.json").write_text('{"v":1,"g":[NaN]}', encoding="utf-8")
    with pytest.raises(pr.PublishError, match="disallowed JSON constant: NaN"):
        pr.publish_regions(from_dir=None, to_dir=live, world_dir=w_nan, only_world=True)
    assert tree_bytes(live) == before

    # 4. Missing far.png referenced by index.json -> STOP
    w_no_far = tmp_path / "w_no_far"
    make_world_dir(w_no_far, "alpha")
    (w_no_far / "alpha" / "far.png").unlink()
    with pytest.raises(pr.PublishError, match="missing far file"):
        pr.publish_regions(from_dir=None, to_dir=live, world_dir=w_no_far, only_world=True)
    assert tree_bytes(live) == before

    # 5. Valid --world with negative tile coordinate (Cornwall BNG) via --only-world
    w_ok = tmp_path / "w_ok"
    make_world_dir(w_ok, "alpha", tiles=["1266_1711", "1266_-1", "1267_1711"], rev="oldrev", tag="w1")

    capsys.readouterr()
    rc_dry = pr.main(["--to", str(live), "--world", str(w_ok), "--only-world", "--dry-run"])
    dry_out = capsys.readouterr().out
    assert rc_dry == 0
    assert "world/:  install 3 tiles from --world" in dry_out
    assert "sources.world set on (1)" in dry_out
    assert tree_bytes(live) == before

    rc1 = pr.main(["--to", str(live), "--world", str(w_ok), "--only-world"])
    assert rc1 == 0
    meta1 = json.loads((live / "alpha" / "meta.json").read_text(encoding="utf-8"))
    assert meta1["sources"]["world"] == 1
    assert type(meta1["sources"]["world"]) is int
    assert meta1["sources"]["scene3d"] is True
    assert len(list((live / "alpha" / "scene").glob("*.json"))) > 0
    idx1 = json.loads((live / "alpha" / "world" / "index.json").read_text(encoding="utf-8"))
    rev1 = idx1["rev"]
    assert isinstance(rev1, str) and rev1 and rev1 != "oldrev"
    assert (live / "alpha" / "world" / "1266_-1.json").is_file()
    assert (live / "alpha" / "world" / "far.png").is_file()
    # offline.json must exclude world/
    off = json.loads((live / "alpha" / "offline.json").read_text(encoding="utf-8"))
    assert not any(f.startswith("world/") for f in off["files"])
    # Source world/index.json was NEVER modified
    assert json.loads((w_ok / "alpha" / "index.json").read_text(encoding="utf-8"))["rev"] == "oldrev"

    # 6. Second --only-world install stamps a brand-new rev distinct from rev1 even inside the same second
    res2 = pr.publish_regions(from_dir=None, to_dir=live, world_dir=w_ok, only_world=True)
    assert res2.changed is True
    rev2 = json.loads((live / "alpha" / "world" / "index.json").read_text(encoding="utf-8"))["rev"]
    assert rev2 != rev1 and rev2 != "oldrev"

    # 7. CLI error guards
    assert pr.main(["--to", str(live), "--only-world"]) != 0
    assert "--only-world requires --world" in capsys.readouterr().err
    assert pr.main(["--to", str(live), "--scenes", str(scenes), "--world", str(w_ok), "--only-scenes"]) != 0
    assert "--world cannot be combined with --only-scenes" in capsys.readouterr().err


# ---------------------------------------------------------------- Hard links & scale (Requirement 4)

def test_hardlinks_never_mutated_for_simulator_folders_and_many_squares(tmp_path: Path):
    live = init_live(tmp_path)

    # Create a 500-square world/ source + a hard-linked twin to prove source is never mutated
    tiles = [f"{1200 + (i // 25)}_{1700 + (i % 25)}" for i in range(500)]
    w_src = tmp_path / "w_src"
    make_world_dir(w_src, "alpha", tiles=tiles, rev="src-rev", tag="w1")
    w_src_twin = tmp_path / "w_src_twin"
    hardlink_tree(w_src, w_src_twin)
    w_src_before = tree_bytes(w_src_twin)

    # Create scenes source + hard-linked twin
    sc_src = tmp_path / "sc_src"
    (sc_src / "alpha").mkdir(parents=True)
    for p in (live / "alpha" / "previews").glob("*.png"):
        (sc_src / "alpha" / f"{p.stem}.json").write_text('{"v":1,"ground":1}', encoding="utf-8")
    sc_src_twin = tmp_path / "sc_src_twin"
    hardlink_tree(sc_src, sc_src_twin)
    sc_src_before = tree_bytes(sc_src_twin)

    # Snapshot live via hard links (like staging mirror) BEFORE installing world + scenes
    mirror1 = tmp_path / "mirror1"
    hardlink_tree(live, mirror1)
    mirror1_before = tree_bytes(mirror1)

    res1 = pr.publish_regions(
        from_dir=None, to_dir=live,
        scenes_dir=sc_src, world_dir=w_src,
        only_scenes=True, only_world=True,
    )
    assert res1.changed is True
    assert tree_bytes(mirror1) == mirror1_before
    assert tree_bytes(w_src_twin) == w_src_before
    assert tree_bytes(sc_src_twin) == sc_src_before

    # Modified index.json and meta.json got brand-new inodes; squares share inodes with w_src
    assert (live / "alpha" / "world" / "index.json").stat().st_ino != (w_src / "alpha" / "index.json").stat().st_ino
    assert (live / "alpha" / "meta.json").stat().st_ino != (mirror1 / "alpha" / "meta.json").stat().st_ino
    assert (live / "alpha" / "world" / f"{tiles[0]}.json").stat().st_ino == (w_src / "alpha" / f"{tiles[0]}.json").stat().st_ino
    assert (live / "alpha" / "world" / f"{tiles[-1]}.json").stat().st_ino == (w_src / "alpha" / f"{tiles[-1]}.json").stat().st_ino
    assert (live / "beta" / "meta.json").stat().st_ino == (mirror1 / "beta" / "meta.json").stat().st_ino

    # Add ground/*.webp to live, then take a second hard-linked mirror and run a re-score (--from)
    (live / "alpha" / "ground").mkdir(parents=True)
    for p in (live / "alpha" / "previews").glob("*.png"):
        (live / "alpha" / "ground" / f"{p.stem}.webp").write_bytes(b"RIFFwebp-v1")
    mirror2 = tmp_path / "mirror2"
    hardlink_tree(live, mirror2)
    mirror2_before = tree_bytes(mirror2)

    src_v2 = tmp_path / "src_v2"
    make_region(src_v2, "alpha", counts={p: 10 for p in PROFILES}, id_offset=1, tag="v2")
    src_v2_twin = tmp_path / "src_v2_twin"
    hardlink_tree(src_v2, src_v2_twin)
    src_v2_before = tree_bytes(src_v2_twin)

    res2 = pr.publish_regions(from_dir=src_v2, to_dir=live, regions=["alpha"])
    assert res2.changed is True
    assert tree_bytes(mirror2) == mirror2_before
    assert tree_bytes(src_v2_twin) == src_v2_before

    # Kept world squares & kept scene/ground files still share inodes with mirror2 (zero-copy hard links)
    assert (live / "alpha" / "world" / "index.json").stat().st_ino == (mirror2 / "alpha" / "world" / "index.json").stat().st_ino
    assert (live / "alpha" / "world" / f"{tiles[0]}.json").stat().st_ino == (mirror2 / "alpha" / "world" / f"{tiles[0]}.json").stat().st_ino
    assert (live / "alpha" / "scene" / "1-0.json").stat().st_ino == (mirror2 / "alpha" / "scene" / "1-0.json").stat().st_ino
    assert (live / "alpha" / "ground" / "1-0.webp").stat().st_ino == (mirror2 / "alpha" / "ground" / "1-0.webp").stat().st_ino
    # Updated meta.json has a brand-new inode; stale 0-0 scene/ground dropped from live without touching mirror2
    assert (live / "alpha" / "meta.json").stat().st_ino != (mirror2 / "alpha" / "meta.json").stat().st_ino
    assert not (live / "alpha" / "scene" / "0-0.json").exists()
    assert not (live / "alpha" / "ground" / "0-0.webp").exists()
    assert (mirror2 / "alpha" / "scene" / "0-0.json").is_file()
    assert (mirror2 / "alpha" / "ground" / "0-0.webp").is_file()
