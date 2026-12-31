"""Email service for password reset codes, admin invites, OTPs, and notifications."""

import html
import logging
import os
import secrets
import smtplib
import socket
import threading
import time
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr, formatdate, make_msgid, parseaddr

import httpx
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger("uvicorn.error.encore.email")

BREVO_API_KEY = os.getenv("BREVO_API_KEY", "").strip()
BREVO_BASE_URL = os.getenv("BREVO_BASE_URL", "https://api.brevo.com/v3").rstrip("/")
RESEND_API_KEY = os.getenv("RESEND_API_KEY", "").strip()
RESEND_BASE_URL = os.getenv("RESEND_BASE_URL", "https://api.resend.com").rstrip("/")
RESEND_FROM = os.getenv("RESEND_FROM", "").strip()
SENDGRID_API_KEY = os.getenv("SENDGRID_API_KEY", "").strip()
SENDGRID_BASE_URL = os.getenv("SENDGRID_BASE_URL", "https://api.sendgrid.com/v3").rstrip("/")
SMTP_HOST = os.getenv("SMTP_HOST", "").strip()
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER", "").strip()
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "").replace(" ", "").strip()
EMAILS_FROM = os.getenv("EMAILS_FROM", "noreply@encore.app").strip()
EMAILS_REPLY_TO = os.getenv("EMAILS_REPLY_TO", "").strip()
EMAIL_BRAND_BASE_URL = (os.getenv("EMAIL_BRAND_BASE_URL", "").strip().rstrip("/") or "https://useencore.vercel.app")
EMAIL_DEBUG_LOG_CODES = os.getenv("EMAIL_DEBUG_LOG_CODES", "").strip().lower() in {"1", "true", "yes"}

_ERR_LOCK = threading.Lock()
_LAST_EMAIL_ERROR = ""
_LAST_EMAIL_PROVIDER = ""
_SMTP_TIMEOUT_SECONDS = 8
_BLOCKED_ERRNOS = {101, 110, 111, 113, 10060, 10061}


def _set_last_error(message: str) -> None:
    global _LAST_EMAIL_ERROR
    with _ERR_LOCK:
        _LAST_EMAIL_ERROR = (message or "").strip()


def _set_last_provider(provider: str) -> None:
    global _LAST_EMAIL_PROVIDER
    with _ERR_LOCK:
        _LAST_EMAIL_PROVIDER = (provider or "").strip()


def get_last_email_error() -> str:
    with _ERR_LOCK:
        return _LAST_EMAIL_ERROR


def get_last_email_provider() -> str:
    with _ERR_LOCK:
        return _LAST_EMAIL_PROVIDER


def _brevo_api_key() -> str:
    return (BREVO_API_KEY or os.getenv("BREVO_API_KEY", "")).strip()


def _sendgrid_api_key() -> str:
    return (SENDGRID_API_KEY or os.getenv("SENDGRID_API_KEY", "")).strip()


def _resend_api_key() -> str:
    """Use the dedicated API key, or an existing Resend SMTP credential."""
    key = (RESEND_API_KEY or os.getenv("RESEND_API_KEY", "")).strip()
    if key:
        return key
    host = (SMTP_HOST or os.getenv("SMTP_HOST", "")).strip()
    pw = (SMTP_PASSWORD or os.getenv("SMTP_PASSWORD", "")).replace(" ", "").strip()
    if host.lower() == "smtp.resend.com":
        return pw
    return ""


def _smtp_config() -> tuple[str, int, str, str, str]:
    host = (SMTP_HOST or os.getenv("SMTP_HOST", "")).strip()
    try:
        port = int(SMTP_PORT or os.getenv("SMTP_PORT", "587"))
    except ValueError:
        port = 587
    user = (SMTP_USER or os.getenv("SMTP_USER", "")).strip()
    password = (SMTP_PASSWORD or os.getenv("SMTP_PASSWORD", "")).replace(" ", "").strip()
    sender = (EMAILS_FROM or os.getenv("EMAILS_FROM", "") or user or "noreply@encore.app").strip()
    return host, port, user, password, sender


def _reply_to() -> str:
    return (EMAILS_REPLY_TO or os.getenv("EMAILS_REPLY_TO", "")).strip()


def _sender_for(provider: str) -> tuple[str, str]:
    """Return (display_name, email_address) for the given email provider."""
    _, _, user, _, default_sender = _smtp_config()
    raw = default_sender
    if provider == "resend":
        override = (RESEND_FROM or os.getenv("RESEND_FROM", "")).strip()
        if override:
            raw = override
    elif provider == "smtp" and not raw:
        raw = user
    name, addr = parseaddr(raw)
    email_addr = (addr or user or "noreply@encore.app").strip()
    display_name = (name or "Encore").strip()
    return display_name, email_addr


def _format_from_header(provider: str) -> str:
    name, addr = _sender_for(provider)
    return formataddr((name, addr))


def brevo_configured() -> bool:
    """True when Brevo HTTPS API delivery is configured."""
    _, addr = _sender_for("brevo")
    return bool(_brevo_api_key() and addr)


def sendgrid_configured() -> bool:
    """True when SendGrid HTTPS API delivery is configured."""
    _, addr = _sender_for("sendgrid")
    return bool(_sendgrid_api_key() and addr)


