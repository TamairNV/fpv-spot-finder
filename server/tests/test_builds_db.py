"""Builds table and build credits (5 to start, +2 per UTC midnight passed, kept up to 10)."""
import threading
from datetime import datetime, timezone

from spotter_api import credits
from spotter_api.db import DB


def t(y, m, d, hh=12, mm=0):
    return datetime(y, m, d, hh, mm, tzinfo=timezone.utc).timestamp()


def test_new_owner_starts_with_five(tmp_path):
    db = DB(tmp_path / "s.db")
    s = credits.state(db, "a1", t(2026, 12, 12))
    assert s == {"left": 5, "cap": 10, "daily": 2, "next_in_s": 12 * 3600}


def test_spend_runs_out_then_tops_up_and_caps(tmp_path):
    db = DB(tmp_path / "s.db")
    now = t(2026, 12, 12)
    assert all(credits.spend(db, "a1", now) for _ in range(5))
    assert credits.spend(db, "a1", now) is False
    assert credits.state(db, "a1", now)["left"] == 0
    # just after the next UTC midnight: two more
    assert credits.state(db, "a1", t(2026, 12, 13, 0, 1))["left"] == 2
    # three more midnights later: 2 + 6 = 8; and after many days it stops at 10
    assert credits.state(db, "a1", t(2026, 12, 16, 0, 1))["left"] == 8
    s = credits.state(db, "a1", t(2026, 12, 30))
    assert s["left"] == 10 and s["next_in_s"] is None
    # spending one at the cap restarts the clock from that day, not from the old one
    assert credits.spend(db, "a1", t(2026, 12, 30))
    assert credits.state(db, "a1", t(2026, 12, 30, 23))["left"] == 9
    assert credits.state(db, "a1", t(2026, 12, 31, 1))["left"] == 10


def test_refund_never_above_cap(tmp_path):
    db = DB(tmp_path / "s.db")
    now = t(2026, 12, 12)
    credits.spend(db, "a1", now)
    credits.refund(db, "a1", now)
    assert credits.state(db, "a1", now)["left"] == 5
    for _ in range(10):
        credits.refund(db, "a1", now)
    assert credits.state(db, "a1", now)["left"] == 10


def test_next_in_s_is_time_to_next_utc_midnight(tmp_path):
    db = DB(tmp_path / "s.db")
    assert credits.state(db, "p7", t(2026, 12, 12, 23, 30))["next_in_s"] == 30 * 60


def test_owners_are_separate(tmp_path):
    db = DB(tmp_path / "s.db")
    now = t(2026, 12, 12)
    credits.spend(db, "a1", now)
    assert credits.state(db, "a2", now)["left"] == 5


def test_two_threads_racing_for_the_last_credit(tmp_path):
    db = DB(tmp_path / "s.db")
    now = t(2026, 12, 12)
    for _ in range(4):
        credits.spend(db, "a1", now)
    for _ in range(20):  # repeat: a race shows up only sometimes
        got = []
        go = threading.Barrier(2)

        def spend():
            go.wait()
            got.append(credits.spend(db, "a1", now))

        ts = [threading.Thread(target=spend) for _ in range(2)]
        [x.start() for x in ts]
        [x.join() for x in ts]
        assert sorted(got) == [False, True]
        credits.refund(db, "a1", now)


def test_build_rows(tmp_path):
    db = DB(tmp_path / "s.db")
    a = db.build_create("a1", "newcastle", 54.97, -1.61, 100, 200)
    b = db.build_create("a2", "newcastle", 54.98, -1.62, 101, 201)
    c = db.build_create("a1", "newcastle", 54.99, -1.63, 102, 202)
    got = db.build_get(a)
    assert got["owner"] == "a1" and got["status"] == "queued" and got["step"] == 0
    assert (got["r"], got["c"], got["region"]) == (100, 200, "newcastle")
    assert db.build_get(9999) is None
    assert [x["id"] for x in db.build_list("a1")] == [c, a]  # newest first
    assert db.builds_queued_before(a) == 0 and db.builds_queued_before(c) == 2
    assert db.build_next_queued()["id"] == a  # first in, first out
    db.build_set(a, status="building", step=2)
    assert db.build_get(a)["step"] == 2
    assert db.build_next_queued()["id"] == b
    assert db.builds_queued_before(c) == 1  # a is building now, b is still ahead
    assert db.build_requeue_running() == 1
    assert db.build_get(a)["status"] == "queued" and db.build_get(a)["step"] == 0
    db.build_delete(a)
    assert db.build_get(a) is None
    db.build_set(b, status="ready", name="Leazes Park", done=123.0)
    got = db.build_get(b)
    assert got["status"] == "ready" and got["name"] == "Leazes Park" and got["done"] == 123.0
