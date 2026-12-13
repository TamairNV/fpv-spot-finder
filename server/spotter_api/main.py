"""The spot finder's server side: sync between devices, a flight log with photos, the flying
forecast and evening notifications. The app works without it (GitHub Pages); it switches these
on when /api/health answers.

A device gets a random key the first time it has something to save, and another device joins the
same profile with a short code from the first one. An account (username + password) is optional on
top: it lets you sign in on any device, and your star reviews show to others under your username.
"""
import asyncio
import html as html_lib
import json
import logging
import os
import re
import secrets
import shutil
import threading
import time
from collections import defaultdict
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import quote

from fastapi import Depends, FastAPI, File, Header, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, Field

from . import apple, forecast, oauth, ogcard, photos
from sitestats import Stats

from . import builder, credits, mail, turnstile
from .db import DATA_DIR, DB, NotVerified, Taken, check_pw, hash_key
from .models import Models, NotHere
from .buildworker import BuildWorker
from .rerank import Busy, Reranker

log = logging.getLogger("spotter")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")

db = DB()
reranker = Reranker(db, DATA_DIR)
models = Models(DATA_DIR)
build_worker = BuildWorker(db, DATA_DIR)  # "Build a spot": started with the app (lifespan)
PHOTO_DIR = DATA_DIR / "photos"
REGION_RE = re.compile(r"^[a-z0-9_-]{1,40}$")
KINDS = {"rating", "note", "flight", "saved", "place", "review"}
USER_RE = re.compile(r"^[A-Za-z0-9_.-]{3,24}$")
DRONE_RE = re.compile(r"^[a-z0-9]{1,40}$")
MAX_PHOTOS = 3000
MAX_UPLOAD = 30 * 1024 * 1024
NOTIFY_AT = (18, 30)  # local time the evening-before check runs

push = None
try:
    from .push import Push
    push = Push(DATA_DIR)
except Exception as e:  # pragma: no cover - the rest works without push
    log.warning("push disabled: %s", e)


@asynccontextmanager
async def lifespan(app):
    task = asyncio.create_task(notify_loop()) if push else None
    build_worker.start()
    yield
    build_worker.stop()
    if task:
        task.cancel()