def resend_configured() -> bool:
    """True when Resend HTTPS API email delivery is configured."""
    _, addr = _sender_for("resend")
    return bool(_resend_api_key() and addr)


def smtp_configured() -> bool:
    """True when the backend has enough SMTP config to attempt real email delivery."""
    host, _port, user, password, _sender = _smtp_config()
    return bool(host and user and password)


def email_configured() -> bool:
    """True when any real email delivery provider is configured."""
    return brevo_configured() or resend_configured() or sendgrid_configured() or smtp_configured()


def active_email_provider() -> str:
    if brevo_configured():
        return "brevo"
    if resend_configured():
        return "resend"
    if sendgrid_configured():
        return "sendgrid"
    if smtp_configured():
        return "smtp"
    return "none"


def email_capabilities() -> dict:
    return {
        "brevo": brevo_configured(),
        "resend": resend_configured(),
        "sendgrid": sendgrid_configured(),
        "smtp": smtp_configured(),
        "configured": email_configured(),
        "activeProvider": active_email_provider(),
        "lastError": get_last_email_error(),
    }


def generate_six_digit_code() -> str:
    """Generate a cryptographically secure 6-digit verification code."""
    return f"{secrets.randbelow(900000) + 100000}"


def _build_mime_message(sender_header: str, to_email: str, subject: str, text_body: str, html_body: str) -> MIMEMultipart:
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = sender_header
    msg["To"] = to_email
    reply_to = _reply_to()
    if reply_to:
        msg["Reply-To"] = reply_to
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid()
    msg.attach(MIMEText(text_body, "plain", "utf-8"))
    msg.attach(MIMEText(html_body, "html", "utf-8"))
    return msg


def _is_unreachable_error(exc: BaseException) -> bool:
    if isinstance(exc, (TimeoutError, socket.timeout, ConnectionRefusedError)):
        return True
    err_no = getattr(exc, "errno", None)
    return err_no in _BLOCKED_ERRNOS


def _retry_after_seconds(resp: httpx.Response, default: float = 1.1) -> float:
    raw = ""
    headers = getattr(resp, "headers", None)
    if headers:
        raw = str(headers.get("retry-after") or headers.get("Retry-After") or "").strip()
    try:
        delay = float(raw) if raw else default
    except ValueError:
        delay = default
    return min(max(delay, 1.1), 3.0)


def _send_via_brevo(to_email: str, subject: str, text_body: str, html_body: str) -> tuple[bool, str]:
    api_key = _brevo_api_key()
    sender_name, sender_email = _sender_for("brevo")
    base_url = (BREVO_BASE_URL or os.getenv("BREVO_BASE_URL", "https://api.brevo.com/v3")).rstrip("/")
    payload: dict = {
        "sender": {"name": sender_name, "email": sender_email},
        "to": [{"email": to_email}],
        "subject": subject,
        "textContent": text_body,
        "htmlContent": html_body,
    }
    reply_to = _reply_to()
    if reply_to:
        payload["replyTo"] = {"email": parseaddr(reply_to)[1] or reply_to}
    last_err = ""
    for attempt in range(2):
        try:
            with httpx.Client(timeout=15) as client:
                resp = client.post(
                    f"{base_url}/smtp/email",
                    headers={
                        "api-key": api_key,
                        "Content-Type": "application/json",
                        "Accept": "application/json",
                    },
                    json=payload,
                )
            if 200 <= resp.status_code < 300:
                logger.info("Email sent to %s via Brevo (%s)", to_email, subject)
                return True, ""
            if resp.status_code == 429 and attempt == 0:
                delay = _retry_after_seconds(resp)
                logger.warning("Brevo rate limited (429) for %s; retrying in %.1fs", to_email, delay)
                time.sleep(delay)
                continue
            last_err = f"Brevo HTTP {resp.status_code}: {resp.text[:240]}"
            logger.error("Brevo email failed for %s: %s", to_email, last_err)
            return False, last_err
        except Exception as exc:
            last_err = f"Brevo {type(exc).__name__}: {exc}"
            logger.error("Brevo email failed for %s: %s", to_email, last_err)
            return False, last_err
    return False, last_err or "Brevo email delivery failed."


def _send_via_resend(to_email: str, subject: str, text_body: str, html_body: str) -> tuple[bool, str]:
    api_key = _resend_api_key()
    sender_header = _format_from_header("resend")
    base_url = (RESEND_BASE_URL or os.getenv("RESEND_BASE_URL", "https://api.resend.com")).rstrip("/")
    payload: dict = {
        "from": sender_header,
        "to": [to_email],
        "subject": subject,
        "text": text_body,
        "html": html_body,
    }
    reply_to = _reply_to()
    if reply_to:
        payload["reply_to"] = reply_to
    last_err = ""
    for attempt in range(2):
        try:
            with httpx.Client(timeout=15) as client:
                resp = client.post(
                    f"{base_url}/emails",
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Content-Type": "application/json",
                    },
                    json=payload,
                )
            if 200 <= resp.status_code < 300:
                logger.info("Email sent to %s via Resend (%s)", to_email, subject)
                return True, ""
            if resp.status_code == 429 and attempt == 0:
                delay = _retry_after_seconds(resp)
                logger.warning("Resend rate limited (429) for %s; retrying in %.1fs", to_email, delay)
                time.sleep(delay)
                continue
            body_text = (resp.text or "")[:240]
            body_lower = body_text.lower()
            if resp.status_code == 403 and any(
                marker in body_lower for marker in ("testing emails", "verify a domain", "not verified")
            ):
                last_err = (
                    "Resend is in testing mode and can only email your own Resend account address. "
                    "Verify a domain in Resend (and set RESEND_FROM), or set BREVO_API_KEY on Render "
                    "so all users receive emails."
                )
            else:
                last_err = f"Resend HTTP {resp.status_code}: {body_text}"
            logger.error("Resend email failed for %s: %s", to_email, last_err)
            return False, last_err
        except Exception as exc:
            last_err = f"Resend {type(exc).__name__}: {exc}"
            logger.error("Resend email failed for %s: %s", to_email, last_err)
            return False, last_err
    return False, last_err or "Resend email delivery failed."


