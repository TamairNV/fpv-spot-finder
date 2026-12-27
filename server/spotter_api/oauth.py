"""Sign in with Apple / Google for Spotter's own accounts (not Authentik).

Flow: /api/account/<p>/start -> provider -> /api/account/<p>/callback (Apple POSTs a form, Google GETs)
-> back to the page with #oauth=<one-time code> -> the page POSTs it to /api/account/oauth/complete with
its own profile key, so the device's saved spots join the account like the email sign-in does.

The id_token comes straight from the provider's token endpoint over TLS (OpenID Connect Core 3.1.3.7),
so its claims are checked (iss, aud, exp, nonce) but its signature isn't fetched and verified.

Settings in deploy/.env (values in the keys vault, service fpv-spotter):
  APPLE_TEAM_ID, APPLE_SIGNIN_SERVICE_ID, APPLE_SIGNIN_KEY_ID, APPLE_SIGNIN_PRIVATE_KEY
  GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
"""
import base64
import hashlib
import json
import os
import secrets
import threading
import time
from urllib.parse import urlencode

import httpx

from . import apple

HOSTS = ("spotter.tamairnv.co.uk", "spotter-staging.isotopicstudios.co.uk")
STATE_S = 600     # time to finish signing in at Apple/Google
CODE_S = 120      # time for the page to swap the one-time code
_lock = threading.Lock()
_states: dict[str, dict] = {}
_codes: dict[str, dict] = {}


class Failed(Exception):
    """Sign-in didn't work; the message is safe to show."""


def _env(n: str) -> str:
    return os.environ.get(n, "").strip()


PROVIDERS = {
    "apple": {
        "auth": "https://appleid.apple.com/auth/authorize",
        "token": "https://appleid.apple.com/auth/token",
        "iss": {"https://appleid.apple.com"},
        "scope": "name email",
        "needs": ("APPLE_TEAM_ID", "APPLE_SIGNIN_SERVICE_ID", "APPLE_SIGNIN_KEY_ID", "APPLE_SIGNIN_PRIVATE_KEY"),
        "client": "APPLE_SIGNIN_SERVICE_ID",
    },
    "google": {
        "auth": "https://accounts.google.com/o/oauth2/v2/auth",
        "token": "https://oauth2.googleapis.com/token",
        "iss": {"https://accounts.google.com", "accounts.google.com"},
        "scope": "openid email profile",
        "needs": ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"),
        "client": "GOOGLE_CLIENT_ID",
    },
}


def ready(p: str) -> bool:
    return p in PROVIDERS and all(_env(n) for n in PROVIDERS[p]["needs"])


def enabled() -> list[str]:
    return [p for p in PROVIDERS if ready(p)]


def base_url(host: str | None) -> str:
    """Our own address for the redirect, from the request's Host when it's one of ours."""
    host = (host or "").split(":")[0].lower()
    return f"https://{host if host in HOSTS else HOSTS[0]}"


def safe_then(then: str | None) -> str:
    """Only a path on this site to go back to."""
    t = (then or "/").strip()
    if not t.startswith("/") or t.startswith("//") or "\\" in t or len(t) > 300:
        return "/"
    return t.split("#")[0]


def _sweep(d: dict) -> None:
    now = time.time()
    for k in [k for k, v in d.items() if v["exp"] < now]:
        del d[k]


def _apple_secret() -> str:
    team, sid, kid = _env("APPLE_TEAM_ID"), _env("APPLE_SIGNIN_SERVICE_ID"), _env("APPLE_SIGNIN_KEY_ID")

    def make(iat, exp):
        return apple.sign({"kid": kid}, {"iss": team, "iat": iat - 60, "exp": exp, "aud": "https://appleid.apple.com", "sub": sid},
                          apple.load_key(_env("APPLE_SIGNIN_PRIVATE_KEY")))
    return apple._cached(("siwa", team, sid, kid), make, 3600)


