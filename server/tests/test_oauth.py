import base64
import json
import os
import tempfile
import time
from urllib.parse import parse_qs, urlparse

os.environ.setdefault("SPOTTER_DATA", tempfile.mkdtemp())
os.environ.setdefault("MAIL_LOG_ONLY", "1")

from cryptography.hazmat.primitives import serialization  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from spotter_api import oauth  # noqa: E402
from spotter_api.main import app  # noqa: E402


def _tok(claims):
    b = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).rstrip(b"=").decode()  # noqa: E731
    return f"{b({'alg': 'RS256'})}.{b(claims)}.sig"


class _Resp:
    def __init__(self, js, status=200):
        self._js, self.status_code = js, status

    def json(self):
        return self._js


def _client():
    return TestClient(app, base_url="https://spotter.tamairnv.co.uk")


def _go(c, monkeypatch, p, claims, then="/spots", form_user=None, seen=None):
    r = c.get(f"/api/account/{p}/start", params={"then": then}, follow_redirects=False)
    assert r.status_code == 302, r.text
    q = parse_qs(urlparse(r.headers["location"]).query)
    assert q["redirect_uri"] == [f"https://spotter.tamairnv.co.uk/api/account/{p}/callback"]
    state, nonce = q["state"][0], q["nonce"][0]
    full = {"nonce": nonce, "exp": time.time() + 600, **claims}

    def post(url, data, **kw):
        if seen is not None:
            seen.append(data)
        return _Resp({"id_token": _tok(full)})
    monkeypatch.setattr(oauth.httpx, "post", post)
    if p == "apple":
        data = {"code": "abc", "state": state}
        if form_user:
            data["user"] = json.dumps(form_user)
        r = c.post(f"/api/account/{p}/callback", data=data, follow_redirects=False)
    else:
        r = c.get(f"/api/account/{p}/callback", params={"code": "abc", "state": state}, follow_redirects=False)
    assert r.status_code == 303
    return r.headers["location"]


def _google(monkeypatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "gid.apps.googleusercontent.com")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "gsecret")


def test_google_round_trip_keeps_the_devices_spots(monkeypatch):
    _google(monkeypatch)
    c = _client()
    assert "google" in c.get("/api/health").json()["features"]
    anon = c.post("/api/profile").json()["key"]
    c.post("/api/sync", headers={"Authorization": f"Bearer {anon}"}, json={"region": "newcastle", "rev": 0, "changes": [
        {"kind": "rating", "k": "freestyle5/1-2", "value": {"v": 1}, "t": 1}]})
    claims = {"iss": "https://accounts.google.com", "aud": "gid.apps.googleusercontent.com", "sub": "g-1",
              "email": "Pilot@Example.com", "email_verified": True, "given_name": "Maverick"}
    loc = _go(c, monkeypatch, "google", claims)
    assert loc.startswith("/spots#oauth=")
    res = c.post("/api/account/oauth/complete", headers={"Authorization": f"Bearer {anon}"}, json={"code": loc.split("=", 1)[1]}).json()
    assert res["created"] and res["username"].startswith("Maverick") and res["via"] == "google"
    items = c.post("/api/sync", headers={"Authorization": f"Bearer {res['key']}"}, json={"region": "newcastle", "rev": 0}).json()["items"]
    assert [i["k"] for i in items] == ["freestyle5/1-2"]
    # the code works once
    assert c.post("/api/account/oauth/complete", json={"code": loc.split("=", 1)[1]}).status_code == 401
    # next time: same Google account, even if its email changed -> same Spotter account
    loc2 = _go(c, monkeypatch, "google", {**claims, "email": "new@example.com"})
    res2 = c.post("/api/account/oauth/complete", json={"code": loc2.split("=", 1)[1]}).json()
    assert res2["username"] == res["username"] and not res2["created"]