def _send_via_sendgrid(to_email: str, subject: str, text_body: str, html_body: str) -> tuple[bool, str]:
    api_key = _sendgrid_api_key()
    sender_name, sender_email = _sender_for("sendgrid")
    base_url = (SENDGRID_BASE_URL or os.getenv("SENDGRID_BASE_URL", "https://api.sendgrid.com/v3")).rstrip("/")
    payload: dict = {
        "personalizations": [{"to": [{"email": to_email}]}],
        "from": {"email": sender_email, "name": sender_name},
        "subject": subject,
        "content": [
            {"type": "text/plain", "value": text_body},
            {"type": "text/html", "value": html_body},
        ],
    }
    reply_to = _reply_to()
    if reply_to:
        payload["reply_to"] = {"email": parseaddr(reply_to)[1] or reply_to}
    last_err = ""
    for attempt in range(2):
        try:
            with httpx.Client(timeout=15) as client:
                resp = client.post(
                    f"{base_url}/mail/send",
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Content-Type": "application/json",
                    },
                    json=payload,
                )
            if 200 <= resp.status_code < 300:
                logger.info("Email sent to %s via SendGrid (%s)", to_email, subject)
                return True, ""
            if resp.status_code == 429 and attempt == 0:
                delay = _retry_after_seconds(resp)
                logger.warning("SendGrid rate limited (429) for %s; retrying in %.1fs", to_email, delay)
                time.sleep(delay)
                continue
            last_err = f"SendGrid HTTP {resp.status_code}: {resp.text[:240]}"
            logger.error("SendGrid email failed for %s: %s", to_email, last_err)
            return False, last_err
        except Exception as exc:
            last_err = f"SendGrid {type(exc).__name__}: {exc}"
            logger.error("SendGrid email failed for %s: %s", to_email, last_err)
            return False, last_err
    return False, last_err or "SendGrid email delivery failed."


def _send_via_smtp(to_email: str, subject: str, text_body: str, html_body: str) -> tuple[bool, str]:
    host, port, user, password, sender = _smtp_config()
    if not (host and user and password):
        return False, "SMTP is not configured."
    sender_header = _format_from_header("smtp")
    msg = _build_mime_message(sender_header, to_email, subject, text_body, html_body)
    envelope_from = parseaddr(sender)[1] or user
    last_err = ""
    unreachable = False

    # Try configured port (STARTTLS on 587 or SSL on 465) with a fast timeout so blocked ports fail quickly.
    for attempt in range(2):
        try:
            if port == 465:
                with smtplib.SMTP_SSL(host, port, timeout=_SMTP_TIMEOUT_SECONDS) as server:
                    server.ehlo()
                    server.login(user, password)
                    server.sendmail(envelope_from, [to_email], msg.as_string())
            else:
                with smtplib.SMTP(host, port, timeout=_SMTP_TIMEOUT_SECONDS) as server:
                    server.ehlo()
                    server.starttls()
                    server.ehlo()
                    server.login(user, password)
                    server.sendmail(envelope_from, [to_email], msg.as_string())
            logger.info("Email sent to %s via SMTP %s:%s (%s)", to_email, host, port, subject)
            return True, ""
        except smtplib.SMTPAuthenticationError as exc:
            last_err = f"SMTP authentication failed ({exc.smtp_code}). Check your app password."
            logger.error("SMTP auth failed for %s: %s", to_email, last_err)
            return False, last_err
        except (OSError, smtplib.SMTPException) as exc:
            last_err = f"{type(exc).__name__}: {exc}"
            logger.warning("SMTP attempt %s failed for %s on %s:%s: %s", attempt + 1, to_email, host, port, last_err)
            if _is_unreachable_error(exc):
                unreachable = True
                break
            if attempt == 0:
                time.sleep(0.5)

    # Automatic fallback from 587 STARTTLS to 465 SSL if the host supports it (e.g. Gmail).
    if port == 587:
        try:
            with smtplib.SMTP_SSL(host, 465, timeout=_SMTP_TIMEOUT_SECONDS) as server:
                server.ehlo()
                server.login(user, password)
                server.sendmail(envelope_from, [to_email], msg.as_string())
            logger.info("Email sent to %s via SMTP SSL fallback %s:465 (%s)", to_email, host, subject)
            return True, ""
        except (OSError, smtplib.SMTPException) as exc:
            last_err = f"{type(exc).__name__}: {exc}"
            if _is_unreachable_error(exc):
                unreachable = True
            logger.error("SMTP SSL fallback failed for %s on %s:465: %s", to_email, host, last_err)

    if unreachable:
        hint = (
            "Outbound SMTP (ports 587/465) appears blocked or unreachable on this host. "
            "Configure an HTTPS email API key (BREVO_API_KEY, RESEND_API_KEY, or SENDGRID_API_KEY) "
            "for production delivery."
        )
        last_err = f"{last_err} {hint}".strip()

    return False, last_err or "SMTP delivery failed."