app = FastAPI(title="FPV Spot Finder API", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

# The admin stats page (site-stats): only for verified accounts whose email is in SPOTTER_ADMIN_EMAILS.
ADMIN_EMAILS = {e.strip().lower() for e in os.environ.get("SPOTTER_ADMIN_EMAILS", "").split(",") if e.strip()}
stats = Stats(DATA_DIR / "stats.db")


def is_admin_pid(pid: int | None) -> bool:
    acct = db.account(pid) if pid else None
    return bool(acct and acct["verified"] and acct["email"].lower() in ADMIN_EMAILS)


def is_admin(request: Request) -> bool:
    key = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
    return is_admin_pid(db.profile_for(key) if key else None)


stats.install(app, is_admin)
for kind, text in {"signup": "Account made (unconfirmed)", "verified": "Email confirmed", "login": "Signed in",
                   "login_fail": "Wrong password", "unverified_login": "Sign-in before confirming", "captcha_fail": "Failed are-you-human check",
                   "rate_limited": "Rate limited (429)", "limit_hit": "Hit a sign-in/sign-up/email limit", "reset_request": "Password reset asked for", "reset_done": "Password reset",
                   "magic_request": "Passwordless code requested", "flag_submit": "Spot ground check submitted", "feedback_submit": "Feedback submitted",
                   "signup_taken_email": "Sign-up with an email in use", "account_deleted": "Account deleted", "new_profile": "New device profile"}.items():
    stats.label(kind, text)
_one = lambda sql: (db.one(sql) or [0])[0]
stats.gauge("Device profiles", lambda: _one("SELECT COUNT(*) FROM profiles"), "Users")
stats.gauge("Accounts", lambda: _one("SELECT COUNT(*) FROM accounts WHERE verified = 1"), "Users")
stats.gauge("Unconfirmed sign-ups", lambda: _one("SELECT COUNT(*) FROM accounts WHERE verified = 0"), "Users")
stats.gauge("Devices seen, 7 days", lambda: db.one("SELECT COUNT(*) FROM keys WHERE seen > ?", time.time() - 7 * 86400)[0], "Users")
stats.gauge("Star reviews", lambda: _one("SELECT COUNT(*) FROM items WHERE kind = 'review' AND value != 'null'"), "Content")
stats.gauge("Saved spots", lambda: _one("SELECT COUNT(*) FROM items WHERE kind = 'saved' AND value != 'null'"), "Content")
stats.gauge("Own places", lambda: _one("SELECT COUNT(*) FROM items WHERE kind = 'place' AND value != 'null'"), "Content")
stats.gauge("Flights logged", lambda: _one("SELECT COUNT(*) FROM items WHERE kind = 'flight' AND value != 'null'"), "Content")
stats.gauge("Photos", lambda: _one("SELECT COUNT(*) FROM photos"), "Content")
stats.gauge("Push subscriptions", lambda: _one("SELECT COUNT(*) FROM push_subs"), "Content")
stats.gauge("Ground checks", lambda: _one("SELECT COUNT(*) FROM spot_flags"), "Content")
stats.gauge("Feedback", lambda: _one("SELECT COUNT(*) FROM feedback"), "Content")


# ---------------------------------------------------------------- auth

def profile(authorization: str = Header(default="")) -> int:
    key = authorization.removeprefix("Bearer ").strip()
    pid = db.profile_for(key) if key else None
    if not pid:
        raise HTTPException(401, "unknown key")
    return pid


def region_ok(region: str) -> str:
    if not REGION_RE.match(region):
        raise HTTPException(400, "bad region")
    return region


_made: dict[str, list[float]] = defaultdict(list)


def client_ip(req: Request) -> str:
    return req.headers.get("cf-connecting-ip") or (req.client.host if req.client else "?")


# ---------------------------------------------------------------- profile + linking

@app.get("/api/health")
def health():
    accts = (["accounts", "magic"] if mail.configured() else []) + oauth.enabled()
    return {"ok": True, "features": ["sync", "flights", "photos", "forecast", "rerank", "reviews", "flags", "feedback"]
            + accts + (["push"] if push else []) + (["builds"] if _builds_ready() else []),
            "turnstile": turnstile.SITE_KEY or None}


@app.post("/api/profile")
def new_profile(req: Request):
    ip = client_ip(req)
    now = time.time()
    _made[ip] = [t for t in _made[ip] if now - t < 86400]
    if len(_made[ip]) >= 30:
        raise HTTPException(429, "too many new profiles from here today")
    _made[ip].append(now)
    _, key = db.new_profile()
    stats.event("new_profile", req)
    return {"key": key}


@app.get("/api/me")
def me(pid: int = Depends(profile)):
    acct = db.account(pid)
    return {"devices": db.devices(pid), "counts": db.counts(pid),
            "username": acct["username"] if acct and acct["verified"] else None, "admin": is_admin_pid(pid),
            "has_password": db.has_password(pid) if acct else False}


# ---------------------------------------------------------------- accounts
#
# Made with a username, an email and a password; it can't sign in, and its reviews don't show, until
# the email link is opened. Bots are kept out by Cloudflare Turnstile and per-address limits; nothing
# says whether an email has an account (sign-up and "forgot password" answer the same either way).

EMAIL_RE = re.compile(r"^[^@\s<>,;\"']{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$")


class Signup(BaseModel):
    username: str = Field(max_length=40)
    email: str = Field(max_length=254)
    password: str = Field(max_length=200)
    captcha: str | None = Field(default=None, max_length=2048)


class Login(BaseModel):
    username: str = Field(max_length=254)  # or the email
    password: str = Field(max_length=200)


def tries(bucket: dict, who: str, limit: int, window: float = 600) -> None:
    now = time.time()
    bucket[who] = [t for t in bucket[who] if now - t < window]
    if len(bucket[who]) >= limit:
        stats.event("limit_hit", ip=who if not who.startswith(("user:", "to:")) else "", detail=who.split(":")[0] if ":" in who else None)
        raise HTTPException(429, "too many tries, wait a while and try again")
    bucket[who].append(now)


_logins: dict[str, list[float]] = defaultdict(list)
_signups: dict[str, list[float]] = defaultdict(list)
_mails: dict[str, list[float]] = defaultdict(list)


def good_password(pw: str, username: str = "", email: str = "") -> None:
    low = pw.lower()
    if len(pw) < 10:
        raise HTTPException(400, "pick a password of at least 10 characters")
    if len(set(pw)) < 5 or (username and username.lower() in low) or (email and email.split("@")[0].lower() in low) \
            or low in {"password123", "1234567890", "qwertyuiop", "password12", "letmein123", "iloveyou12"}:
        raise HTTPException(400, "that password's too easy to guess")


def captcha_ok(token: str | None, req: Request) -> None:
    if not turnstile.check(token, client_ip(req)):
        stats.event("captcha_fail", req)
        raise HTTPException(403, "the are-you-human check didn't pass: try again")


def accounts_on() -> None:
    if not mail.configured():
        raise HTTPException(503, "accounts aren't switched on here yet")


@app.post("/api/account/signup")
def signup(body: Signup, req: Request, authorization: str = Header(default="")):
    accounts_on()
    ip = client_ip(req)
    tries(_signups, ip, 5, 86400)  # five accounts a day from one address is plenty for people
    captcha_ok(body.captcha, req)
    name, email = body.username.strip(), body.email.strip().lower()
    if not USER_RE.match(name):
        raise HTTPException(400, "usernames are 3 to 24 letters, numbers, dots, dashes or underscores")
    if not EMAIL_RE.match(email):
        raise HTTPException(400, "that email doesn't look right")
    good_password(body.password, name, email)
    key = authorization.removeprefix("Bearer ").strip()
    pid = db.profile_for(key) if key else None
    try:
        new_pid, new_key = db.signup(pid, name, email, body.password)
    except Taken as e:
        if e.args[0] == "username":
            raise HTTPException(409, "that username's taken")
        # the email has an account: tell its owner, and answer as if it worked so this can't be used
        # to find out who's signed up
        acct = db.by_email(email)
        stats.event("signup_taken_email", req)
        tries(_mails, "to:" + email, 3, 3600)
        mail.taken(email, acct["username"])
        return {"key": key or None, "check_email": True}
    stats.event("signup", req, name)
    tries(_mails, "to:" + email, 3, 3600)
    mail.verify(email, name, db.new_token(new_pid, "verify"))
    # this device keeps its key (and everything on it); a device with none gets the new profile's
    return {"key": new_key or key, "check_email": True}


class Token(BaseModel):
    token: str = Field(max_length=100)


@app.post("/api/account/verify")
def verify(body: Token, req: Request):
    tries(_logins, client_ip(req), 20)
    key = db.verify(body.token)
    if not key:
        raise HTTPException(404, "that link has expired or was already used: sign in, or sign up again")
    name = db.account(db.profile_for(key))["username"]
    stats.event("verified", req, name)
    return {"key": key, "username": name}


@app.post("/api/account/login")
def login(body: Login, req: Request):
    who = body.username.strip()
    tries(_logins, client_ip(req), 20)
    tries(_logins, "user:" + who.lower(), 10, 3600)  # slows guessing at one account from many addresses
    try:
        key = db.login(who, body.password)
    except NotVerified:
        acct = db.by_email(who.lower()) or db.one("SELECT profile_id, username, email FROM accounts WHERE username = ?", who)
        if acct:
            try:
                tries(_mails, "to:" + acct["email"], 3, 3600)
                mail.verify(acct["email"], acct["username"], db.new_token(acct["profile_id"], "verify"))
            except HTTPException:
                pass
        stats.event("unverified_login", req)
        raise HTTPException(403, "confirm your email first: we've sent the link again")
    if not key:
        stats.event("login_fail", req)
        raise HTTPException(401, "wrong username or password")
    name = db.account(db.profile_for(key))["username"]
    stats.event("login", req, name)
    return {"key": key, "username": name}


class Forgot(BaseModel):
    email: str = Field(max_length=254)
    captcha: str | None = Field(default=None, max_length=2048)


@app.post("/api/account/forgot")
def forgot(body: Forgot, req: Request):
    accounts_on()
    tries(_mails, client_ip(req), 5, 3600)
    captcha_ok(body.captcha, req)
    email = body.email.strip().lower()
    acct = db.by_email(email) if EMAIL_RE.match(email) else None
    stats.event("reset_request", req)
    if acct:
        try:
            tries(_mails, "to:" + email, 3, 3600)
            mail.reset(email, acct["username"], db.new_token(acct["profile_id"], "reset"))
        except HTTPException:
            pass  # quietly: the answer mustn't differ
    return {"ok": True}  # the same whether or not there's an account


class Reset(BaseModel):
    token: str = Field(max_length=100)
    password: str = Field(max_length=200)


@app.post("/api/account/reset")
def reset(body: Reset, req: Request):
    tries(_logins, client_ip(req), 20)
    good_password(body.password)
    key = db.reset_password(body.token, body.password)
    if not key:
        raise HTTPException(404, "that link has expired or was already used: ask for a new one")
    name = db.account(db.profile_for(key))["username"]
    stats.event("reset_done", req, name)
    return {"key": key, "username": name}


@app.post("/api/account/logout")
def logout(authorization: str = Header(default=""), pid: int = Depends(profile)):
    db.drop_key(authorization.removeprefix("Bearer ").strip())
    return {"ok": True}


class NewPassword(BaseModel):
    old: str = Field(default="", max_length=200)
    new: str = Field(max_length=200)


@app.post("/api/account/password")
def password(body: NewPassword, req: Request, authorization: str = Header(default=""), pid: int = Depends(profile)):
    tries(_logins, client_ip(req), 20)
    acct = db.account(pid) or {}
    good_password(body.new, acct.get("username", ""), acct.get("email", ""))
    if not db.set_password(pid, body.old or "", body.new, authorization.removeprefix("Bearer ").strip()):
        raise HTTPException(403, "that's not your current password")
    return {"ok": True}


class Delete(BaseModel):
    password: str = Field(max_length=200)


@app.post("/api/account/delete")
def delete_account(body: Delete, req: Request, pid: int = Depends(profile)):
    tries(_logins, client_ip(req), 20)
    row = db.one("SELECT pw, pw_set FROM accounts WHERE profile_id = ?", pid)
    if not row:
        raise HTTPException(403, "there's no account here")
    if row["pw_set"] == 0:  # never set a password (Apple / Google / email code): typing DELETE confirms
        if body.password.strip().upper() != "DELETE":
            raise HTTPException(403, "type DELETE to confirm")
    elif not check_pw(body.password, row["pw"]):
        raise HTTPException(403, "that's not your password")
    ids = [r["id"] for r in db.q("SELECT id FROM photos WHERE profile_id = ?", pid)]
    db.delete_account(pid)
    drop_builds(pid)
    stats.event("account_deleted", req)
    for i in ids:
        photos.delete(i, PHOTO_DIR)
    return {"ok": True}


class MagicStart(BaseModel):
    email: str = Field(max_length=254)
    captcha: str | None = Field(default=None, max_length=2048)


@app.post("/api/account/magic/start")
def magic_start(body: MagicStart, req: Request):
    accounts_on()
    tries(_mails, client_ip(req), 10, 3600)
    captcha_ok(body.captcha, req)
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(400, "that email doesn't look right")
    tries(_mails, "magic:" + email, 4, 3600)
    acct = db.by_email(email)
    code, tok = db.new_email_code(email)
    mail.magic_code(email, code, tok, existing_user=acct["username"] if acct else None)
    stats.event("magic_request", req)
    return {"ok": True}


class MagicComplete(BaseModel):
    email: str | None = Field(default=None, max_length=254)
    code: str | None = Field(default=None, max_length=16)
    token: str | None = Field(default=None, max_length=120)


@app.post("/api/account/magic/complete")
def magic_complete(body: MagicComplete, req: Request, authorization: str = Header(default="")):
    tries(_logins, client_ip(req), 20)
    verified_email: str | None = None
    if body.token:
        verified_email = db.consume_magic_token(body.token.strip())
    elif body.email and body.code:
        em = body.email.strip().lower()
        if db.consume_email_code(em, body.code):
            verified_email = em
    else:
        raise HTTPException(400, "enter the 6-digit code or open the link from your email")
    if not verified_email:
        raise HTTPException(401, "that code or link is invalid or expired — ask for a new one")

    key_in = authorization.removeprefix("Bearer ").strip()
    current_pid = db.profile_for(key_in) if key_in else None
    new_key, username, created = db.login_or_create_by_email(verified_email, current_pid)
    stats.event("login", req, username)
    return {"key": new_key, "username": username, "created": created}


# ---------------------------------------------------------------- Sign in with Apple / Google (oauth.py)

OAUTH_COOKIE = "sp_oauth"


def _oauth_back(then: str, frag: str) -> RedirectResponse:
    r = RedirectResponse(f"{oauth.safe_then(then)}#{frag}", status_code=303)
    r.delete_cookie(OAUTH_COOKIE, path="/api/account/", secure=True, httponly=True, samesite="none")
    return r


@app.get("/api/account/{provider}/start")
def oauth_start(provider: str, req: Request, then: str = "/"):
    if provider not in oauth.PROVIDERS:
        raise HTTPException(404, "unknown sign-in")
    tries(_logins, client_ip(req), 30, 600)
    try:
        url, state = oauth.start(provider, req.headers.get("host"), then)
    except oauth.Failed as e:
        return _oauth_back(then, f"oautherr={provider}-off")
    r = RedirectResponse(url, status_code=302)
    # ties the answer to this browser; SameSite=None because Apple's answer is a cross-site POST
    r.set_cookie(OAUTH_COOKIE, state, max_age=oauth.STATE_S, path="/api/account/", secure=True, httponly=True, samesite="none")
    stats.event("oauth_start", req, detail=provider)
    return r


@app.api_route("/api/account/{provider}/callback", methods=["GET", "POST"])
async def oauth_callback(provider: str, req: Request):
    if provider not in oauth.PROVIDERS:
        raise HTTPException(404, "unknown sign-in")
    f = dict(await req.form()) if req.method == "POST" else dict(req.query_params)
    state = str(f.get("state") or "")
    rec = oauth.take_state(state) if state and state == req.cookies.get(OAUTH_COOKIE) else None
    if not rec or rec["p"] != provider:
        return _oauth_back("/", "oautherr=expired")
    if f.get("error") or not f.get("code"):
        return _oauth_back(rec["then"], "oautherr=cancelled")
    try:
        code = await asyncio.to_thread(oauth.finish, rec, str(f["code"]), f.get("user"))
    except oauth.Failed as e:
        log.warning("oauth %s failed: %s", provider, e)
        return _oauth_back(rec["then"], "oautherr=failed")
    return _oauth_back(rec["then"], f"oauth={code}")


class OAuthComplete(BaseModel):
    code: str = Field(max_length=80)


@app.post("/api/account/oauth/complete")
def oauth_complete(body: OAuthComplete, req: Request, authorization: str = Header(default="")):
    tries(_logins, client_ip(req), 20)
    who = oauth.take_code(body.code.strip())
    if not who:
        raise HTTPException(401, "that sign-in has expired, try again")
    if not who["email"]:
        raise HTTPException(400, "your account didn't share a verified email, so we can't make a Spotter account from it")
    key_in = authorization.removeprefix("Bearer ").strip()
    current_pid = db.profile_for(key_in) if key_in else None
    key, username, created = db.login_by_oauth(who["p"], who["sub"], who["email"], who["name"], current_pid)
    stats.event("login", req, username)
    return {"key": key, "username": username, "created": created, "via": who["p"]}


class UsernameBody(BaseModel):
    username: str = Field(max_length=40)


@app.post("/api/account/username")
def update_username(body: UsernameBody, pid: int = Depends(profile)):
    name = body.username.strip()
    if not USER_RE.match(name):
        raise HTTPException(400, "usernames are 3 to 24 letters, numbers, dots, dashes or underscores")
    try:
        db.rename_username(pid, name)
    except Taken:
        raise HTTPException(409, "that username's taken")
    return {"username": name}


# ---------------------------------------------------------------- ground-truth flags & feedback

VALID_FLAGS = {"clear", "nodrones", "fenced", "busy", "gap"}
_flags_rate: dict[str, list[float]] = defaultdict(list)
_feedback_rate: dict[str, list[float]] = defaultdict(list)


@app.get("/api/flags")
def get_flags(region: str, drone: str, spot: str):
    region_ok(region)
    if not DRONE_RE.match(drone) or len(spot) > 100:
        raise HTTPException(400, "bad spot")
    return db.spot_flags(region, drone, spot)


class FlagBody(BaseModel):
    region: str
    drone: str
    spot: str = Field(max_length=100)
    flag: str = Field(max_length=24)
    note: str = Field(default="", max_length=240)


@app.post("/api/flags")
def post_flag(body: FlagBody, req: Request, authorization: str = Header(default="")):
    region = region_ok(body.region)
    if not DRONE_RE.match(body.drone) or body.flag not in VALID_FLAGS:
        raise HTTPException(400, "invalid flag")
    ip = client_ip(req)
    tries(_flags_rate, ip, 30, 3600)
    key = authorization.removeprefix("Bearer ").strip()
    pid = db.profile_for(key) if key else None
    db.add_spot_flag(region, body.drone, body.spot, body.flag, body.note.strip(), hash_key("flag:" + ip), pid)
    stats.event("flag_submit", req, body.flag)
    return db.spot_flags(region, body.drone, body.spot)


class FeedbackBody(BaseModel):
    kind: str = Field(default="idea", max_length=24)
    message: str = Field(min_length=3, max_length=2000)
    email: str = Field(default="", max_length=254)
    page: str = Field(default="", max_length=200)


@app.post("/api/feedback")
def post_feedback(body: FeedbackBody, req: Request):
    ip = client_ip(req)
    tries(_feedback_rate, ip, 10, 3600)
    msg = body.message.strip()
    if len(msg) < 3:
        raise HTTPException(400, "write a quick note first")
    db.add_feedback(body.kind.strip() or "idea", msg, body.email.strip(), body.page.strip(), hash_key("fb:" + ip))
    stats.event("feedback_submit", req, body.kind)
    log.info("feedback [%s]: %s", body.kind, msg[:120])
    return {"ok": True}


# ---------------------------------------------------------------- dynamic spot share previews (/s/<region>/<profile>/<id>)

WEB_DATA_DIR = Path(os.environ.get("SPOTTER_WEB_DATA", "/data/web_data"))
_SHARE_CACHE: dict[tuple[str, str], dict[str, dict]] = {}


def _load_share_index(region: str, profile_key: str) -> dict[str, dict]:
    ck = (region, profile_key)
    if ck in _SHARE_CACHE:
        return _SHARE_CACHE[ck]
    path = WEB_DATA_DIR / region / f"spots_{profile_key}.geojson"
    if not path.exists():
        return {}
    try:
        geo = json.loads(path.read_text(encoding="utf-8"))
        by_id = {f["properties"]["id"]: f["properties"] for f in geo.get("features", []) if f.get("properties", {}).get("id")}
        if len(_SHARE_CACHE) >= 16:
            _SHARE_CACHE.pop(next(iter(_SHARE_CACHE)))
        _SHARE_CACHE[ck] = by_id
        return by_id
    except Exception:
        return {}


_OG_CACHE: dict[tuple[str, str, str], bytes] = {}


def _region_json(region: str, name: str) -> dict:
    path = WEB_DATA_DIR / region / name
    try:
        return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    except Exception:
        return {}


_DETAILS_CACHE: dict[tuple[str, str], tuple[float, dict]] = {}


@app.get("/api/spotdetail")
def spot_detail(region: str, drone: str, spot: str):
    """One spot's extras (gap/tree positions, why, links, line) from spot_details_<drone>.json.

    Opening a spot on a slow phone link used to pull the whole region's file (~1 MB, ~230 KB gzipped)
    before the 3D view could show its gaps; this is a few KB. Cached per file, refreshed when the
    Mac's pipeline sync replaces the file (mtime).
    """
    region_ok(region)
    if not DRONE_RE.match(drone) or len(spot) > 100:
        raise HTTPException(400, "bad spot")
    path = WEB_DATA_DIR / region / f"spot_details_{drone}.json"
    try:
        mtime = path.stat().st_mtime
    except OSError:
        raise HTTPException(404, "no details")
    ck = (region, drone)
    hit = _DETAILS_CACHE.get(ck)
    if not hit or hit[0] != mtime:
        try:
            hit = (mtime, json.loads(path.read_text(encoding="utf-8")))
        except Exception:
            raise HTTPException(404, "no details")
        if len(_DETAILS_CACHE) >= 8 and ck not in _DETAILS_CACHE:
            _DETAILS_CACHE.pop(next(iter(_DETAILS_CACHE)))
        _DETAILS_CACHE[ck] = hit
    v = hit[1].get(spot)
    if v is None:
        raise HTTPException(404, "no such spot")
    return Response(json.dumps(v, separators=(",", ":")), media_type="application/json",
                    headers={"Cache-Control": "public, max-age=300, stale-while-revalidate=86400"})


# Shared built spots (/s/b/<token>): registered before /s/<region>/<profile>/<id>, which would match them too.
@app.get("/s/og/b/{token}.png")
def shared_share_image(token: str):
    b = _shared(token)
    card = _shared_card(b) if b else None
    if not card:
        return RedirectResponse("/og-image.png")
    key = ("b", token, str(b["done"]))
    png = _OG_CACHE.get(key)
    if png is None:
        from spotfinder import scoring

        drone, p, details = card
        prof = scoring.PROFILES.get(drone)
        try:
            png = ogcard.render(p, drone, prof.label if prof else drone, None, details,
                                (prof.radius_cells + 0.5) * 50 if prof else None)
        except Exception:
            log.exception("og card failed for a shared build")
            return RedirectResponse("/og-image.png")
        if len(_OG_CACHE) >= 256:
            _OG_CACHE.pop(next(iter(_OG_CACHE)))
        _OG_CACHE[key] = png
    return Response(png, media_type="image/png", headers={"Cache-Control": "public, max-age=3600"})


@app.get("/s/b/{token}", response_class=HTMLResponse)
def shared_share_card(token: str):
    b = _shared(token)
    card = _shared_card(b) if b else None
    if not card:
        return RedirectResponse("/")
    drone, p, _ = card
    name = b["name"] or p.get("title") or "A spot"
    score = int(p.get("score") or 0)
    s = p.get("stats") or {}
    og_title = f"{name}: built on Spotter"
    og_desc = (f"Scores {score}/100 for {drone}. {int(s.get('gaps') or 0)} gaps, {int(s.get('lone_trees') or 0)} lone "
               "trees. Built from 1 m EA LiDAR on Spotter, with a 3D model and a flight line.")
    pub = mail.PUBLIC_URL
    target = f"/?b={token}"
    og_img = f"{pub}/s/og/b/{token}.png"
    e = html_lib.escape
    return HTMLResponse(f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>{e(og_title)}</title>
  <meta name="description" content="{e(og_desc)}" />
  <meta name="robots" content="noindex" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="FPV Spot Finder" />
  <meta property="og:title" content="{e(og_title)}" />
  <meta property="og:description" content="{e(og_desc)}" />
  <meta property="og:url" content="{e(f'{pub}/s/b/{token}')}" />
  <meta property="og:image" content="{e(og_img)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="{e(og_title)}" />
  <meta name="twitter:description" content="{e(og_desc)}" />
  <meta name="twitter:image" content="{e(og_img)}" />
  <meta http-equiv="refresh" content="0;url={e(target)}" />
</head>
<body style="background:#090c10;color:#f0f4f8;font-family:system-ui,sans-serif;padding:40px;text-align:center;">
  <p>Opening <strong>{e(name)}</strong> in 3D…</p>
  <p><a href="{e(target)}" style="color:#c6ff33;">Continue to spot →</a></p>
  <script>location.replace({json.dumps(target)});</script>
</body>
</html>""")


@app.get("/s/og/{region}/{profile_key}/{spot_id}.png")
def spot_share_image(region: str, profile_key: str, spot_id: str):
    """Per-spot 1200x630 share image (see ogcard.py); falls back to the generic og-image.png."""
    if not REGION_RE.match(region) or not DRONE_RE.match(profile_key) or len(spot_id) > 80:
        return RedirectResponse("/og-image.png")
    key = (region, profile_key, spot_id)
    png = _OG_CACHE.get(key)
    if png is None:
        idx = _load_share_index(region, profile_key)
        p = idx.get(spot_id)
        if not p:
            return RedirectResponse("/og-image.png")
        prof = (_region_json(region, "meta.json").get("profiles") or {}).get(profile_key) or {}
        details = _region_json(region, f"spot_details_{profile_key}.json").get(spot_id)
        try:
            png = ogcard.render(p, profile_key, prof.get("label") or profile_key, len(idx), details, prof.get("radius_m"))
        except Exception:
            log.exception("og card failed for %s", key)
            return RedirectResponse("/og-image.png")
        if len(_OG_CACHE) >= 256:
            _OG_CACHE.pop(next(iter(_OG_CACHE)))
        _OG_CACHE[key] = png
    return Response(png, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


LINE_RE = re.compile(r"[\w-]{16,600}", re.ASCII)


@app.get("/s/{region}/{profile_key}/{spot_id}", response_class=HTMLResponse)
def spot_share_card(region: str, profile_key: str, spot_id: str, l: str = ""):
    if not REGION_RE.match(region) or not DRONE_RE.match(profile_key) or len(spot_id) > 80:
        return RedirectResponse("/")
    p = _load_share_index(region, profile_key).get(spot_id)
    # ?l= is a pilot's edited line, packed into the link (web/src/lineedit.js); the web app checks and draws it
    line = l if LINE_RE.fullmatch(l) else ""
    q = f"&line={line}" if line else ""
    target = f"/?region={region}{q}#{profile_key}.{spot_id}"
    if not p:
        # the line knows where it belongs, so the app can still find the spot after a re-score
        return RedirectResponse(f"/?region={region}{q}#{profile_key}.{quote(spot_id)}" if line else f"/?region={region}")
    s = p.get("stats") or {}
    pct = int((p.get("legal") or {}).get("a3_clear_pct") or 0)
    a3_label = "A3 Clear (5\")" if pct >= 90 else (f"Part A3 ({pct}%)" if pct >= 30 else "Sub-250g A1")
    title = p.get("title") or "FPV Spot"
    if line:
        title = f"A line at {title}"
    loc = p.get("locality") or region.replace("-", " ").title()
    score = int(p.get("score") or 0)
    gaps = int(s.get("gaps") or 0)
    lone = int(s.get("lone_trees") or 0)
    tall = round(float(s.get("max_height_m") or 0))
    og_title = f"{title} ({score}/100) — {loc} | FPV Spot Finder"
    og_desc = f"{a3_label} · {gaps} gaps, {lone} lone trees, tallest {tall} m. Explore 1m EA LiDAR terrain and playable 3D flight lines on FPV Spot Finder UK."
    pub = mail.PUBLIC_URL
    share_url = f"{pub}/s/{region}/{profile_key}/{spot_id}" + (f"?l={line}" if line else "")
    canonical = f"{pub}/?region={region}#{profile_key}.{spot_id}"
    og_img = f"{pub}/s/og/{region}/{profile_key}/{quote(spot_id)}.png"
    return HTMLResponse(f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>{html_lib.escape(og_title)}</title>
  <meta name="description" content="{html_lib.escape(og_desc)}" />
  <link rel="canonical" href="{html_lib.escape(canonical)}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="FPV Spot Finder" />
  <meta property="og:title" content="{html_lib.escape(og_title)}" />
  <meta property="og:description" content="{html_lib.escape(og_desc)}" />
  <meta property="og:url" content="{html_lib.escape(share_url)}" />
  <meta property="og:image" content="{html_lib.escape(og_img)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="{html_lib.escape(og_title)}" />
  <meta name="twitter:description" content="{html_lib.escape(og_desc)}" />
  <meta name="twitter:image" content="{html_lib.escape(og_img)}" />
  <meta http-equiv="refresh" content="0;url={html_lib.escape(target)}" />
</head>
<body style="background:#090c10;color:#f0f4f8;font-family:system-ui,sans-serif;padding:40px;text-align:center;">
  <p>Opening <strong>{html_lib.escape(title)}</strong> in 3D…</p>
  <p><a href="{html_lib.escape(target)}" style="color:#c6ff33;">Continue to spot →</a></p>
  <script>location.replace({json.dumps(target)});</script>
</body>
</html>""")


# ---------------------------------------------------------------- reviews (public: stars and words from accounts)

@app.get("/api/reviews")
def reviews(region: str, drone: str, spot: str):
    region_ok(region)
    if not DRONE_RE.match(drone) or len(spot) > 100:
        raise HTTPException(400, "bad spot")
    out = db.reviews(region, f"{drone}/{spot}")
    n = len(out)
    return {"avg": round(sum(r["stars"] for r in out) / n, 1) if n else None, "n": n, "reviews": out[:50]}


class Hide(BaseModel):
    region: str
    drone: str
    spot: str = Field(max_length=100)
    user: str = Field(max_length=40)


@app.post("/api/reviews/hide")
def hide_review(body: Hide, pid: int = Depends(profile)):
    if not is_admin_pid(pid):
        raise HTTPException(403, "not allowed")
    region_ok(body.region)
    if not DRONE_RE.match(body.drone) or not db.hide_review(body.region, f"{body.drone}/{body.spot}", body.user):
        raise HTTPException(404, "no such review")
    return {"ok": True}


@app.get("/api/reviews/summary")
def review_summary(region: str, drone: str):
    region_ok(region)
    if not DRONE_RE.match(drone):
        raise HTTPException(400, "bad drone")
    return db.review_summary(region, drone)


@app.post("/api/link")
def link(pid: int = Depends(profile)):
    return {"code": db.new_link(pid), "expires_in": 600}


class Claim(BaseModel):
    code: str = Field(max_length=20)


_claims: dict[str, list[float]] = defaultdict(list)


@app.post("/api/link/claim")
def claim(body: Claim, req: Request):
    ip = client_ip(req)
    now = time.time()
    _claims[ip] = [t for t in _claims[ip] if now - t < 600]
    if len(_claims[ip]) >= 10:  # 32^8 codes, 10 tries per 10 minutes: not guessable
        raise HTTPException(429, "too many tries, wait a few minutes")
    _claims[ip].append(now)
    key = db.claim_link(body.code)
    if not key:
        raise HTTPException(404, "that code isn't valid (they last 10 minutes)")
    return {"key": key}


# ---------------------------------------------------------------- sync

class Change(BaseModel):
    kind: str
    k: str = Field(max_length=200)
    value: dict | None
    t: float


class SyncBody(BaseModel):
    region: str
    rev: int = 0
    changes: list[Change] = Field(default_factory=list, max_length=5000)


@app.post("/api/sync")
def sync(body: SyncBody, pid: int = Depends(profile)):
    region = region_ok(body.region)
    changes = []
    for c in body.changes:
        if c.kind not in KINDS:
            raise HTTPException(400, f"bad kind {c.kind}")
        if c.value is not None and len(json.dumps(c.value)) > 20000:
            raise HTTPException(413, "item too big")
        changes.append(c.model_dump())
    if changes:
        db.merge(pid, region, changes)
    items, rev = db.since(pid, region, body.rev)
    return {"items": items, "rev": rev, "photos": photo_index(pid, region)}


def photo_index(pid: int, region: str) -> dict:
    out: dict = defaultdict(list)
    for r in db.q("SELECT id, flight_id, w, h FROM photos WHERE profile_id = ? AND region = ? ORDER BY created", pid, region):
        out[r["flight_id"]].append({"id": r["id"], "w": r["w"], "h": r["h"]})
    return out


# ---------------------------------------------------------------- photos

@app.post("/api/photos")
async def upload(region: str, flight: str, file: UploadFile = File(...), pid: int = Depends(profile)):
    region_ok(region)
    if len(flight) > 100:
        raise HTTPException(400, "bad flight id")
    if db.one("SELECT COUNT(*) AS n FROM photos WHERE profile_id = ?", pid)["n"] >= MAX_PHOTOS:
        raise HTTPException(413, "photo limit reached")
    raw = await file.read(MAX_UPLOAD + 1)
    if len(raw) > MAX_UPLOAD:
        raise HTTPException(413, "photo too big (30 MB max)")
    try:
        info = await asyncio.to_thread(photos.save, raw, PHOTO_DIR)
    except Exception as e:
        raise HTTPException(415, f"can't read that image ({e.__class__.__name__})")
    db.write(lambda c: c.execute("INSERT INTO photos (id, profile_id, region, flight_id, w, h, created) VALUES (?, ?, ?, ?, ?, ?, ?)",
                                 (info["id"], pid, region, flight, info["w"], info["h"], time.time())))
    return info


@app.delete("/api/photos/{photo_id}")
def delete_photo(photo_id: str, pid: int = Depends(profile)):
    row = db.one("SELECT id FROM photos WHERE id = ? AND profile_id = ?", photo_id, pid)
    if not row:
        raise HTTPException(404, "no such photo")
    db.write(lambda c: c.execute("DELETE FROM photos WHERE id = ?", (photo_id,)))
    photos.delete(photo_id, PHOTO_DIR)
    return {"ok": True}


@app.get("/api/photos/{name}")
def get_photo(name: str):
    # ids are 128-bit random: the link is the permission, so <img> tags work without headers
    if not re.fullmatch(r"[\w-]{20,30}(_t)?\.jpg", name):
        raise HTTPException(404)
    path = PHOTO_DIR / name
    if not path.exists():
        raise HTTPException(404)
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=31536000, immutable"})


# ---------------------------------------------------------------- forecast

def watched_spots(pid: int, region: str, drone: str) -> list[dict]:
    """Spots worth a forecast: the ones you 👍 or saved for this drone, then the ones you've flown."""
    out: dict[str, dict] = {}
    for r in db.items(pid, region, "rating"):
        d, _, sid = r["k"].partition("/")
        ll = r.get("ll")
        if r.get("v", 0) > 0 and d == drone and ll:
            out.setdefault(sid, {"id": sid, "title": r.get("title") or sid, "lon": ll[0], "lat": ll[1], "drone": d})
    for r in db.items(pid, region, "saved"):
        d, _, sid = r["k"].partition("/")
        ll = r.get("ll")
        if d == drone and ll:
            out.setdefault(sid, {"id": sid, "title": r.get("title") or sid, "lon": ll[0], "lat": ll[1], "drone": d})
    for f in db.items(pid, region, "flight"):
        ll = f.get("ll")
        if ll and f.get("spot"):
            out.setdefault(f["spot"], {"id": f["spot"], "title": f.get("title") or f["spot"], "lon": ll[0], "lat": ll[1],
                                       "drone": f.get("drone")})
    return list(out.values())


_wx_hits: dict[str, list[float]] = {}
_wx_lock = threading.Lock()
WX_PER_HOUR = 300


@app.get("/api/weather")
def get_weather(lon: float, lat: float, req: Request):
    """Wind and rain for one point (the app's wind strip and top-bar pill), Open-Meteo's shape, 3 days.
    WeatherKit when configured, else Open-Meteo. UK only; ~2 km points cached an hour."""
    if not (-9 < lon < 2.2 and 49.5 < lat < 61.2):
        raise HTTPException(400, "UK only")
    ip, now = client_ip(req), time.time()
    with _wx_lock:
        hits = [t for t in _wx_hits.get(ip, []) if now - t < 3600]
        if len(hits) >= WX_PER_HOUR:
            raise HTTPException(429, "too many weather lookups, wait a while")
        hits.append(now)
        _wx_hits[ip] = hits
        if len(_wx_hits) > 5000:
            for k in [k for k, v in _wx_hits.items() if not v or now - v[-1] > 3600]:
                del _wx_hits[k]
    try:
        return forecast.point(lon, lat)
    except Exception as e:
        raise HTTPException(502, f"weather unavailable ({e.__class__.__name__})")


@app.get("/api/mapkit-token")
def get_mapkit_token(req: Request):
    """Token for Apple's MapKit JS (Look Around). {"token": null} when not set up: the app then hides the button."""
    if not apple.mapkit_ready():
        return {"token": None}
    origin = req.headers.get("origin") or ""
    if not origin:
        ref = req.headers.get("referer") or ""
        m = re.match(r"https?://[^/]+", ref)
        origin = m.group(0) if m else ""
    try:
        return {"token": apple.mapkit_token(origin) or None}
    except Exception as e:
        raise HTTPException(503, f"Look Around token failed ({e.__class__.__name__})")


@app.get("/api/forecast")
def get_forecast(region: str, drone: str = "freestyle5", lon: float | None = None, lat: float | None = None,
                 authorization: str = Header(default="")):
    region_ok(region)
    key = authorization.removeprefix("Bearer ").strip()
    pid = db.profile_for(key) if key else None
    spots = watched_spots(pid, region, drone) if pid else []
    mine = bool(spots)
    if not spots:
        if lon is None or lat is None:
            raise HTTPException(400, "no spots to forecast: pass lon and lat for the region")
        spots = [{"id": None, "title": "the region", "lon": lon, "lat": lat}]
    try:
        out = forecast.week(spots, drone)
    except Exception as e:
        raise HTTPException(502, f"forecast unavailable ({e.__class__.__name__})")
    return {**out, "mine": mine}


# ---------------------------------------------------------------- re-rank with your ratings

class Rerank(BaseModel):
    region: str


@app.get("/api/rerank")
def rerank_status(region: str, pid: int = Depends(profile)):
    return reranker.status(pid, region_ok(region))


@app.post("/api/rerank")
def rerank(body: Rerank, pid: int = Depends(profile)):
    region = region_ok(body.region)
    if not reranker.ready(region):
        raise HTTPException(409, "the server hasn't worked this region out yet")
    ratings = {r["k"]: {"v": r["v"]} for r in db.items(pid, region, "rating") if r.get("v")}
    if not ratings:
        raise HTTPException(400, "rate a few spots first")
    try:
        return reranker.start(pid, region, ratings)
    except Busy as e:
        raise HTTPException(429, str(e))


@app.delete("/api/rerank")
def rerank_drop(region: str, pid: int = Depends(profile)):
    reranker.drop(pid, region_ok(region))
    return reranker.status(pid, region)


# ---------------------------------------------------------------- 3D models on request

SPOT_RE = re.compile(r"^(\d{1,4})-(\d{1,4})$")
_models_made: dict[str, list[float]] = defaultdict(list)


@app.get("/api/models/{region}/{profile_key}/{spot}")
def get_model(region: str, profile_key: str, spot: str, req: Request):
    m = SPOT_RE.match(spot)
    if not m:
        raise HTTPException(400, "bad spot")
    region_ok(region)
    if not models.png(region, spot).exists():  # only new ones cost anything, so only they're limited
        ip, now = client_ip(req), time.time()
        recent = _models_made[ip] = [t for t in _models_made[ip] if now - t < 3600]
        if len(recent) >= 300:
            raise HTTPException(429, "that's a lot of 3D models: try again in a bit")
        recent.append(now)
    try:
        return models.get(region, profile_key, int(m[1]), int(m[2]))
    except NotHere:
        raise HTTPException(404, "the server doesn't have this region's height data yet")
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/models/{region}/{name}")
def get_model_png(region: str, name: str):
    m = re.fullmatch(r"(\d{1,4}-\d{1,4})\.png", name)
    path = models.png(region_ok(region), m[1]) if m else None
    if not path or not path.exists():
        raise HTTPException(404)
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "public, max-age=604800"})


