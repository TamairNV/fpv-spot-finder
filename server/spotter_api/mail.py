"""Account emails (confirm your address, passwordless 6-digit codes, password resets).

Supports:
1. Resend HTTPS API (RESEND_API_KEY env var + optional MAIL_FROM) — recommended for high inbox delivery.
2. SMTP (SMTP_USER + SMTP_PASS, e.g. Gmail app password; configurable SMTP_HOST/SMTP_PORT/MAIL_FROM).
3. MAIL_LOG_ONLY=1 for local testing.
"""
import html as html_lib
import json
import logging
import os
import smtplib
import ssl
import threading
import urllib.request
from email.message import EmailMessage

log = logging.getLogger("spotter.mail")

PUBLIC_URL = os.environ.get("PUBLIC_URL", "https://spotter.tamairnv.co.uk").rstrip("/")
sent: list[EmailMessage] = []  # the tests read these


def _resend_key() -> str:
    return os.environ.get("RESEND_API_KEY", "").strip()


def _live() -> bool:
    return bool(_resend_key() or (os.environ.get("SMTP_USER") and os.environ.get("SMTP_PASS")))


def configured() -> bool:
    return _live() or os.environ.get("MAIL_LOG_ONLY") == "1"


def _from_addr() -> str:
    mf = os.environ.get("MAIL_FROM", "").strip()
    if mf:
        return mf
    user = os.environ.get("SMTP_USER", "").strip()
    if user:
        return f"FPV Spot Finder <{user}>"
    return "FPV Spot Finder <no-reply@spotter.tamairnv.co.uk>"


def _render_html(
    heading: str,
    body_lines: list[str],
    cta_label: str | None = None,
    cta_url: str | None = None,
    code: str | None = None,
    foot: str = "",
) -> str:
    paras = "".join(
        f'<p style="margin:0 0 14px;color:#cbd5e1;font-size:15px;line-height:1.55;">{html_lib.escape(line)}</p>'
        for line in body_lines
    )
    code_html = ""
    if code:
        spaced = f"{code[:3]} {code[3:]}" if len(code) == 6 else code
        code_html = (
            f'<div style="margin:20px 0;padding:18px;border-radius:12px;background:#161e27;'
            f'border:1px solid rgba(198,255,51,0.45);text-align:center;">'
            f'<div style="font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#93a4b6;margin-bottom:6px;font-family:ui-monospace,Menlo,monospace;">One-Time Sign-In Code</div>'
            f'<div style="font-size:32px;font-weight:800;letter-spacing:0.18em;color:#c6ff33;font-family:ui-monospace,Menlo,monospace;">{html_lib.escape(spaced)}</div>'
            f"</div>"
        )
    cta_html = ""
    if cta_label and cta_url:
        safe_url = html_lib.escape(cta_url, quote=True)
        cta_html = (
            f'<div style="margin:22px 0 18px;">'
            f'<a href="{safe_url}" style="display:inline-block;padding:12px 22px;border-radius:10px;'
            f'background:#c6ff33;color:#080d03;font-weight:700;font-size:15px;text-decoration:none;">'
            f"{html_lib.escape(cta_label)}</a></div>"
            f'<p style="margin:0 0 14px;font-size:12px;color:#64748b;word-break:break-all;">Or open: '
            f'<a href="{safe_url}" style="color:#38bdf8;text-decoration:none;">{safe_url}</a></p>'
        )
    foot_html = f'<p style="margin:18px 0 0;padding-top:14px;border-top:1px solid rgba(148,163,184,0.18);font-size:12.5px;color:#64748b;">{html_lib.escape(foot)}</p>' if foot else ""
    return f"""<!doctype html>
<html lang="en">
<body style="margin:0;padding:24px 12px;background:#090c10;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#f0f4f8;">
  <div style="max-width:520px;margin:0 auto;background:#0f141a;border:1px solid rgba(148,163,184,0.22);border-radius:16px;padding:28px 26px;">
    <div style="font-family:ui-monospace,Menlo,monospace;font-size:12px;font-weight:700;letter-spacing:0.08em;color:#c6ff33;margin-bottom:10px;">
      ● FPV SPOT FINDER UK
    </div>
    <h1 style="margin:0 0 16px;font-size:22px;line-height:1.25;color:#f0f4f8;">{html_lib.escape(heading)}</h1>
    {paras}
    {code_html}
    {cta_html}
    {foot_html}
  </div>
</body>
</html>"""