def _send_email(to_email: str, subject: str, text_body: str, html_body: str) -> bool:
    """Shared email transport (Brevo -> Resend -> SendGrid -> SMTP -> debug log)."""
    _set_last_error("")
    _set_last_provider("")
    errors: list[str] = []

    providers = [
        ("brevo", brevo_configured, _send_via_brevo),
        ("resend", resend_configured, _send_via_resend),
        ("sendgrid", sendgrid_configured, _send_via_sendgrid),
        ("smtp", smtp_configured, _send_via_smtp),
    ]
    for name, is_ready, sender_fn in providers:
        if not is_ready():
            continue
        ok, err = sender_fn(to_email, subject, text_body, html_body)
        if ok:
            _set_last_provider(name)
            return True
        if err:
            errors.append(err)

    if EMAIL_DEBUG_LOG_CODES:
        _set_last_provider("debug_log")
        print(f"\n[ENCORE EMAIL DISPATCH] To: {to_email} | {subject}\n{text_body}\n", flush=True)
        return True

    _set_last_error(" | ".join(errors) or "No email provider configured.")
    logger.warning("Email not sent to %s: %s", to_email, get_last_email_error())
    return False


def _brand_base_url() -> str:
    configured = (EMAIL_BRAND_BASE_URL or os.getenv("EMAIL_BRAND_BASE_URL", "")).strip().rstrip("/")
    return configured or "https://useencore.vercel.app"


def _safe_https_url(url: str | None) -> str | None:
    if not url:
        return None
    cleaned = str(url).strip()
    if cleaned.lower().startswith("https://"):
        return cleaned
    return None


def _lookup_recipient_profile(
    to_email: str,
    name: str | None = None,
    picture: str | None = None,
) -> tuple[str | None, str | None]:
    resolved_name = name.strip() if isinstance(name, str) and name.strip() else None
    resolved_picture = picture.strip() if isinstance(picture, str) and picture.strip() else None
    if resolved_name is not None and resolved_picture is not None:
        return resolved_name, resolved_picture
    normalized = (to_email or "").strip().lower()
    if not normalized:
        return resolved_name, resolved_picture
    try:
        from ..db import SessionLocal
        from ..models.user import User

        with SessionLocal() as db:
            row = db.query(User).filter(User.email == normalized).first()
            if row:
                if resolved_name is None and row.name:
                    resolved_name = row.name.strip() or None
                if resolved_picture is None and row.picture:
                    resolved_picture = row.picture.strip() or None
    except Exception:
        pass
    return resolved_name, resolved_picture


def _render_avatar_html(
    to_email: str,
    name: str | None,
    picture: str | None,
) -> str:
    local_part = (to_email or "").split("@", 1)[0].strip() or "Creator"
    display_name = (name or "").strip() or local_part
    if len(display_name) > 24:
        display_name = display_name[:22].rstrip() + "..."
    safe_name = html.escape(display_name, quote=True)
    initial = html.escape((display_name[0] if display_name else "E").upper(), quote=True)
    safe_pic = _safe_https_url(picture)

    if safe_pic:
        esc_pic = html.escape(safe_pic, quote=True)
        avatar_cell = (
            f'<img src="{esc_pic}" alt="{safe_name}" width="32" height="32" '
            'style="display:block;width:32px;height:32px;border-radius:999px;'
            'object-fit:cover;border:1px solid #2e2e34;background:#16161a;" />'
        )
    else:
        avatar_cell = (
            '<div style="width:32px;height:32px;border-radius:999px;'
            'background:#16161a;border:1px solid #2e2e34;color:#ffffff;'
            'font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;'
            'font-size:13px;font-weight:600;line-height:30px;text-align:center;">'
            f"{initial}</div>"
        )

    return (
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="right">'
        "<tr>"
        f'<td style="padding-right:8px;vertical-align:middle;font-size:12px;color:#a1a1aa;white-space:nowrap;">{safe_name}</td>'
        f'<td style="vertical-align:middle;">{avatar_cell}</td>'
        "</tr>"
        "</table>"
    )


def _render_otp_block(code: str, expires_label: str) -> str:
    safe_code = html.escape(str(code), quote=True)
    safe_exp = html.escape(expires_label, quote=True)
    return (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;">'
        "<tr>"
        '<td align="center" style="background:#050507;border:1px solid #27272a;border-radius:12px;padding:18px 16px;">'
        f'<div style="font-family:\'Geist Mono\',SFMono-Regular,Consolas,\'Liberation Mono\',Menlo,monospace;'
        'font-size:34px;font-weight:700;letter-spacing:8px;color:#ffffff;line-height:1.15;padding-left:8px;">'
        f"{safe_code}</div>"
        f'<div style="margin-top:8px;font-size:12px;color:#71717a;">{safe_exp}</div>'
        "</td>"
        "</tr>"
        "</table>"
    )


