"""Turn what people do in the app into evidence the pipeline can use: `python -m spotfinder feedback-export`.

Reads the API's SQLite (server/spotter_api/db.py) READ-ONLY and writes, per region:

- `config/ratings/<region>.json`: `{"ratings": {"<profile>/<r>-<c>": {"v": +1|-1, ...}}}`, the format
  `pipeline.load_ratings` reads, so the crowd's thumbs steer taste like your own exported ones do.
- `config/feedback/<region>.json`: ground-truth flags ("clear", "nodrones", "fenced", "busy") and the vote
  counts per spot, for `evaluate` and `fit` to use as evidence.

Nothing personal leaves the database: no emails, usernames, profile ids, IP hashes or free text (notes
and review words are never read). Votes are first collapsed to one per person per spot, then a spot only
appears once at least `min_people` different people said something about it, and the output holds only
counts. Profile ids and IP hashes are used in memory to tell people apart and are then dropped.

What counts as a vote, per person per spot (their signals summed, then the sign taken):
  rating  v = +1 / -1 (the thumbs)                                   -> +1 / -1
  review  stars >= 4 / stars <= 2 (3 is neutral)                     -> +1 / -1
  saved   on the "been" list or a favourite (they went, or love it)  -> +1   ("want to go" is not evidence)

Spot ids in the app are the score grid cell "<r>-<c>" (export.py), synced as k = "<drone>/<r>-<c>" with the
region in its own column; the drone is the profile key. Ids that aren't cells (your own places, seeds) are
mapped through the item's stored `ll` [lon, lat] when it has one, else skipped.

Cron (on the server, from the repo, once it has a venv with the pipeline's deps; the DB path is the
API's data volume; the output is then committed/rsynced to wherever `score` runs):
    cd ~/fpv-spot-finder && .venv/bin/python -m spotfinder feedback-export \
        --db ~/fpv-spot-finder-data/spotter.db --min-people 2
"""

from __future__ import annotations

import json
import logging
import os
import re
import sqlite3
import tempfile
import time
from collections import defaultdict
from pathlib import Path

from . import export, scoring
from .config import CONFIG_DIR, Region, lonlat_to_bng, load_regions

log = logging.getLogger(__name__)

FLAGS = ("clear", "nodrones", "fenced", "busy")
FLAG_MEANING = {"clear": +1, "nodrones": -1, "fenced": -1, "busy": 0}  # for evidence; busy is a when, not a where
CELL_RE = re.compile(r"^(\d{1,5})-(\d{1,5})$")
SOURCE = "feedback-export"


def _connect_ro(db_path: Path) -> sqlite3.Connection:
    # mode=ro: never writes, never creates. Works on a WAL database as long as its -shm is readable.
    c = sqlite3.connect(f"file:{Path(db_path).resolve()}?mode=ro", uri=True, timeout=10)
    c.row_factory = sqlite3.Row
    return c