def test_apple_form_post_with_name_and_existing_email_account(monkeypatch):
    k = ec.generate_private_key(ec.SECP256R1())
    pem = k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    for n, v in {"APPLE_TEAM_ID": "TEAM123456", "APPLE_SIGNIN_SERVICE_ID": "uk.example.signin",
                 "APPLE_SIGNIN_KEY_ID": "KEY1234567", "APPLE_SIGNIN_PRIVATE_KEY": pem}.items():
        monkeypatch.setenv(n, v)
    c = _client()
    # an account made earlier by email gets the Apple login linked to it
    from spotter_api.main import db
    db.login_or_create_by_email("same@example.com", None)
    seen = []
    claims = {"iss": "https://appleid.apple.com", "aud": "uk.example.signin", "sub": "a-1", "email": "same@example.com", "email_verified": "true"}
    loc = _go(c, monkeypatch, "apple", claims, form_user={"name": {"firstName": "Tam"}}, seen=seen)
    res = c.post("/api/account/oauth/complete", json={"code": loc.split("=", 1)[1]}).json()
    assert not res["created"] and res["username"] == "same"
    assert seen[0]["client_id"] == "uk.example.signin" and seen[0]["client_secret"].count(".") == 2
    # a new Apple user with a hidden email is named from the form's first name
    loc = _go(c, monkeypatch, "apple", {**claims, "sub": "a-2", "email": "x7q9z@privaterelay.appleid.com"}, form_user={"name": {"firstName": "Tam"}})
    res = c.post("/api/account/oauth/complete", json={"code": loc.split("=", 1)[1]}).json()
    assert res["created"] and res["username"].startswith("Tam")


def test_refused_answers(monkeypatch):
    _google(monkeypatch)
    c = _client()
    good = {"iss": "https://accounts.google.com", "aud": "gid.apps.googleusercontent.com", "sub": "g-9", "email": "z@example.com", "email_verified": True}
    for bad in ({"aud": "someone-else"}, {"iss": "https://evil.example"}, {"nonce": "wrong"}, {"exp": time.time() - 3600}):
        assert "oautherr=failed" in _go(c, monkeypatch, "google", {**good, **bad})
    # unverified email: no account from it
    loc = _go(c, monkeypatch, "google", {**good, "email_verified": False})
    assert c.post("/api/account/oauth/complete", json={"code": loc.split("=", 1)[1]}).status_code == 400
    # an answer without this browser's cookie (login CSRF) is refused
    r = c.get("/api/account/google/start", follow_redirects=False)
    state = parse_qs(urlparse(r.headers["location"]).query)["state"][0]
    other = _client()
    r = other.get("/api/account/google/callback", params={"code": "abc", "state": state}, follow_redirects=False)
    assert r.headers["location"] == "/#oautherr=expired"
    # only paths on this site to go back to
    assert oauth.safe_then("//evil.example/x") == "/" and oauth.safe_then("https://evil.example") == "/"
    assert oauth.safe_then("/spots/newcastle/?q=1") == "/spots/newcastle/?q=1"


def test_off_without_settings(monkeypatch):
    for n in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"):
        monkeypatch.delenv(n, raising=False)
    c = _client()
    r = c.get("/api/account/google/start", follow_redirects=False)
    assert r.status_code == 303 and "oautherr=google-off" in r.headers["location"]
    assert "google" not in c.get("/api/health").json()["features"]


def test_passwordless_account_sets_password_and_can_delete(monkeypatch):
    from spotter_api import main as M
    M._logins.clear()  # every test shares one client address and its sign-in limit
    _google(monkeypatch)
    c = _client()
    claims = {"iss": "https://accounts.google.com", "aud": "gid.apps.googleusercontent.com", "sub": "g-pw",
              "email": "nopw@example.com", "email_verified": True, "given_name": "Goose"}
    loc = _go(c, monkeypatch, "google", claims)
    key = c.post("/api/account/oauth/complete", json={"code": loc.split("=", 1)[1]}).json()["key"]
    h = {"Authorization": f"Bearer {key}"}
    assert c.get("/api/me", headers=h).json()["has_password"] is False
    # first password: no old one asked for
    assert c.post("/api/account/password", headers=h, json={"new": "a-long-new-password-9"}).status_code == 200
    assert c.get("/api/me", headers=h).json()["has_password"] is True
    # now the old one is needed
    assert c.post("/api/account/password", headers=h, json={"old": "wrong", "new": "another-long-pass-9"}).status_code == 403
    # a second password-less account deletes itself by typing DELETE
    loc = _go(c, monkeypatch, "google", {**claims, "sub": "g-del", "email": "del@example.com"})
    key2 = c.post("/api/account/oauth/complete", json={"code": loc.split("=", 1)[1]}).json()["key"]
    h2 = {"Authorization": f"Bearer {key2}"}
    assert c.post("/api/account/delete", headers=h2, json={"password": "nope"}).status_code == 403
    assert c.post("/api/account/delete", headers=h2, json={"password": "delete"}).status_code == 200
