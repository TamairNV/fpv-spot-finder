"""The /api/builds routes, every status in the contract. The builder itself is stood in for (test_builder.py
covers it), so these run without any map data."""
import os
import sys
import tempfile
import time

if "spotter_api.main" not in sys.modules:  # (test_api.py may have set it up already)
    os.environ["SPOTTER_DATA"] = tempfile.mkdtemp()
    os.environ["MAIL_LOG_ONLY"] = "1"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from spotter_api import builder, credits, main  # noqa: E402
from spotter_api.buildworker import BuildWorker  # noqa: E402
from spotter_api.db import hash_pw  # noqa: E402

c = TestClient(main.app)
REGION = {"key": "newcastle", "name": "Newcastle", "bbox_lonlat": [-1.9, 54.8, -1.3, 55.1]}
PARK = (54.9790, -1.6245)
LISTED = (54.9700, -1.6000)  # where the stand-in says a listed spot is


def fake_build(region, lat, lon, out_dir, on_step):
    for i in range(5):
        on_step(i)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "preview.png").write_bytes(b"\x89PNG fake")
    preview = {"file": f"api/builds/{out_dir.name}/preview.png", "size_m": 320, "center": [lon, lat], "bng": [1, 2]}
    spots = {d: {"feature": {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
                             "properties": {"id": out_dir.name, "built": True, "rank": None, "score": 50 + i,
                                            "title": "Leazes Park", "preview": dict(preview),
                                            "stats": {}, "legal": {"flags": []}}},
                 "detail": {"why": [{"key": "space", "text": "Open", "pts": 10}]},
                 "model": {"preview": dict(preview), "line": None}}
             for i, d in enumerate(("freestyle5", "cine5", "cine85"))}
    return {"name": "Leazes Park", "r": 400, "c": 382, "spots": spots}


@pytest.fixture(autouse=True)
def stand_ins(monkeypatch):
    monkeypatch.setattr(builder, "ready_regions", lambda: [REGION])
    monkeypatch.setattr(builder, "region_for", lambda lat, lon: "newcastle" if 54.8 < lat < 55.1 and -1.9 < lon < -1.3 else None)
    monkeypatch.setattr(builder, "cell_for", lambda key, lat, lon: (int((55.1 - lat) * 2000), int((lon + 1.9) * 1000)))
    monkeypatch.setattr(builder, "near_listed", lambda region, drone, lat, lon, within_m=150: (
        {"region": region, "id": "500-262", "drone": drone} if abs(lat - LISTED[0]) < 0.001 and abs(lon - LISTED[1]) < 0.001 else None))
    monkeypatch.delenv("SPOTTER_BUILDS_OPEN", raising=False)
    main._build_posts.clear()
    w = BuildWorker(main.db, main.DATA_DIR, build_fn=fake_build)
    monkeypatch.setattr(main, "build_worker", w)
    w.start()
    yield
    w.stop()


def auth(key):
    return {"Authorization": f"Bearer {key}"}


def account(name=None):
    """A device key on a profile with a confirmed account."""
    key = c.post("/api/profile").json()["key"]
    pid = main.db.profile_for(key)
    name = name or f"u{pid}x"
    main.db.write(lambda cn: cn.execute("INSERT INTO accounts (profile_id, username, email, pw, verified, created) "
                                        "VALUES (?, ?, ?, 'x', 1, ?)", (pid, name, f"{name}@example.com", time.time())))
    return key, pid


def wait_ready(key, bid, s=5):
    end = time.time() + s
    while time.time() < end:
        b = c.get(f"/api/builds/{bid}", headers=auth(key)).json()
        if b["status"] in ("ready", "failed"):
            return b
        time.sleep(0.02)
    raise AssertionError("build never finished")


def post(key, lat, lon, **kw):
    return c.post("/api/builds", headers=auth(key), json={"lat": lat, "lon": lon, **kw})


def test_health_lists_builds_only_when_a_region_is_ready(monkeypatch):
    assert "builds" in c.get("/api/health").json()["features"]
    monkeypatch.setattr(builder, "ready_regions", lambda: [])
    assert "builds" not in c.get("/api/health").json()["features"]