def start(p: str, host: str | None, then: str | None) -> tuple[str, str]:
    """Where to send the browser, and the state to pin in its cookie."""
    if not ready(p):
        raise Failed(f"{p.title()} sign-in isn't switched on here")
    cfg = PROVIDERS[p]
    state, nonce = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
    q = {"client_id": _env(cfg["client"]), "redirect_uri": f"{base_url(host)}/api/account/{p}/callback",
         "response_type": "code", "scope": cfg["scope"], "state": state, "nonce": nonce}
    rec = {"p": p, "nonce": nonce, "then": safe_then(then), "redirect": q["redirect_uri"], "exp": time.time() + STATE_S}
    if p == "apple":
        q["response_mode"] = "form_post"  # Apple needs it when asking for name/email
    else:
        verifier = secrets.token_urlsafe(48)
        rec["verifier"] = verifier
        q["code_challenge"] = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        q["code_challenge_method"] = "S256"
        q["prompt"] = "select_account"
    with _lock:
        _sweep(_states)
        if len(_states) > 5000:
            raise Failed("too many sign-ins at once, try again in a minute")
        _states[state] = rec
    return f"{cfg['auth']}?{urlencode(q)}", state


def take_state(state: str | None) -> dict | None:
    with _lock:
        rec = _states.pop(state or "", None)
    return rec if rec and rec["exp"] > time.time() else None


def _claims(id_token: str) -> dict:
    try:
        body = id_token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except Exception:
        raise Failed("the sign-in answer couldn't be read")


def finish(rec: dict, code: str, apple_user: str | None = None) -> str:
    """Swap the provider's code for who the person is; return our one-time code for the page."""
    p, cfg = rec["p"], PROVIDERS[rec["p"]]
    form = {"grant_type": "authorization_code", "code": code, "redirect_uri": rec["redirect"], "client_id": _env(cfg["client"])}
    if p == "apple":
        form["client_secret"] = _apple_secret()
    else:
        form["client_secret"] = _env("GOOGLE_CLIENT_SECRET")
        form["code_verifier"] = rec["verifier"]
    try:
        r = httpx.post(cfg["token"], data=form, timeout=15, headers={"Accept": "application/json"})
    except httpx.HTTPError:
        raise Failed(f"couldn't reach {p.title()}, try again")
    if r.status_code != 200:
        try:
            why = r.json().get("error") or ""
        except Exception:
            why = ""
        raise Failed(f"{p.title()} turned the sign-in down ({r.status_code} {why})".strip())
    c = _claims(r.json().get("id_token", ""))
    now = time.time()
    if c.get("iss") not in cfg["iss"]:
        raise Failed("the sign-in came from the wrong place")
    aud = c.get("aud")
    if _env(cfg["client"]) not in (aud if isinstance(aud, list) else [aud]):
        raise Failed("the sign-in was meant for another app")
    if not isinstance(c.get("exp"), (int, float)) or c["exp"] < now - 60:
        raise Failed("the sign-in expired, try again")
    if c.get("nonce") != rec["nonce"]:
        raise Failed("the sign-in didn't match, try again")
    sub = str(c.get("sub") or "")
    email = str(c.get("email") or "").strip().lower()
    verified = c.get("email_verified") in (True, "true")
    if not sub:
        raise Failed("no account id came back")
    name = ""
    if p == "google":
        name = c.get("given_name") or c.get("name") or ""
    elif apple_user:  # Apple sends the name once, on the very first sign-in, outside the token
        try:
            name = (json.loads(apple_user).get("name") or {}).get("firstName") or ""
        except Exception:
            name = ""
    out = secrets.token_urlsafe(24)
    with _lock:
        _sweep(_codes)
        _codes[out] = {"p": p, "sub": sub, "email": email if verified else "", "name": str(name)[:40],
                       "private": c.get("is_private_email") in (True, "true"), "exp": now + CODE_S}
    return out


def take_code(code: str | None) -> dict | None:
    with _lock:
        rec = _codes.pop(code or "", None)
    return rec if rec and rec["exp"] > time.time() else None