# ---------------------------------------------------------------- build a spot (Pro preview)
#
# Tap a place inside a processed region and the server builds it into a full spot for all three drones
# (builder.py, run one at a time by buildworker.py). Accounts only, unless SPOTTER_BUILDS_OPEN=1 (staging,
# which has no accounts): then any device key builds. Built spots are private to their owner.

MAX_BUILDS = 50          # kept per owner until they delete some
NEAR_OWN_M = 50          # a tap this close to your own build opens it, free
BUILD_POSTS_PER_HOUR = 20
_build_posts: dict[str, list[float]] = defaultdict(list)
_build_lock = threading.Lock()  # one owner's checks, charge and queueing happen together
BUILD_ID_RE = re.compile(r"^b(\d{1,9})$")


def _builds_ready() -> bool:
    try:
        return bool(builder.ready_regions())
    except Exception:
        log.exception("checking build regions")
        return False


def builds_open() -> bool:
    return os.environ.get("SPOTTER_BUILDS_OPEN") == "1"


def build_owner(pid: int = Depends(profile)) -> str:
    if builds_open():
        return f"p{pid}"
    acct = db.account(pid)
    if not acct or not acct["verified"]:
        raise HTTPException(401, "sign in to build spots")
    return f"a{pid}"


def _ms(t):
    return int(t * 1000) if t else None


