"""The build worker: one build at a time, first in first out, steps saved as they happen, failures refunded,
half-done builds started again after a restart. Uses a stand-in build function, except the last test,
which runs the real builder in its own process (skipped without the Newcastle data)."""
import json
import sys
import os
import threading
import time

import pytest

from spotter_api import builder, credits
from spotter_api.buildworker import BuildWorker, ChildBuilder
from spotter_api.db import DB


class Fake:
    def __init__(self, fail_on=(), hold=None):
        self.calls, self.running, self.max_running = [], 0, 0
        self.fail_on, self.hold = set(fail_on), hold
        self.lock = threading.Lock()

    def __call__(self, region, lat, lon, out_dir, on_step):
        with self.lock:
            self.running += 1
            self.max_running = max(self.max_running, self.running)
        try:
            self.calls.append(out_dir.name)
            for i in range(5):
                on_step(i)
                if self.hold is not None and i == 2:
                    self.hold.wait(5)
                time.sleep(0.01)
            if out_dir.name in self.fail_on:
                raise RuntimeError("boom")
            out_dir.mkdir(parents=True, exist_ok=True)
            return {"name": f"Place {lat}", "r": 1, "c": 2, "spots": {"freestyle5": {"feature": {}, "detail": {}, "model": {}}}}
        finally:
            with self.lock:
                self.running -= 1


def wait_for(cond, s=10):
    end = time.time() + s
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.02)
    return False


def test_fifo_one_at_a_time_and_ready(tmp_path):
    db = DB(tmp_path / "s.db")
    fake = Fake()
    ids = [db.build_create("a1", "newcastle", 54.9 + i / 100, -1.6, 1, 2) for i in range(4)]
    w = BuildWorker(db, tmp_path, build_fn=fake)
    w.start()
    assert wait_for(lambda: all(db.build_get(i)["status"] == "ready" for i in ids))
    assert fake.calls == [f"b{i}" for i in ids]
    assert fake.max_running == 1
    b = db.build_get(ids[0])
    assert b["step"] == 4 and b["name"] == "Place 54.9" and b["done"]
    saved = json.loads((tmp_path / "builds" / f"b{ids[0]}" / "spot.json").read_text())
    assert set(saved["spots"]) == {"freestyle5"}
    w.stop()


def test_step_is_saved_as_it_goes(tmp_path):
    db = DB(tmp_path / "s.db")
    hold = threading.Event()
    w = BuildWorker(db, tmp_path, build_fn=Fake(hold=hold))
    w.start()
    bid = db.build_create("a1", "newcastle", 54.9, -1.6, 1, 2)
    w.kick()
    assert wait_for(lambda: db.build_get(bid)["step"] == 2 and db.build_get(bid)["status"] == "building")
    hold.set()
    assert wait_for(lambda: db.build_get(bid)["status"] == "ready")
    w.stop()


def test_failure_sets_failed_and_refunds(tmp_path):
    db = DB(tmp_path / "s.db")
    credits.spend(db, "a1")
    bid = db.build_create("a1", "newcastle", 54.9, -1.6, 1, 2)
    w = BuildWorker(db, tmp_path, build_fn=Fake(fail_on={f"b{bid}"}))
    w.start()
    assert wait_for(lambda: db.build_get(bid)["status"] == "failed")
    b = db.build_get(bid)
    assert b["error"] and "boom" not in b["error"]  # plain words for people, details in the log
    assert credits.state(db, "a1")["left"] == 5
    w.stop()


def test_restart_puts_half_done_builds_back_in_the_queue(tmp_path):
    db = DB(tmp_path / "s.db")
    a = db.build_create("a1", "newcastle", 54.9, -1.6, 1, 2)
    b = db.build_create("a2", "newcastle", 54.9, -1.6, 1, 2)
    db.build_set(a, status="building", step=3)  # the server stopped here
    fake = Fake()
    w = BuildWorker(db, tmp_path, build_fn=fake)
    w.start()
    assert wait_for(lambda: db.build_get(a)["status"] == "ready" and db.build_get(b)["status"] == "ready")
    assert fake.calls == [f"b{a}", f"b{b}"]
    w.stop()


def test_a_build_deleted_while_queued_is_skipped_and_one_deleted_while_building_leaves_nothing(tmp_path):
    db = DB(tmp_path / "s.db")
    hold = threading.Event()
    fake = Fake(hold=hold)
    a = db.build_create("a1", "newcastle", 54.9, -1.6, 1, 2)
    b = db.build_create("a1", "newcastle", 54.9, -1.6, 1, 2)
    c = db.build_create("a1", "newcastle", 54.9, -1.6, 1, 2)
    w = BuildWorker(db, tmp_path, build_fn=fake)
    w.start()
    assert wait_for(lambda: db.build_get(a)["status"] == "building")
    db.build_delete(b)  # still queued
    db.build_delete(a)  # building right now
    hold.set()
    assert wait_for(lambda: db.build_get(c) and db.build_get(c)["status"] == "ready")
    assert fake.calls == [f"b{a}", f"b{c}"]
    assert not (tmp_path / "builds" / f"b{a}").exists()
    assert db.build_get(a) is None
    w.stop()