def test_build_flow_201_then_ready():
    key, _ = account()
    r = post(key, *PARK)
    assert r.status_code == 201, r.text
    b = r.json()
    assert b["id"].startswith("b") and b["status"] in ("queued", "building", "ready")
    assert b["steps"] == builder.STEPS and b["region"] == "newcastle" and b["share"] is None
    assert {"id", "status", "step", "steps", "ahead", "lat", "lon", "region", "name", "created", "done", "error",
            "spots", "share"} <= set(b)
    b = wait_ready(key, b["id"])
    assert b["status"] == "ready" and b["step"] == 4 and b["name"] == "Leazes Park" and b["done"]
    assert set(b["spots"]) == {"freestyle5", "cine5", "cine85"}
    f = b["spots"]["freestyle5"]
    assert f["feature"]["properties"]["built"] is True and f["feature"]["properties"]["id"] == b["id"]
    # the preview's address carries a secret, so <img> and the 3D view can load it without a header
    url = f["model"]["preview"]["file"]
    assert url.startswith(f"api/builds/{b['id']}/preview.png?t=") and f["feature"]["properties"]["preview"]["file"] == url
    assert c.get("/" + url).content == b"\x89PNG fake"
    assert c.get(f"/api/builds/{b['id']}/preview.png").status_code == 404  # no secret, no header
    assert c.get(f"/api/builds/{b['id']}/preview.png", headers=auth(key)).status_code == 200
    lst = c.get("/api/builds", headers=auth(key)).json()
    assert lst["credits"]["left"] == 4 and lst["credits"]["cap"] == 10 and lst["credits"]["daily"] == 2
    assert lst["regions"] == [REGION]
    assert [x["id"] for x in lst["builds"]] == [b["id"]]


def test_own_build_nearby_is_returned_free():
    key, _ = account()
    b = post(key, *PARK).json()
    wait_ready(key, b["id"])
    r = post(key, PARK[0] + 0.0002, PARK[1])  # ~22 m away
    assert r.status_code == 200 and r.json()["id"] == b["id"]
    assert c.get("/api/builds", headers=auth(key)).json()["credits"]["left"] == 4


def test_listed_spot_nearby_409():
    key, _ = account()
    r = post(key, *LISTED, drone="freestyle5")
    assert r.status_code == 409 and r.json() == {"existing": {"region": "newcastle", "id": "500-262", "drone": "freestyle5"}}
    r = post(key, *LISTED)  # no drone given: any drone's listed spot counts
    assert r.status_code == 409 and r.json()["existing"]["id"] == "500-262"
    assert c.get("/api/builds", headers=auth(key)).json()["credits"]["left"] == 5


def test_outside_422_with_regions():
    key, _ = account()
    r = post(key, 51.5074, -0.1278)
    assert r.status_code == 422 and r.json() == {"error": "outside", "regions": [REGION]}


def test_missing_region_data_is_422_not_500(monkeypatch):
    # the real region lookup, with the region's rasters gone
    monkeypatch.undo()
    monkeypatch.setattr(builder, "_has_data", lambda key: False)
    monkeypatch.setattr(main, "build_worker", BuildWorker(main.db, main.DATA_DIR, build_fn=fake_build))
    key, _ = account()
    r = post(key, *PARK)
    assert r.status_code == 422 and r.json() == {"error": "outside", "regions": []}
    assert "builds" not in c.get("/api/health").json()["features"]


def test_one_in_flight_429():
    key, pid = account()
    main.build_worker.stop()  # nothing runs: the first stays queued
    first = post(key, *PARK).json()
    r = post(key, PARK[0] + 0.01, PARK[1])
    assert r.status_code == 429 and r.json()["build"]["id"] == first["id"] and r.json()["error"]


def test_no_credits_402():
    key, pid = account()
    for _ in range(5):
        credits.spend(main.db, f"a{pid}")
    r = post(key, *PARK)
    assert r.status_code == 402
    assert r.json()["error"] and 0 < r.json()["next_in_s"] <= 86400


def test_full_409(monkeypatch):
    key, pid = account()
    monkeypatch.setattr(main, "MAX_BUILDS", 2)
    for i in range(2):
        b = post(key, PARK[0] + i * 0.01, PARK[1]).json()
        wait_ready(key, b["id"])
    r = post(key, PARK[0] + 0.05, PARK[1])
    assert r.status_code == 409 and r.json()["error"] == "full"