def _with_preview_url(spots: dict, url: str) -> dict:
    for s in spots.values():
        for prev in ((s.get("feature") or {}).get("properties", {}).get("preview"), (s.get("model") or {}).get("preview")):
            if isinstance(prev, dict):
                prev["file"] = url
    return spots


def _build_json(b: dict, preview_url: str | None = None) -> dict:
    bid = f"b{b['id']}"
    spots = None
    if b["status"] == "ready":
        try:
            spots = json.loads((DATA_DIR / "builds" / bid / "spot.json").read_text())["spots"]
        except (OSError, ValueError, KeyError):
            log.warning("build %s is ready but its files are missing", bid)
        if spots is not None:
            _with_preview_url(spots, preview_url or f"api/builds/{bid}/preview.png?t={b['secret']}")
    return {"id": bid, "status": b["status"], "step": b["step"], "steps": builder.STEPS,
            "ahead": db.builds_queued_before(b["id"]) if b["status"] == "queued" else 0,
            "lat": b["lat"], "lon": b["lon"], "region": b["region"], "name": b["name"],
            "created": _ms(b["created"]), "done": _ms(b["done"]), "error": b["error"], "spots": spots,
            "share": b["share"]}


def _own_build(bid: str, owner: str) -> dict:
    m = BUILD_ID_RE.match(bid)
    b = db.build_get(int(m[1])) if m else None
    if not b or b["owner"] != owner:
        raise HTTPException(404, "no such build")
    return b