def _render_cta_button(label: str, href: str) -> str:
    safe_label = html.escape(label, quote=True)
    safe_href = html.escape(href, quote=True)
    return (
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 18px;">'
        "<tr>"
        '<td align="center" style="border-radius:10px;background:#ffffff;">'
        f'<a href="{safe_href}" style="display:inline-block;padding:12px 24px;'
        'font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;'
        'font-size:14px;font-weight:600;color:#000000;text-decoration:none;border-radius:10px;">'
        f"{safe_label}</a>"
        "</td>"
        "</tr>"
        "</table>"
    )


def _render_email_shell(
    *,
    to_email: str,
    category: str,
    title: str,
    intro: str,
    body_html: str,
    footer_note: str,
    recipient_name: str | None = None,
    recipient_picture: str | None = None,
    badge_text: str | None = None,
    badge_color: str = "#d4d4d8",
) -> str:
    brand_url = _brand_base_url()
    esc_brand = html.escape(brand_url, quote=True)
    logo_url = f"{esc_brand}/brand/email-logo-dark.png"
    icon_url = f"{esc_brand}/brand/icon-192.png"

    resolved_name, resolved_picture = _lookup_recipient_profile(
        to_email, name=recipient_name, picture=recipient_picture
    )
    avatar_html = _render_avatar_html(to_email, resolved_name, resolved_picture)

    pill_text = html.escape(badge_text or category, quote=True)
    safe_title = html.escape(title, quote=True)
    safe_intro = html.escape(intro, quote=True)
    safe_footer = html.escape(footer_note, quote=True)
    safe_color = html.escape(badge_color, quote=True)

    return f"""<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <meta name="supported-color-schemes" content="dark" />
    <title>{safe_title}</title>
  </head>
  <body style="margin:0;padding:0;background:#000000;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#000000;width:100%;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:540px;width:100%;background:#0a0a0c;border:1px solid #222226;border-radius:20px;overflow:hidden;">
            <tr>
              <td style="padding:20px 26px;border-bottom:1px solid #1c1c20;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td align="left" style="vertical-align:middle;">
                      <a href="{esc_brand}" style="text-decoration:none;display:inline-block;">
                        <img src="{logo_url}" alt="Encore" width="136" height="35" style="display:block;border:0;outline:none;height:35px;width:136px;" />
                      </a>
                    </td>
                    <td align="right" style="vertical-align:middle;">
                      {avatar_html}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:28px 26px 26px;">
                <span style="display:inline-block;padding:4px 10px;border-radius:999px;background:#141418;border:1px solid #27272a;color:{safe_color};font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;">
                  {pill_text}
                </span>
                <h1 style="margin:14px 0 10px;font-size:22px;font-weight:600;letter-spacing:-0.025em;line-height:1.25;color:#ffffff;">
                  {safe_title}
                </h1>
                <p style="margin:0;font-size:14px;line-height:1.6;color:#a1a1aa;">
                  {safe_intro}
                </p>
                {body_html}
              </td>
            </tr>
            <tr>
              <td style="padding:18px 26px;border-top:1px solid #1c1c20;background:#070709;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="vertical-align:middle;width:28px;">
                      <img src="{icon_url}" alt="Encore" width="20" height="20" style="display:block;width:20px;height:20px;border-radius:5px;border:0;" />
                    </td>
                    <td style="vertical-align:middle;font-size:12px;color:#71717a;line-height:1.45;">
                      {safe_footer}
                    </td>
                  </tr>
                  <tr>
                    <td colspan="2" style="padding-top:10px;font-size:11px;color:#52525b;">
                      <a href="{esc_brand}" style="color:#a1a1aa;text-decoration:none;">Encore</a>
                      &nbsp;&middot;&nbsp;
                      <a href="{esc_brand}/privacy" style="color:#a1a1aa;text-decoration:none;">Privacy Policy</a>
                      &nbsp;&middot;&nbsp;
                      <a href="{esc_brand}/terms" style="color:#a1a1aa;text-decoration:none;">Terms of Service</a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>"""


def send_test_email(
    to_email: str,
    *,
    recipient_name: str | None = None,
    recipient_picture: str | None = None,
) -> bool:
    """Send a diagnostic test email from the Admin Console."""
    subject = "Encore production email test"
    text_body = (
        "Hello,\n\n"
        "This is a test email from your Encore Admin Console. "
        "Email delivery is working properly.\n\n"
        "The Encore Team"
    )
    body_html = (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;">'
        '<tr><td style="background:#050507;border:1px solid #27272a;border-radius:12px;padding:14px 16px;font-size:13px;color:#d4d4d8;line-height:1.5;">'
        "Status: <strong style=\"color:#22c55e;\">Connected</strong> &nbsp;&middot;&nbsp; Provider ready for transactional delivery."
        "</td></tr></table>"
    )
    html_body = _render_email_shell(
        to_email=to_email,
        category="Diagnostics",
        title="Encore email delivery works",
        intro="This diagnostic message confirms your active email provider can deliver branded emails reliably.",
        body_html=body_html,
        footer_note="Sent from the Encore Admin Console.",
        recipient_name=recipient_name,
        recipient_picture=recipient_picture,
        badge_color="#22c55e",
    )
    return _send_email(to_email, subject, text_body, html_body)