def _send_resend(to: str, from_addr: str, subject: str, text: str, html_body: str | None) -> bool:
    key = _resend_key()
    if not key:
        return False
    payload: dict = {"from": from_addr, "to": [to], "subject": subject, "text": text}
    if html_body:
        payload["html"] = html_body
    req = urllib.request.Request(
        "https://api.resend.com/emails",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "User-Agent": "spotter-api/1.0"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            log.info("sent %r via Resend to %s (status %s)", subject, to, resp.status)
        return True
    except Exception:
        log.exception("Resend send failed for %r", subject)
        return False


def _send(msg: EmailMessage, html_body: str | None = None) -> None:
    if not _live():
        log.warning("no mail credentials: not sending %r to %s; body:\n%s", msg["Subject"], msg["To"], msg.get_content())
        sent.append(msg)
        return
    if _resend_key() and _send_resend(msg["To"], msg["From"], msg["Subject"], msg.get_content(), html_body):
        return
    if not (os.environ.get("SMTP_USER") and os.environ.get("SMTP_PASS")):
        return
    if html_body:
        msg.add_alternative(html_body, subtype="html")
    host = os.environ.get("SMTP_HOST") or "smtp.gmail.com"
    port = int(os.environ.get("SMTP_PORT", "587"))
    ctx = ssl.create_default_context()
    try:
        if port == 465:
            s = smtplib.SMTP_SSL(host, port, context=ctx, timeout=20)
        else:
            s = smtplib.SMTP(host, port, timeout=20)
            s.starttls(context=ctx)
        with s:
            s.login(os.environ["SMTP_USER"], os.environ["SMTP_PASS"])
            s.send_message(msg)
        log.info("sent %r via SMTP to %s", msg["Subject"], msg["To"])
    except Exception:
        log.exception("couldn't send %r", msg["Subject"])


def send(to: str, subject: str, text: str, html_body: str | None = None) -> None:
    """Send in background thread so response timing never leaks address existence."""
    msg = EmailMessage()
    msg["From"] = _from_addr()
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content(text)
    threading.Thread(target=_send, args=(msg, html_body), daemon=True).start()


def magic_code(to: str, code: str, token: str, existing_user: str | None = None) -> None:
    url = f"{PUBLIC_URL}/#magic={token}"
    spaced = f"{code[:3]} {code[3:]}"
    greeting = f"Hi {existing_user}," if existing_user else "Hi pilot,"
    text = f"""{greeting}

Enter this 6-digit code to sign in to FPV Spot Finder:

  {spaced}

Or click this one-tap sign-in link:
{url}

Both work once for 15 minutes. If you didn't ask for this email, ignore it.
"""
    html_body = _render_html(
        "Your FPV Spot Finder sign-in code",
        [greeting, "Enter the 6-digit code below back in the app, or tap the button for instant 1-click sign-in."],
        cta_label="Sign In Instantly →",
        cta_url=url,
        code=code,
        foot="Works once for 15 minutes. Didn't request this? You can safely ignore this email.",
    )
    send(to, f"{spaced} is your FPV Spot Finder sign-in code", text, html_body)


def verify(to: str, username: str, token: str) -> None:
    url = f"{PUBLIC_URL}/#verify={token}"
    text = f"""Hi {username},

Confirm your email to finish making your account:

{url}

The link works once, for 48 hours. If you didn't sign up, ignore this: the account won't work without it.
"""
    html_body = _render_html(
        "Confirm your email address",
        [f"Hi {username},", "Tap below to confirm your email and unlock cross-device sync, flight logs, and public reviews."],
        cta_label="Confirm Email →",
        cta_url=url,
        foot="Link works once for 48 hours. If you didn't sign up, ignore this email.",
    )
    send(to, "Confirm your FPV Spot Finder account", text, html_body)


def reset(to: str, username: str, token: str) -> None:
    url = f"{PUBLIC_URL}/#reset={token}"
    text = f"""Hi {username},

Someone (hopefully you) asked to reset your password. Pick a new one here:

{url}

The link works once, for 1 hour, and signs out every device. If it wasn't you, ignore this: nothing changes.
"""
    html_body = _render_html(
        "Reset your password",
        [f"Hi {username},", "Someone asked to reset your FPV Spot Finder password. Tap the button below to choose a new password."],
        cta_label="Reset Password →",
        cta_url=url,
        foot="Valid once for 1 hour and signs out other devices. If this wasn't you, ignore this email.",
    )
    send(to, "Reset your FPV Spot Finder password", text, html_body)


def taken(to: str, username: str) -> None:
    """Someone tried to sign up with an address that already has an account: tell its owner, not them."""
    text = f"""Hi {username},

Someone tried to make a new FPV Spot Finder account with this email, which already has yours.
If that was you, sign in instead, or use "Quick email" / "Forgot password" at {PUBLIC_URL}/. Otherwise ignore this.
"""
    html_body = _render_html(
        "Account already exists for this email",
        [f"Hi {username},", "Someone tried to register a new account using your email address, which already has an account."],
        cta_label="Sign In to FPV Spot Finder →",
        cta_url=f"{PUBLIC_URL}/",
        foot="If this wasn't you, no action is needed and your account stays unchanged.",
    )
    send(to, "Someone tried to sign up with your email", text, html_body)