def drop_builds(pid: int) -> None:
    """An account (and so its profile) was deleted: its builds, their files and share links go too."""
    for owner in (f"a{pid}", f"p{pid}"):
        for i in db.build_delete_owner(owner):
            shutil.rmtree(DATA_DIR / "builds" / f"b{i}", ignore_errors=True)
        credits.forget(db, owner)


class BuildReq(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    drone: str | None = Field(default=None, max_length=40)  # the drone the app shows: its listed spots count


@app.get("/api/builds")
def list_builds(owner: str = Depends(build_owner)):
    return {"credits": credits.state(db, owner), "regions": builder.ready_regions(),
            "builds": [_build_json(b) for b in db.build_list(owner)]}


@app.post("/api/builds")
def create_build(body: BuildReq, req: Request, owner: str = Depends(build_owner)):
    ip, now = client_ip(req), time.time()
    with _build_lock:
        if len(_build_posts) > 500:  # forget addresses with nothing in the last hour
            for k in [k for k, v in _build_posts.items() if not v or now - v[-1] >= 3600]:
                del _build_posts[k]
        recent = _build_posts[ip] = [t for t in _build_posts[ip] if now - t < 3600]
        if len(recent) >= BUILD_POSTS_PER_HOUR:
            return JSONResponse({"error": "That's a lot of builds from here: try again in an hour.", "build": None}, 429)
        recent.append(now)
    region = builder.region_for(body.lat, body.lon)
    if region is None:
        return JSONResponse({"error": "outside", "regions": builder.ready_regions()}, 422)
    with _build_lock:
        mine = db.build_list(owner)
        for b in mine:  # your own build right here: open it, no charge
            if b["status"] != "failed" and b["region"] == region and builder._metres(body.lat, body.lon, b["lat"], b["lon"]) <= NEAR_OWN_M:
                return JSONResponse(_build_json(b), 200)
        drones = [body.drone] if body.drone in builder_drones() else builder_drones()
        near = [x for d in drones if (x := builder.near_listed(region, d, body.lat, body.lon))]
        if near:
            return JSONResponse({"existing": near[0]}, 409)
        busy = [b for b in mine if b["status"] in ("queued", "building")]
        if busy:
            return JSONResponse({"error": "You have a build on the way: wait for it to finish.", "build": _build_json(busy[0])}, 429)
        if len(mine) >= MAX_BUILDS:
            return JSONResponse({"error": "full", "message": f"You have {MAX_BUILDS} built spots: delete some to build more."}, 409)
        rc = builder.cell_for(region, body.lat, body.lon) or (0, 0)
        if not credits.spend(db, owner, now):
            left = credits.state(db, owner, now)
            return JSONResponse({"error": "No builds left today.", "next_in_s": left["next_in_s"]}, 402)
        try:
            bid = db.build_create(owner, region, body.lat, body.lon, int(rc[0]), int(rc[1]))
        except BaseException:
            credits.refund(db, owner, now)  # charged but not queued: give it back
            raise
    stats.event("build_created", req)
    build_worker.kick()
    return JSONResponse(_build_json(db.build_get(bid)), 201)


def builder_drones() -> list[str]:
    from spotfinder import scoring
    return list(scoring.PROFILES)


@app.get("/api/builds/{bid}")
def get_build(bid: str, owner: str = Depends(build_owner)):
    return _build_json(_own_build(bid, owner))


@app.delete("/api/builds/{bid}", status_code=204)
def delete_build(bid: str, owner: str = Depends(build_owner)):
    b = _own_build(bid, owner)
    db.build_delete(b["id"])
    shutil.rmtree(DATA_DIR / "builds" / f"b{b['id']}", ignore_errors=True)
    return Response(status_code=204)


@app.get("/api/builds/{bid}/preview.png")
def build_preview(bid: str, t: str = "", authorization: str = Header(default="")):
    """The owner's built spot's 3D picture: with the owner's key, or the secret in its address (so <img>
    tags and the 3D loader can fetch it)."""
    m = BUILD_ID_RE.match(bid)
    b = db.build_get(int(m[1])) if m else None
    ok = False
    if b and t:
        ok = secrets.compare_digest(t.encode(), b["secret"].encode())  # (bytes: odd characters can't raise)
    elif b and authorization:
        key = authorization.removeprefix("Bearer ").strip()
        pid = db.profile_for(key) if key else None
        ok = pid is not None and b["owner"] in (f"a{pid}", f"p{pid}")
    path = DATA_DIR / "builds" / f"b{b['id']}" / "preview.png" if b else None
    if not ok or not path.exists():
        raise HTTPException(404)
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "private, max-age=604800"})