def send_password_reset_email(
    to_email: str,
    code: str,
    *,
    recipient_name: str | None = None,
    recipient_picture: str | None = None,
) -> bool:
    """Send the 6-digit password reset verification code to the user's email address."""
    subject = f"{code} is your Encore password reset code"
    text_body = (
        f"Hello,\n\n"
        f"You requested to reset your Encore account password.\n\n"
        f"Your 6-digit verification code is: {code}\n\n"
        f"This code will expire in 15 minutes. If you did not request this, please ignore this email.\n\n"
        f"The Encore Team"
    )
    body_html = _render_otp_block(code, "Expires in 15 minutes")
    html_body = _render_email_shell(
        to_email=to_email,
        category="Security",
        title="Reset your password",
        intro="Use the 6-digit verification code below to reset your Encore password.",
        body_html=body_html,
        footer_note="If you did not request a password reset, you can safely ignore this email.",
        recipient_name=recipient_name,
        recipient_picture=recipient_picture,
    )
    return _send_email(to_email, subject, text_body, html_body)


def send_performance_review_email(
    *,
    to_email: str,
    title: str,
    post_url: str | None,
    views: int,
    likes: int,
    comments: int,
    median: int,
    verdict: str,
    window_hours: int = 24,
    reasons: list[str] | None = None,
    suggestions: list[str] | None = None,
    recipient_name: str | None = None,
    recipient_picture: str | None = None,
) -> bool:
    """Send the post-upload performance review email after the user's chosen window."""
    verdict_norm = verdict.lower()
    badge_color = {"hit": "#22c55e", "mid": "#f59e0b", "flop": "#ef4444"}.get(
        verdict_norm, "#a1a1aa"
    )
    verdict_label = {"hit": "Hit", "mid": "Mid", "flop": "Flop"}.get(
        verdict_norm, verdict_norm.title()
    )

    if verdict_norm == "hit":
        subject = f"Congrats! Your Short hit {views:,} views after {window_hours}h"
        headline = "Congrats: your Short landed as a Hit!"
        intro = (
            f"After {window_hours} hours live on YouTube, \"{title}\" outperformed your "
            f"channel median ({median:,} views). Keep leaning into this style and energy."
        )
    elif verdict_norm == "mid":
        subject = f"{window_hours}h Review: \"{title}\" landed Mid ({views:,} views)"
        headline = f"Your {window_hours}-hour review is ready: Mid"
        intro = (
            f"After {window_hours} hours live, \"{title}\" performed right around your "
            f"middle range. Here is what went wrong and possible solutions to push the next one into a hit."
        )
    else:
        subject = f"{window_hours}h Review: \"{title}\" flopped ({views:,} views)"
        headline = f"Your {window_hours}-hour review is ready: Flop"
        intro = (
            f"After {window_hours} hours live, \"{title}\" didn't reach the audience it deserved. "
            "Encore reviewed the video and YouTube stats. Here is what went wrong and possible solutions."
        )

    reasons_list = [r.strip() for r in (reasons or []) if r.strip()]
    suggestions_list = [s.strip() for s in (suggestions or []) if s.strip()]

    text_parts = [
        headline,
        "",
        intro,
        "",
        f"Verdict: {verdict_label}",
        f"Views: {views:,} (Median: {median:,})",
        f"Likes: {likes:,} | Comments: {comments:,}",
    ]
    if post_url:
        text_parts.append(f"Watch on YouTube: {post_url}")

    if verdict_norm in {"flop", "mid"} and reasons_list:
        text_parts.append("\nWhat went wrong:")
        text_parts.extend(f"- {r}" for r in reasons_list)
    if verdict_norm in {"flop", "mid"} and suggestions_list:
        text_parts.append("\nPossible solutions:")
        text_parts.extend(f"- {s}" for s in suggestions_list)
    text_parts.append("\nEncore")
    text_body = "\n".join(text_parts)

    def _html_list(section_title: str, items: list[str]) -> str:
        if not items:
            return ""
        safe_title = html.escape(section_title, quote=True)
        lis = "".join(
            f'<li style="margin-bottom:7px;color:#d4d4d8;">{html.escape(item, quote=True)}</li>'
            for item in items
        )
        return (
            '<div style="margin-top:20px;padding:15px 16px;background:#050507;border:1px solid #222226;border-radius:12px;">'
            f'<div style="margin-bottom:9px;font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#a1a1aa;">{safe_title}</div>'
            f'<ul style="margin:0;padding-left:18px;font-size:13.5px;line-height:1.55;">{lis}</ul>'
            "</div>"
        )

    metrics_html = (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;">'
        "<tr>"
        '<td width="33%" style="padding-right:6px;">'
        '<div style="background:#050507;border:1px solid #27272a;border-radius:12px;padding:13px 12px;">'
        '<div style="font-size:10px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#71717a;">Views</div>'
        f'<div style="margin-top:4px;font-size:19px;font-weight:700;color:#ffffff;">{views:,}</div>'
        f'<div style="margin-top:2px;font-size:11px;color:#71717a;">median {median:,}</div>'
        "</div></td>"
        '<td width="33%" style="padding:0 3px;">'
        '<div style="background:#050507;border:1px solid #27272a;border-radius:12px;padding:13px 12px;">'
        '<div style="font-size:10px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#71717a;">Likes</div>'
        f'<div style="margin-top:4px;font-size:19px;font-weight:700;color:#ffffff;">{likes:,}</div>'
        '<div style="margin-top:2px;font-size:11px;color:#71717a;">on YouTube</div>'
        "</div></td>"
        '<td width="33%" style="padding-left:6px;">'
        '<div style="background:#050507;border:1px solid #27272a;border-radius:12px;padding:13px 12px;">'
        '<div style="font-size:10px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#71717a;">Comments</div>'
        f'<div style="margin-top:4px;font-size:19px;font-weight:700;color:#ffffff;">{comments:,}</div>'
        f'<div style="margin-top:2px;font-size:11px;color:#71717a;">{window_hours}h window</div>'
        "</div></td>"
        "</tr></table>"
    )

    extra_html = ""
    if verdict_norm in {"flop", "mid"}:
        extra_html += _html_list("What went wrong", reasons_list)
        extra_html += _html_list("Possible solutions", suggestions_list)

    cta_html = _render_cta_button("Watch on YouTube", post_url) if post_url else ""

    html_body = _render_email_shell(
        to_email=to_email,
        category="Performance Review",
        badge_text=f"{verdict_label} · {window_hours}h review",
        badge_color=badge_color,
        title=headline,
        intro=intro,
        body_html=metrics_html + extra_html + cta_html,
        footer_note=f"Sent automatically by Encore after your {window_hours}-hour review window.",
        recipient_name=recipient_name,
        recipient_picture=recipient_picture,
    )
    return _send_email(to_email, subject, text_body, html_body)