def test_ip_limit_429(monkeypatch):
    key, pid = account()
    monkeypatch.setattr(main, "BUILD_POSTS_PER_HOUR", 20)
    for i in range(20):
        r = post(key, 51.5, -0.12)  # outside: answered, but counted
        assert r.status_code == 422
    r = post(key, *PARK)
    assert r.status_code == 429 and r.json()["build"] is None


def test_accounts_only_unless_open(monkeypatch):
    key = c.post("/api/profile").json()["key"]  # a device without an account
    assert post(key, *PARK).status_code == 401
    assert c.get("/api/builds", headers=auth(key)).status_code == 401
    assert post("nope", *PARK).status_code == 401
    monkeypatch.setenv("SPOTTER_BUILDS_OPEN", "1")
    r = post(key, *PARK)
    assert r.status_code == 201
    assert wait_ready(key, r.json()["id"])["status"] == "ready"


def test_owner_only():
    a, _ = account()
    b, _ = account()
    bid = post(a, *PARK).json()["id"]
    wait_ready(a, bid)
    assert c.get(f"/api/builds/{bid}", headers=auth(b)).status_code == 404
    assert c.delete(f"/api/builds/{bid}", headers=auth(b)).status_code == 404
    assert c.get(f"/api/builds/{bid}/preview.png", headers=auth(b)).status_code == 404
    assert c.get(f"/api/builds/{bid}/preview.png?t=wrong").status_code == 404
    assert c.get("/api/builds/x1", headers=auth(a)).status_code == 404
    assert c.get(f"/api/builds/{bid}", headers=auth(a)).status_code == 200


def test_delete_204_no_refund_and_files_gone():
    key, _ = account()
    bid = post(key, *PARK).json()["id"]
    wait_ready(key, bid)
    folder = main.DATA_DIR / "builds" / bid
    assert folder.exists()
    assert c.delete(f"/api/builds/{bid}", headers=auth(key)).status_code == 204
    assert not folder.exists()
    assert c.get(f"/api/builds/{bid}", headers=auth(key)).status_code == 404
    assert c.get("/api/builds", headers=auth(key)).json()["credits"]["left"] == 4


def test_account_deletion_deletes_builds():
    key, pid = account()
    main.db.write(lambda cn: cn.execute("UPDATE accounts SET pw = ? WHERE profile_id = ?",
                                        (hash_pw("correct horse battery"), pid)))
    bid = post(key, *PARK).json()["id"]
    wait_ready(key, bid)
    r = c.post("/api/account/delete", headers=auth(key), json={"password": "correct horse battery"})
    assert r.status_code == 200, r.text
    assert main.db.build_list(f"a{pid}") == []
    assert not (main.DATA_DIR / "builds" / bid).exists()


# ---- sharing a built spot by link (B5)

def ready_build(key):
    bid = post(key, *PARK).json()["id"]
    return wait_ready(key, bid)


def test_share_link_flow():
    key, pid = account("sharer")
    other, _ = account()
    main.build_worker.stop()
    queued = post(key, PARK[0] + 0.02, PARK[1]).json()["id"]
    assert c.post(f"/api/builds/{queued}/share", headers=auth(key)).status_code == 409  # ready builds only
    c.delete(f"/api/builds/{queued}", headers=auth(key))
    main.build_worker.start()
    b = ready_build(key)
    assert c.post(f"/api/builds/{b['id']}/share", headers=auth(other)).status_code == 404
    r = c.post(f"/api/builds/{b['id']}/share", headers=auth(key))
    assert r.status_code == 200
    tok = r.json()["token"]
    assert len(tok) >= 12 and r.json() == {"token": tok, "url": f"/s/b/{tok}"}
    assert c.post(f"/api/builds/{b['id']}/share", headers=auth(key)).json()["token"] == tok  # same link again
    assert c.get(f"/api/builds/{b['id']}", headers=auth(key)).json()["share"] == tok

    s = c.get(f"/api/shared/{tok}")  # no key needed
    assert s.status_code == 200
    j = s.json()
    assert j["shared"] is True and j["by"] == "sharer" and j["status"] == "ready" and j["id"] == b["id"]
    assert "owner" not in j and "credits" not in j and "?t=" not in s.text
    assert j["spots"]["freestyle5"]["model"]["preview"]["file"] == f"api/shared/{tok}/preview.png"
    assert c.get(f"/api/shared/{tok}/preview.png").content == b"\x89PNG fake"

    page = c.get(f"/s/b/{tok}", follow_redirects=False)
    assert page.status_code == 200
    assert 'content="Leazes Park: built on Spotter"' in page.text
    assert f"/s/og/b/{tok}.png" in page.text and f"/?b={tok}" in page.text
    img = c.get(f"/s/og/b/{tok}.png", follow_redirects=False)
    assert img.status_code == 200 and img.headers["content-type"] == "image/png" and img.content[:4] == b"\x89PNG"

    # stop sharing: the link dies
    assert c.delete(f"/api/builds/{b['id']}/share", headers=auth(other)).status_code == 404
    assert c.delete(f"/api/builds/{b['id']}/share", headers=auth(key)).status_code == 204
    assert c.get(f"/api/shared/{tok}").status_code == 404
    assert c.get(f"/api/shared/{tok}/preview.png").status_code == 404
    assert c.get(f"/s/b/{tok}", follow_redirects=False).headers["location"] == "/"
    assert c.get(f"/s/og/b/{tok}.png", follow_redirects=False).headers["location"] == "/og-image.png"
    # sharing again makes a new link, not the old one
    assert c.post(f"/api/builds/{b['id']}/share", headers=auth(key)).json()["token"] != tok