# ---- sharing a built spot: an unguessable token (build ids are sequential), until the owner stops it

SHARE_RE = re.compile(r"^[A-Za-z0-9_-]{12,64}$")


@app.post("/api/builds/{bid}/share")
def share_build(bid: str, owner: str = Depends(build_owner)):
    b = _own_build(bid, owner)
    if b["status"] != "ready":
        return JSONResponse({"error": "Only a finished build can be shared."}, 409)
    tok = b["share"] or db.build_share_set(b["id"], secrets.token_urlsafe(12))  # 16 characters
    return {"token": tok, "url": f"/s/b/{tok}"}


@app.delete("/api/builds/{bid}/share", status_code=204)
def unshare_build(bid: str, owner: str = Depends(build_owner)):
    b = _own_build(bid, owner)
    db.build_set(b["id"], share=None)
    return Response(status_code=204)


def _shared(token: str) -> dict | None:
    if not SHARE_RE.match(token or ""):
        return None
    b = db.build_by_share(token)
    return b if b and b["status"] == "ready" else None


def _shared_json(b: dict) -> dict:
    out = _build_json(b, preview_url=f"api/shared/{b['share']}/preview.png")
    by = None
    if b["owner"].startswith("a"):
        acct = db.account(int(b["owner"][1:]))
        by = acct["username"] if acct and acct["verified"] else None
    return {**out, "shared": True, "by": by}