def send_new_device_login_email(
    *,
    to_email: str,
    device: str,
    ip: str,
    when_label: str,
    settings_url: str,
    recipient_name: str | None = None,
    recipient_picture: str | None = None,
) -> bool:
    """Alert the user when their account is signed in from a new/unrecognized device."""
    subject = f"New sign-in to your Encore account ({device})"
    text_body = (
        f"Hello,\n\n"
        f"We noticed a sign-in to your Encore account from an unrecognized device or browser:\n\n"
        f"Device: {device}\n"
        f"IP address: {ip}\n"
        f"Time: {when_label}\n\n"
        f"If this was you, no action is needed.\n"
        f"If you don't recognize this sign-in, open Security settings to sign out of all devices immediately:\n"
        f"{settings_url}\n\n"
        f"Encore"
    )
    safe_device = html.escape(device, quote=True)
    safe_ip = html.escape(ip, quote=True)
    safe_when = html.escape(when_label, quote=True)
    detail_html = (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;background:#050507;border:1px solid #27272a;border-radius:12px;">'
        f'<tr><td style="padding:11px 16px;border-bottom:1px solid #18181b;font-size:13px;color:#71717a;">Device</td><td align="right" style="padding:11px 16px;border-bottom:1px solid #18181b;font-size:13px;color:#ffffff;font-weight:500;">{safe_device}</td></tr>'
        f'<tr><td style="padding:11px 16px;border-bottom:1px solid #18181b;font-size:13px;color:#71717a;">IP address</td><td align="right" style="padding:11px 16px;border-bottom:1px solid #18181b;font-size:13px;color:#ffffff;font-weight:500;">{safe_ip}</td></tr>'
        f'<tr><td style="padding:11px 16px;font-size:13px;color:#71717a;">Time</td><td align="right" style="padding:11px 16px;font-size:13px;color:#ffffff;font-weight:500;">{safe_when}</td></tr>'
        "</table>"
        + _render_cta_button("Review active devices", settings_url)
    )
    html_body = _render_email_shell(
        to_email=to_email,
        category="Security Alert",
        badge_color="#f59e0b",
        title="New sign-in detected",
        intro="Your Encore account was just signed in from a new or unrecognized device or browser.",
        body_html=detail_html,
        footer_note="If this was you, no action is needed. Otherwise, sign out of all devices immediately.",
        recipient_name=recipient_name,
        recipient_picture=recipient_picture,
    )
    return _send_email(to_email, subject, text_body, html_body)


def send_email_login_code(
    to_email: str,
    code: str,
    *,
    recipient_name: str | None = None,
    recipient_picture: str | None = None,
) -> bool:
    """Send a 6-digit passwordless sign-in verification code via email."""
    subject = f"{code} is your Encore sign-in code"
    text_body = (
        f"Hello,\n\n"
        f"Use the 6-digit verification code below to sign in to Encore:\n\n"
        f"{code}\n\n"
        f"This code will expire in 15 minutes. If you didn't request this, you can safely ignore this email.\n\n"
        f"The Encore Team"
    )
    html_body = _render_email_shell(
        to_email=to_email,
        category="Sign In",
        title="Your sign-in code",
        intro="Enter this 6-digit verification code to continue to Encore.",
        body_html=_render_otp_block(code, "Expires in 15 minutes"),
        footer_note="If you did not request this code, you can safely ignore this email.",
        recipient_name=recipient_name,
        recipient_picture=recipient_picture,
    )
    return _send_email(to_email, subject, text_body, html_body)