def test_shared_by_is_null_without_a_confirmed_account(monkeypatch):
    monkeypatch.setenv("SPOTTER_BUILDS_OPEN", "1")
    key = c.post("/api/profile").json()["key"]
    b = ready_build(key)
    tok = c.post(f"/api/builds/{b['id']}/share", headers=auth(key)).json()["token"]
    assert c.get(f"/api/shared/{tok}").json()["by"] is None


def test_deleting_the_build_or_account_kills_the_link():
    key, pid = account()
    b = ready_build(key)
    tok = c.post(f"/api/builds/{b['id']}/share", headers=auth(key)).json()["token"]
    c.delete(f"/api/builds/{b['id']}", headers=auth(key))
    assert c.get(f"/api/shared/{tok}").status_code == 404

    main.db.write(lambda cn: cn.execute("UPDATE accounts SET pw = ? WHERE profile_id = ?",
                                        (hash_pw("correct horse battery"), pid)))
    b = ready_build(key)
    tok = c.post(f"/api/builds/{b['id']}/share", headers=auth(key)).json()["token"]
    c.post("/api/account/delete", headers=auth(key), json={"password": "correct horse battery"})
    assert c.get(f"/api/shared/{tok}").status_code == 404


def test_unknown_tokens():
    assert c.get("/api/shared/nope-not-a-token").status_code == 404
    assert c.get("/api/shared/x").status_code == 404
    assert c.get("/s/b/%3Cscript%3E", follow_redirects=False).headers["location"] == "/"


# ---- review fixes

def test_odd_preview_secret_is_404_not_500():
    key, _ = account()
    b = ready_build(key)
    assert c.get(f"/api/builds/{b['id']}/preview.png?t=%C3%A9%C3%A9").status_code == 404
    assert c.get("/api/builds/b999999/preview.png?t=%C3%A9").status_code == 404


def test_a_failure_after_charging_gives_the_credit_back(monkeypatch):
    key, pid = account()

    def boom(*a, **k):
        raise RuntimeError("disk full")
    monkeypatch.setattr(main.db, "build_create", boom)
    with pytest.raises(RuntimeError):
        post(key, *PARK)
    assert credits.state(main.db, f"a{pid}")["left"] == 5


def test_sharing_twice_at_once_keeps_one_token():
    key, _ = account()
    b = ready_build(key)
    n = int(b["id"][1:])
    first = main.db.build_share_set(n, "aaaaaaaaaaaaaaaa")
    second = main.db.build_share_set(n, "bbbbbbbbbbbbbbbb")
    assert first == second == "aaaaaaaaaaaaaaaa"
    assert c.post(f"/api/builds/{b['id']}/share", headers=auth(key)).json()["token"] == "aaaaaaaaaaaaaaaa"


def test_post_counter_forgets_old_addresses():
    key, _ = account()
    old = time.time() - 7200
    for i in range(600):
        main._build_posts[f"10.0.{i // 250}.{i % 250}"] = [old]
    post(key, *PARK)
    assert len(main._build_posts) < 10