def _grid_shape(region: Region) -> tuple[int, int]:
    xmin, ymin, xmax, ymax = region.bbox
    return int((ymax - ymin) // export.CELL), int((xmax - xmin) // export.CELL)


def spot_cell(region: Region, spot_id: str, ll=None) -> tuple[int, int] | None:
    """The score-grid cell a spot id refers to, or None if it isn't one in this region."""
    H, W = _grid_shape(region)
    m = CELL_RE.match(spot_id or "")
    if m:
        rc = int(m[1]), int(m[2])
    elif isinstance(ll, (list, tuple)) and len(ll) == 2 and all(isinstance(v, (int, float)) for v in ll):
        rc = export.cell_of(region, lonlat_to_bng(float(ll[0]), float(ll[1])))
    else:
        return None
    return rc if 0 <= rc[0] < H and 0 <= rc[1] < W else None


def _vote(kind: str, value: dict) -> int:
    if kind == "rating":
        v = value.get("v")
        return (v > 0) - (v < 0) if isinstance(v, (int, float)) else 0
    if kind == "review":
        s = value.get("stars")
        return 0 if not isinstance(s, int) else 1 if s >= 4 else -1 if s <= 2 else 0
    if kind == "saved":
        return 1 if value.get("list") == "been" or value.get("fav") else 0
    return 0


def collect(db_path: Path, regions: dict[str, Region] | None = None, max_flag_age_days: float = 365,
            now: float | None = None) -> dict[str, dict[str, dict]]:
    """{region: {"<profile>/<r>-<c>": {"votes": {person: sum}, "flags": {flag: {person}}}}} (in memory only)."""
    regions = load_regions() if regions is None else regions
    now = time.time() if now is None else now
    acc: dict[str, dict[str, dict]] = defaultdict(lambda: defaultdict(lambda: {"votes": defaultdict(int),
                                                                              "flags": defaultdict(set)}))
    with _connect_ro(db_path) as c:
        tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        if "items" in tables:
            # only the columns needed; `value` is parsed for its numbers and position, never kept
            for row in c.execute("SELECT profile_id, region, kind, k, value FROM items "
                                 "WHERE kind IN ('rating', 'review', 'saved') AND value != 'null'"):
                region = regions.get(row["region"])
                profile, _, spot = row["k"].partition("/")
                if region is None or profile not in scoring.PROFILES:
                    continue
                try:
                    value = json.loads(row["value"])
                except (TypeError, ValueError):
                    continue
                if not isinstance(value, dict):
                    continue
                rc = spot_cell(region, spot, value.get("ll"))
                v = _vote(row["kind"], value)
                if rc is None or not v:
                    continue
                acc[region.key][f"{profile}/{rc[0]}-{rc[1]}"]["votes"][("p", row["profile_id"])] += v
        if "spot_flags" in tables:
            cutoff = now - max_flag_age_days * 86400
            for row in c.execute("SELECT region, drone, spot, flag, ip_hash, profile_id FROM spot_flags WHERE created > ?",
                                 (cutoff,)):
                region = regions.get(row["region"])
                if region is None or row["drone"] not in scoring.PROFILES or row["flag"] not in FLAGS:
                    continue
                rc = spot_cell(region, row["spot"])
                if rc is None:
                    continue
                who = ("p", row["profile_id"]) if row["profile_id"] is not None else ("ip", row["ip_hash"])
                acc[region.key][f"{row['drone']}/{rc[0]}-{rc[1]}"]["flags"][row["flag"]].add(who)
    return acc


def aggregate(acc: dict[str, dict[str, dict]], min_people: int = 2, min_margin: int = 1) -> dict[str, dict]:
    """Per region: anonymous counts per spot, and the crowd's net thumb where it's clear enough.

    A spot is kept only if at least `min_people` different people voted on or flagged it. Its rating is the
    sign of (people up - people down) when that margin is at least `min_margin`."""
    out = {}
    for region, spots in acc.items():
        ratings, evidence = {}, {}
        for key, s in sorted(spots.items()):
            up = sum(1 for v in s["votes"].values() if v > 0)
            down = sum(1 for v in s["votes"].values() if v < 0)
            flags = {f: len(s["flags"].get(f, ())) for f in FLAGS}
            people = {who for who, v in s["votes"].items() if v} | {w for ws in s["flags"].values() for w in ws}
            if len(people) < min_people:
                continue
            net = up - down
            if up + down >= min_people and abs(net) >= min_margin:
                ratings[key] = {"v": 1 if net > 0 else -1, "up": up, "down": down, "src": "app"}
            evidence[key] = {"up": up, "down": down, "flags": flags, "people": len(people),
                             "verdict": _verdict(up, down, flags)}
        out[region] = {"ratings": ratings, "evidence": evidence}
    return out


def _verdict(up: int, down: int, flags: dict[str, int]) -> int:
    """+1 a place people say is good to fly, -1 one they say isn't (no drones / fenced off / thumbs down)."""
    s = up - down + sum(FLAG_MEANING[f] * n for f, n in flags.items())
    return (s > 0) - (s < 0)


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name, suffix=".tmp")
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, indent=1, sort_keys=True)
    os.replace(tmp, path)


def write(agg: dict[str, dict], ratings_dir: Path, evidence_dir: Path, regions: dict[str, Region],
          min_people: int) -> list[Path]:
    """Write the files. Hand-exported ratings already in a region's file are kept: only entries this tool
    wrote before (src = "app") are replaced, and a hand-made thumb on the same spot wins."""
    written = []
    for key in regions:
        got = agg.get(key, {"ratings": {}, "evidence": {}})
        rpath = ratings_dir / f"{key}.json"
        old = json.loads(rpath.read_text()) if rpath.exists() else {}
        mine = {k: v for k, v in old.get("ratings", {}).items() if not (isinstance(v, dict) and v.get("src") == "app")}
        if got["ratings"] or old:
            merged = {**got["ratings"], **mine}
            _write_json(rpath, {**{k: v for k, v in old.items() if k != "ratings"}, "ratings": merged,
                                "app_export": {"by": SOURCE, "min_people": min_people, "n": len(got["ratings"])}})
            written.append(rpath)
        if got["evidence"] or (evidence_dir / f"{key}.json").exists():
            _write_json(evidence_dir / f"{key}.json", {"by": SOURCE, "min_people": min_people, "flags": list(FLAGS),
                                                       "spots": got["evidence"]})
            written.append(evidence_dir / f"{key}.json")
    return written


def run(db_path: Path, ratings_dir: Path | None = None, evidence_dir: Path | None = None, min_people: int = 2,
        min_margin: int = 1, max_flag_age_days: float = 365, regions: dict[str, Region] | None = None) -> dict:
    regions = load_regions() if regions is None else regions
    ratings_dir = ratings_dir or CONFIG_DIR / "ratings"
    evidence_dir = evidence_dir or CONFIG_DIR / "feedback"
    agg = aggregate(collect(db_path, regions, max_flag_age_days), min_people, min_margin)
    for path in write(agg, ratings_dir, evidence_dir, regions, min_people):
        log.info("wrote %s", path)
    log.info("feedback: %s", {k: (len(v["ratings"]), len(v["evidence"])) for k, v in agg.items()} or "nothing over the minimum")
    return agg


def load_evidence(region: Region) -> dict[str, tuple[list, list]]:
    """The exported ground truth as {profile: (good cells, bad cells)}, for evaluate/fit."""
    path = CONFIG_DIR / "feedback" / f"{region.key}.json"
    if not path.exists():
        return {}
    out: dict[str, tuple[list, list]] = {}
    for k, s in json.loads(path.read_text()).get("spots", {}).items():
        profile, _, spot = k.partition("/")
        m = CELL_RE.match(spot)
        if profile in scoring.PROFILES and m and s.get("verdict"):
            out.setdefault(profile, ([], []))[0 if s["verdict"] > 0 else 1].append((int(m[1]), int(m[2])))
    return out