@pytest.mark.skipif(not builder._has_data("newcastle"), reason="no Newcastle pipeline data here")
def test_real_build_in_its_own_process(tmp_path):
    os.environ["SPOTTER_DATA"] = str(tmp_path)  # the child's region score cache goes here
    db = DB(tmp_path / "s.db")
    child = ChildBuilder(idle_s=1)
    w = BuildWorker(db, tmp_path, build_fn=child)
    bid = db.build_create("a1", "newcastle", 54.9790, -1.6245, 0, 0)
    w.start()
    assert wait_for(lambda: db.build_get(bid)["status"] in ("ready", "failed"), 180)
    b = db.build_get(bid)
    assert b["status"] == "ready", b["error"]
    saved = json.loads((tmp_path / "builds" / f"b{bid}" / "spot.json").read_text())
    assert set(saved["spots"]) == {"freestyle5", "cine5", "cine85"}
    assert (tmp_path / "builds" / f"b{bid}" / "preview.png").exists()
    assert (b["r"], b["c"]) == (saved["r"], saved["c"])
    assert wait_for(lambda: not child.alive(), 15)  # the builder process goes away when idle
    w.stop()


# ---- the builder process: protocol kept clean and the process reset on any trouble (review fixes)

CHILD = r'''
import os, sys, time
sys.path.insert(0, os.getcwd())
from spotter_api import builder
def fake(region, lat, lon, out_dir, on_step):
    os.write(1, b"GDAL says hello on fd 1\n")   # C libraries write straight to fd 1
    print("a stray print")
    for i in range(5):
        on_step(i)
    if lat > 80:
        time.sleep(30)
    return {"name": f"n{lat}", "r": 1, "c": 2, "spots": {}}
builder.serve(fake)
'''


def child(**kw):
    return ChildBuilder(cmd=[sys.executable, "-c", CHILD], **kw)


def test_noise_on_fd1_doesnt_break_the_answers(tmp_path):
    cb = child()
    steps = []
    assert cb("x", 1.0, 0, tmp_path / "b1", steps.append)["name"] == "n1.0"
    assert steps == [0, 1, 2, 3, 4]
    assert cb("x", 2.0, 0, tmp_path / "b2", lambda i: None)["name"] == "n2.0"
    cb.close()


def test_a_failing_step_callback_resets_the_process(tmp_path):
    cb = child()

    def bad(i):
        if i == 1:
            raise RuntimeError("db gone")
    with pytest.raises(RuntimeError):
        cb("x", 1.0, 0, tmp_path / "b1", bad)
    old = cb.last_proc
    assert old.returncode is not None  # killed and waited for: no zombie
    # the next build gets its own answer, not what was left of the last one
    assert cb("x", 2.0, 0, tmp_path / "b2", lambda i: None)["name"] == "n2.0"
    cb.close()


def test_timeout_kills_and_reaps(tmp_path):
    cb = child(timeout_s=1)
    with pytest.raises(Exception):
        cb("x", 85.0, 0, tmp_path / "b1", lambda i: None)
    assert cb.last_proc.returncode is not None and not cb.alive()
    assert cb("x", 3.0, 0, tmp_path / "b2", lambda i: None)["name"] == "n3.0"
    cb.close()


def test_close_during_a_build_is_quick(tmp_path):
    cb = child()
    t = threading.Thread(target=lambda: pytest.raises(Exception, cb, "x", 85.0, 0, tmp_path / "b1", lambda i: None))
    t.start()
    time.sleep(1.5)
    t0 = time.time()
    cb.close()
    assert time.time() - t0 < 5
    t.join(5)
    assert not t.is_alive() and not cb.alive()


def test_stopping_mid_build_is_quick_and_the_build_runs_again_later(tmp_path):
    db = DB(tmp_path / "s.db")
    credits.spend(db, "a1")
    cb = child()
    w = BuildWorker(db, tmp_path, build_fn=cb)
    bid = db.build_create("a1", "newcastle", 85.0, 0, 1, 2)  # lat > 80: the stand-in takes 30 s
    w.start()
    assert wait_for(lambda: db.build_get(bid)["step"] == 4)
    t0 = time.time()
    w.stop()
    assert time.time() - t0 < 5
    assert db.build_get(bid)["status"] == "building"  # not failed: the next start puts it back in the queue
    assert credits.state(db, "a1")["left"] == 4
    assert db.build_requeue_running() == 1