def send_magic_login_link_email(
    to_email: str,
    login_url: str,
    *,
    recipient_name: str | None = None,
    recipient_picture: str | None = None,
) -> bool:
    """Send a secure, single-use magic sign-in link via email."""
    subject = "Your secure sign-in link for Encore"
    text_body = (
        f"Hello,\n\n"
        f"Click the secure link below to sign in to Encore:\n\n"
        f"{login_url}\n\n"
        f"This single-use link expires in 15 minutes. If you didn't request it, you can safely ignore this email.\n\n"
        f"The Encore Team"
    )
    safe_url = html.escape(login_url, quote=True)
    body_html = (
        _render_cta_button("Sign in to Encore", login_url)
        + '<p style="margin:0;font-size:12px;line-height:1.5;color:#71717a;word-break:break-all;">'
        f'Or paste this link into your browser:<br /><a href="{safe_url}" style="color:#d4d4d8;text-decoration:underline;">{safe_url}</a>'
        "</p>"
    )
    html_body = _render_email_shell(
        to_email=to_email,
        category="Sign In",
        title="Sign in to Encore",
        intro="Click the button below to securely sign in. This link works once and expires in 15 minutes.",
        body_html=body_html,
        footer_note="If you did not request this sign-in link, you can safely ignore this email.",
        recipient_name=recipient_name,
        recipient_picture=recipient_picture,
    )
    return _send_email(to_email, subject, text_body, html_body)


def send_account_deactivation_code(
    to_email: str,
    code: str,
    *,
    recipient_name: str | None = None,
    recipient_picture: str | None = None,
) -> bool:
    """Send a 6-digit verification code to confirm account deactivation."""
    subject = f"{code} is your Encore deactivation code"
    text_body = (
        f"Hello,\n\n"
        f"We received a request to deactivate your Encore account.\n\n"
        f"Your 6-digit verification code is: {code}\n\n"
        f"This code expires in 15 minutes. After deactivation, your account will be "
        f"scheduled for permanent deletion in 7 days. Sign back in anytime before day 7 "
        f"to reactivate your account.\n\n"
        f"If you did not request this, you can safely ignore this email.\n\n"
        f"The Encore Team"
    )
    body_html = (
        _render_otp_block(code, "Expires in 15 minutes")
        + '<p style="margin:0;font-size:13px;line-height:1.55;color:#a1a1aa;">'
        "After deactivation, your account is scheduled for permanent deletion in 7 days. "
        "Sign back in before day 7 to reactivate it."
        "</p>"
    )
    html_body = _render_email_shell(
        to_email=to_email,
        category="Account",
        badge_color="#ef4444",
        title="Confirm account deactivation",
        intro="Enter the 6-digit verification code below to deactivate your Encore account.",
        body_html=body_html,
        footer_note="If you did not request account deactivation, you can safely ignore this email.",
        recipient_name=recipient_name,
        recipient_picture=recipient_picture,
    )
    return _send_email(to_email, subject, text_body, html_body)


def send_admin_stepup_code(
    to_email: str,
    code: str,
    *,
    recipient_name: str | None = None,
    recipient_picture: str | None = None,
) -> bool:
    """Send a 6-digit verification code for entering the Encore Admin Console."""
    subject = f"{code} is your Encore admin verification code"
    text_body = (
        f"Hello,\n\n"
        f"Use the 6-digit code below to verify your Encore Admin session:\n\n"
        f"{code}\n\n"
        f"This code expires in 10 minutes. Once verified, your admin session remains unlocked for 30 minutes.\n\n"
        f"If you did not request admin access, sign out of your sessions and change your password right away.\n\n"
        f"The Encore Team"
    )
    html_body = _render_email_shell(
        to_email=to_email,
        category="Admin Security",
        title="Verify admin session",
        intro="Enter the 6-digit code below to unlock the Encore Admin Console for 30 minutes.",
        body_html=_render_otp_block(code, "Expires in 10 minutes"),
        footer_note="If you did not request admin access, sign out of all sessions and update your password immediately.",
        recipient_name=recipient_name,
        recipient_picture=recipient_picture,
    )
    return _send_email(to_email, subject, text_body, html_body)


def send_admin_invite_email(
    to_email: str,
    inviter_email: str,
    invite_url: str,
    role_label: str = "Editor",
    expires_hours: int = 48,
    *,
    recipient_name: str | None = None,
    recipient_picture: str | None = None,
) -> bool:
    """Send an admin invitation email directing the recipient to a secure link to accept or reject."""
    subject = f"Encore Admin invitation ({role_label})"
    text_body = (
        f"Hello,\n\n"
        f"{inviter_email} has invited you to join Encore Admin as: {role_label}.\n\n"
        f"Click the link below to accept or reject admin access:\n\n"
        f"{invite_url}\n\n"
        f"You will review this invitation on a secure Encore page before any access is granted. "
        f"This link expires in {expires_hours} hours.\n\n"
        f"If you were not expecting this invitation, open the link to reject it or ignore this email.\n\n"
        f"The Encore Team"
    )
    safe_url = html.escape(invite_url, quote=True)
    body_html = (
        _render_cta_button("Review invitation", invite_url)
        + '<p style="margin:0;font-size:12px;line-height:1.5;color:#71717a;word-break:break-all;">'
        f'Or paste this link into your browser:<br /><a href="{safe_url}" style="color:#d4d4d8;text-decoration:underline;">{safe_url}</a>'
        "</p>"
    )
    html_body = _render_email_shell(
        to_email=to_email,
        category="Admin Invite",
        badge_text=f"Admin Invite · {role_label}",
        title="Encore Admin invitation",
        intro=f"{inviter_email} invited you to join Encore Admin as {role_label}. Review the invitation below before any access is granted.",
        body_html=body_html,
        footer_note=f"This secure link expires in {expires_hours} hours.",
        recipient_name=recipient_name,
        recipient_picture=recipient_picture,
    )
    return _send_email(to_email, subject, text_body, html_body)
