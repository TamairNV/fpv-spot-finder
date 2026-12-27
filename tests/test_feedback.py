"""feedback-export: the app DB -> anonymous ratings and ground-truth evidence."""

import importlib.util
import json
import sqlite3
import time
from pathlib import Path

from spotfinder import export, feedback, pipeline
from spotfinder.config import Region, bng_to_lonlat

ROOT = Path(__file__).resolve().parent.parent


def _schema() -> str:
    spec = importlib.util.spec_from_file_location("spotter_db", ROOT / "server" / "spotter_api" / "db.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.SCHEMA  # the API's own schema, so the test breaks if it changes under us


REGION = Region(key="testville", name="Testville", bbox=(400000, 500000, 410000, 510000), osm=[])
EMAILS = [f"person{i}@example.com" for i in range(6)]


def _db(tmp_path: Path) -> Path:
    path = tmp_path / "spotter.db"
    c = sqlite3.connect(path)
    c.executescript(_schema())
    now = time.time()
    for pid, email in enumerate(EMAILS, start=1):
        c.execute("INSERT INTO profiles (id, created) VALUES (?, ?)", (pid, now))
        c.execute("INSERT INTO accounts (profile_id, username, email, pw, verified, created) VALUES (?, ?, ?, 'x', 1, ?)",
                  (pid, f"pilot_{pid}", email, now))
    rev = 0

    def item(pid, kind, k, value, region="testville"):
        nonlocal rev
        rev += 1
        c.execute("INSERT OR REPLACE INTO items (profile_id, region, kind, k, value, t, rev) VALUES (?, ?, ?, ?, ?, ?, ?)",
                  (pid, region, kind, k, json.dumps(value), now * 1000, rev))

    # 12-34 freestyle: three people like it (thumb, thumb, "been" + fav), one doesn't -> +1
    item(1, "rating", "freestyle5/12-34", {"v": 1, "t": 1, "title": "Secret field by pilot_1's house", "ll": [0, 0]})
    item(2, "rating", "freestyle5/12-34", {"v": 1, "t": 1})
    item(3, "saved", "freestyle5/12-34", {"list": "been", "fav": True, "t": 1})
    item(4, "rating", "freestyle5/12-34", {"v": -1, "t": 1})
    # the same person saying it twice is still one person
    item(1, "review", "freestyle5/12-34", {"stars": 5, "text": "my email is person1@example.com"})
    # 50-60 cine5: one person only -> under the minimum, not exported
    item(5, "rating", "cine5/50-60", {"v": 1})
    # 70-80 cine85: two thumbs down (one via a 1-star review) -> -1
    item(5, "rating", "cine85/70-80", {"v": -1})
    item(6, "review", "cine85/70-80", {"stars": 1, "text": "security chased us"})
    # "want to go" is not evidence; a deleted item is not either
    item(5, "saved", "freestyle5/90-90", {"list": "want"})
    item(6, "saved", "freestyle5/90-90", {"list": "want"})
    c.execute("INSERT INTO items VALUES (2, 'testville', 'rating', 'freestyle5/90-90', 'null', 1, 99)")
    item(3, "rating", "freestyle5/90-90", {"v": 1})
    # a place of your own (not a grid id) mapped through its ll; an unknown region and drone are ignored
    x, y = export.cell_center(REGION, 100, 150)
    item(1, "rating", "freestyle5/mine-abc", {"v": 1, "ll": list(bng_to_lonlat(x, y))})
    item(2, "rating", "freestyle5/mine-def", {"v": 1, "ll": list(bng_to_lonlat(x, y))})
    item(1, "rating", "freestyle5/1-1", {"v": 1}, region="atlantis")
    item(2, "rating", "bigdrone/1-1", {"v": 1})
    # off the grid (the box is 200 x 200 cells)
    item(1, "rating", "freestyle5/500-500", {"v": 1})
    item(2, "rating", "freestyle5/500-500", {"v": 1})

    def flag(spot, f, ip, pid=None, drone="freestyle5", age_days=0):
        c.execute("INSERT INTO spot_flags (region, drone, spot, flag, note, ip_hash, profile_id, created) "
                  "VALUES ('testville', ?, ?, ?, ?, ?, ?, ?)",
                  (drone, spot, f, "call me on 07700 900000", ip, pid, now - age_days * 86400))

    flag("20-20", "nodrones", "iphash-aaa")
    flag("20-20", "fenced", "iphash-bbb")
    flag("20-20", "nodrones", "iphash-ccc", age_days=800)  # too old
    flag("12-34", "clear", "iphash-ddd", pid=2)            # same person as a rating
    flag("30-30", "clear", "iphash-eee")                   # only one person
    c.execute("INSERT INTO feedback (kind, message, email, page, ip_hash, created) VALUES ('bug', 'hi', ?, '/', 'h', ?)",
              (EMAILS[0], now))
    c.commit()
    c.close()
    return path


def test_export_aggregates_without_personal_data(tmp_path):
    db = _db(tmp_path)
    before = db.read_bytes()
    agg = feedback.run(db, tmp_path / "ratings", tmp_path / "feedback", min_people=2, regions={"testville": REGION})
    assert db.read_bytes() == before  # opened read-only
    ratings = agg["testville"]["ratings"]
    assert ratings["freestyle5/12-34"]["v"] == 1 and ratings["freestyle5/12-34"]["up"] == 3
    assert ratings["freestyle5/12-34"]["down"] == 1
    assert ratings["cine85/70-80"]["v"] == -1
    assert ratings["freestyle5/100-150"]["v"] == 1  # own places mapped through ll
    assert "cine5/50-60" not in ratings           # one person only
    assert "freestyle5/90-90" not in ratings      # "want" isn't a vote: one real thumb only
    assert not any(k.endswith("500-500") for k in ratings)
    ev = agg["testville"]["evidence"]
    assert ev["freestyle5/20-20"]["flags"]["nodrones"] == 1 and ev["freestyle5/20-20"]["flags"]["fenced"] == 1
    assert ev["freestyle5/20-20"]["verdict"] == -1
    assert ev["freestyle5/12-34"]["flags"]["clear"] == 1 and ev["freestyle5/12-34"]["people"] == 4
    assert "freestyle5/30-30" not in ev

    text = "".join(p.read_text() for p in tmp_path.glob("*/*.json"))
    for bad in EMAILS + ["pilot_", "iphash", "07700", "security", "Secret field", "profile_id", "\"ll\""]:
        assert bad not in text, bad


def test_export_feeds_load_ratings_and_keeps_hand_ratings(tmp_path, monkeypatch):
    db = _db(tmp_path)
    cfg = tmp_path / "config"
    (cfg / "ratings").mkdir(parents=True)
    hand = {"kind": "fpv-spot-finder-ratings", "ratings": {"cine5/5-5": {"v": 1, "t": 1}, "cine85/70-80": {"v": 1}}}
    (cfg / "ratings" / "testville.json").write_text(json.dumps(hand))
    monkeypatch.setattr(pipeline, "CONFIG_DIR", cfg)
    monkeypatch.setattr(feedback, "CONFIG_DIR", cfg)
    for _ in range(2):  # running it twice gives the same file
        feedback.run(db, min_people=2, regions={"testville": REGION})
    data = json.loads((cfg / "ratings" / "testville.json").read_text())
    assert data["kind"] == "fpv-spot-finder-ratings"
    assert data["ratings"]["cine85/70-80"] == {"v": 1}  # a hand-made thumb wins over the crowd's
    got = pipeline.load_ratings(REGION)
    assert (12, 34) in got["freestyle5"][0] and (5, 5) in got["cine5"][0] and (70, 80) in got["cine85"][0]
    ev = feedback.load_evidence(REGION)
    assert (20, 20) in ev["freestyle5"][1] and (12, 34) in ev["freestyle5"][0]


def test_min_people_threshold(tmp_path):
    db = _db(tmp_path)
    agg = feedback.aggregate(feedback.collect(db, {"testville": REGION}), min_people=4)
    assert list(agg["testville"]["ratings"]) == ["freestyle5/12-34"]
    agg = feedback.aggregate(feedback.collect(db, {"testville": REGION}), min_people=1)
    assert agg["testville"]["ratings"]["cine5/50-60"]["v"] == 1
    assert agg["testville"]["evidence"]["freestyle5/30-30"]["verdict"] == 1