@app.get("/api/shared/{token}")
def get_shared(token: str):
    b = _shared(token)
    if not b:
        raise HTTPException(404, "this link isn't shared any more")
    return _shared_json(b)


@app.get("/api/shared/{token}/preview.png")
def shared_preview(token: str):
    b = _shared(token)
    path = DATA_DIR / "builds" / f"b{b['id']}" / "preview.png" if b else None
    if not path or not path.exists():
        raise HTTPException(404)
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "public, max-age=3600"})


def _shared_card(b: dict) -> tuple[str, dict, dict] | None:
    """The drone a shared build scores best for: (drone, its card's properties, its details)."""
    j = _build_json(b, preview_url=f"api/shared/{b['share']}/preview.png")
    if not j["spots"]:
        return None
    drone, spot = max(j["spots"].items(), key=lambda kv: (kv[1]["feature"]["properties"].get("score") or 0))
    return drone, spot["feature"]["properties"], spot.get("detail") or {}


# ---------------------------------------------------------------- push

class Subscribe(BaseModel):
    region: str
    drone: str = Field(max_length=40)
    sub: dict
    lon: float
    lat: float


@app.get("/api/push/key")
def push_key():
    if not push:
        raise HTTPException(503, "push not set up")
    return {"key": push.public_key}


@app.post("/api/push/subscribe")
def subscribe(body: Subscribe, pid: int = Depends(profile)):
    if not push:
        raise HTTPException(503, "push not set up")
    region_ok(body.region)
    endpoint = body.sub.get("endpoint")
    if not isinstance(endpoint, str) or not endpoint.startswith("https://"):
        raise HTTPException(400, "bad subscription")
    sub = {**body.sub, "center": [body.lon, body.lat]}
    db.write(lambda c: c.execute(
        "INSERT OR REPLACE INTO push_subs (endpoint, profile_id, sub, region, drone, created, last_sent) VALUES (?, ?, ?, ?, ?, ?, NULL)",
        (endpoint, pid, json.dumps(sub), body.region, body.drone, time.time())))
    push.send(body.sub, {"title": "Flying forecast on", "body": "You'll get a heads-up the evening before a good day to fly.",
                         "url": f"./?region={body.region}"})
    return {"ok": True}


class Unsubscribe(BaseModel):
    endpoint: str


@app.post("/api/push/unsubscribe")
def unsubscribe(body: Unsubscribe, pid: int = Depends(profile)):
    db.write(lambda c: c.execute("DELETE FROM push_subs WHERE endpoint = ? AND profile_id = ?", (body.endpoint, pid)))
    return {"ok": True}


@app.get("/api/push/status")
def push_status(endpoint: str, pid: int = Depends(profile)):
    row = db.one("SELECT region, drone FROM push_subs WHERE endpoint = ? AND profile_id = ?", endpoint, pid)
    return {"on": bool(row), **(dict(row) if row else {})}


def tomorrow_message(sub_row) -> dict | None:
    sub = json.loads(sub_row["sub"])
    drone = sub_row["drone"]
    spots = watched_spots(sub_row["profile_id"], sub_row["region"], drone)
    if not spots:
        lon, lat = sub["center"]
        spots = [{"id": None, "title": "your area", "lon": lon, "lat": lat}]
    wk = forecast.week(spots, drone)
    tomorrow = (datetime.now(forecast.TZ) + timedelta(days=1)).date().isoformat()
    day = next((d for d in wk["days"] if d["date"] == tomorrow), None)
    if not day or not day["best"]:
        return None
    b = day["best"]
    hm = lambda s: s[11:16]
    names = [s["title"] for s in day["spots"] if s["id"]]
    where = f" at {names[0]}" + (f" and {len(names) - 1} more of your spots" if len(names) > 1 else "") if names else ""
    first = day["spots"][0] if day["spots"] and day["spots"][0]["id"] else None
    url = f"./?region={sub_row['region']}" + (f"#{drone}.{first['id']}" if first else "")
    return {"title": f"Good flying tomorrow {hm(b['start'])}–{hm(b['end'])}",
            "body": f"Gusts up to {b['gust']} mph, {b['rain']}% rain at most{where}.", "url": url}


async def notify_loop():
    while True:
        try:
            now = datetime.now(forecast.TZ)
            if (now.hour, now.minute) >= NOTIFY_AT and now.hour < 22:
                today = now.date().isoformat()
                for row in db.q("SELECT * FROM push_subs WHERE last_sent IS NULL OR last_sent != ?", today):
                    msg = await asyncio.to_thread(tomorrow_message, row)
                    alive = True
                    if msg:
                        alive = await asyncio.to_thread(push.send, json.loads(row["sub"]), msg)
                    if alive:
                        db.write(lambda c: c.execute("UPDATE push_subs SET last_sent = ? WHERE endpoint = ?", (today, row["endpoint"])))
                    else:
                        db.write(lambda c: c.execute("DELETE FROM push_subs WHERE endpoint = ?", (row["endpoint"],)))
        except Exception:
            log.exception("notify loop")
        await asyncio.sleep(600)
