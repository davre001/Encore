"""Email service for password reset codes, admin invites, OTPs, and notifications."""

import logging
import os
import secrets
import smtplib
import threading
import time
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formatdate, make_msgid, parseaddr

import httpx
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger("uvicorn.error.encore.email")

RESEND_API_KEY = os.getenv("RESEND_API_KEY", "").strip()
RESEND_BASE_URL = os.getenv("RESEND_BASE_URL", "https://api.resend.com").rstrip("/")
SMTP_HOST = os.getenv("SMTP_HOST", "").strip()
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER", "").strip()
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "").replace(" ", "").strip()
EMAILS_FROM = os.getenv("EMAILS_FROM", "noreply@encore.app").strip()
EMAIL_DEBUG_LOG_CODES = os.getenv("EMAIL_DEBUG_LOG_CODES", "").strip().lower() in {"1", "true", "yes"}

_ERR_LOCK = threading.Lock()
_LAST_EMAIL_ERROR = ""


def _set_last_error(message: str) -> None:
    global _LAST_EMAIL_ERROR
    with _ERR_LOCK:
        _LAST_EMAIL_ERROR = (message or "").strip()


def get_last_email_error() -> str:
    with _ERR_LOCK:
        return _LAST_EMAIL_ERROR


def _resend_api_key() -> str:
    """Use the dedicated API key, or an existing Resend SMTP credential."""
    key = RESEND_API_KEY or os.getenv("RESEND_API_KEY", "").strip()
    if key:
        return key
    host = SMTP_HOST or os.getenv("SMTP_HOST", "").strip()
    pw = SMTP_PASSWORD or os.getenv("SMTP_PASSWORD", "").replace(" ", "").strip()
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


def resend_configured() -> bool:
    """True when Resend API email delivery is configured."""
    _, _, _, _, sender = _smtp_config()
    return bool(_resend_api_key() and sender)


def smtp_configured() -> bool:
    """True when the backend has enough SMTP config to attempt real email delivery."""
    host, _port, user, password, _sender = _smtp_config()
    return bool(host and user and password)


def generate_six_digit_code() -> str:
    """Generate a cryptographically secure 6-digit verification code."""
    return f"{secrets.randbelow(900000) + 100000}"


def _build_mime_message(sender: str, to_email: str, subject: str, text_body: str, html_body: str) -> MIMEMultipart:
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = sender
    msg["To"] = to_email
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid()
    msg.attach(MIMEText(text_body, "plain", "utf-8"))
    msg.attach(MIMEText(html_body, "html", "utf-8"))
    return msg


def _send_via_smtp(to_email: str, subject: str, text_body: str, html_body: str) -> tuple[bool, str]:
    host, port, user, password, sender = _smtp_config()
    if not (host and user and password):
        return False, "SMTP is not configured."
    msg = _build_mime_message(sender, to_email, subject, text_body, html_body)
    envelope_from = parseaddr(sender)[1] or user
    last_err = ""

    # Try configured port (STARTTLS on 587 or SSL on 465), retrying once on transient error.
    for attempt in range(2):
        try:
            if port == 465:
                with smtplib.SMTP_SSL(host, port, timeout=20) as server:
                    server.ehlo()
                    server.login(user, password)
                    server.sendmail(envelope_from, [to_email], msg.as_string())
            else:
                with smtplib.SMTP(host, port, timeout=20) as server:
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
            if attempt == 0:
                time.sleep(0.8)

    # Automatic fallback from 587 STARTTLS to 465 SSL if the host supports it (e.g. Gmail).
    if port == 587:
        try:
            with smtplib.SMTP_SSL(host, 465, timeout=20) as server:
                server.ehlo()
                server.login(user, password)
                server.sendmail(envelope_from, [to_email], msg.as_string())
            logger.info("Email sent to %s via SMTP SSL fallback %s:465 (%s)", to_email, host, subject)
            return True, ""
        except (OSError, smtplib.SMTPException) as exc:
            last_err = f"{type(exc).__name__}: {exc}"
            logger.error("SMTP SSL fallback failed for %s on %s:465: %s", to_email, host, last_err)

    return False, last_err or "SMTP delivery failed."


def _send_email(to_email: str, subject: str, text_body: str, html_body: str) -> bool:
    """Shared email transport (Resend -> SMTP with retry/SSL fallback -> debug log)."""
    _set_last_error("")
    last_err = ""
    _, _, _, _, sender = _smtp_config()

    if resend_configured():
        resend_api_key = _resend_api_key()
        try:
            with httpx.Client(timeout=20) as client:
                resp = client.post(
                    f"{RESEND_BASE_URL}/emails",
                    headers={
                        "Authorization": f"Bearer {resend_api_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "from": sender,
                        "to": [to_email],
                        "subject": subject,
                        "text": text_body,
                        "html": html_body,
                    },
                )
            if 200 <= resp.status_code < 300:
                logger.info("Email sent to %s via Resend (%s)", to_email, subject)
                return True
            last_err = f"Resend HTTP {resp.status_code}: {resp.text[:240]}"
            logger.error("Resend email failed for %s: %s", to_email, last_err)
        except Exception as exc:
            last_err = f"Resend {type(exc).__name__}: {exc}"
            logger.error("Resend email failed for %s: %s", to_email, last_err)

    if smtp_configured():
        ok, smtp_err = _send_via_smtp(to_email, subject, text_body, html_body)
        if ok:
            return True
        last_err = smtp_err or last_err

    if EMAIL_DEBUG_LOG_CODES:
        print(f"\n[ENCORE EMAIL DISPATCH] To: {to_email} | {subject}\n{text_body}\n", flush=True)
        return True

    _set_last_error(last_err or "No email provider configured.")
    logger.warning("Email not sent to %s: %s", to_email, get_last_email_error())
    return False


def send_password_reset_email(to_email: str, code: str) -> bool:
    """Send the 6-digit password reset verification code to the user's email address."""
    subject = f"{code} is your Encore password reset code"
    text_body = (
        f"Hello,\n\n"
        f"You requested to reset your Encore account password.\n\n"
        f"Your 6-digit verification code is: {code}\n\n"
        f"This code will expire in 15 minutes. If you did not request this, please ignore this email.\n\n"
        f"The Encore Team"
    )
    html_body = f"""
    <!DOCTYPE html>
    <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0c0d0e; color: #f4f4f5; padding: 24px;">
        <div style="max-width: 480px; margin: 0 auto; background: #18191b; border: 1px solid #27272a; border-radius: 16px; padding: 32px;">
          <h2 style="margin-top: 0; color: #ffffff;">Reset your password</h2>
          <p style="color: #a1a1aa; font-size: 14px;">You requested a password reset for your Encore account. Use the verification code below:</p>
          <div style="background: #27272a; border-radius: 12px; padding: 16px; text-align: center; margin: 24px 0;">
            <span style="font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #f97316;">{code}</span>
          </div>
          <p style="color: #71717a; font-size: 13px;">This code will expire in 15 minutes. If you didn't request a password reset, you can safely ignore this email.</p>
        </div>
      </body>
    </html>
    """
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
) -> bool:
    """Send the post-upload performance review email after the user's chosen window."""
    verdict_norm = verdict.lower()
    badge_color = {"hit": "#22c55e", "mid": "#f59e0b", "flop": "#ef4444"}.get(
        verdict_norm, "#94a3b8"
    )
    verdict_label = {"hit": "Hit", "mid": "Mid", "flop": "Flop"}.get(
        verdict_norm, verdict_norm.title()
    )

    if verdict_norm == "hit":
        subject = f"Congrats! Your Short hit {views:,} views after {window_hours}h"
        headline = "Congrats: your Short landed as a Hit!"
        intro = (
            f"After {window_hours} hours live on YouTube, \"{title}\" outperformed your "
            f"channel median ({median:,} views). Keep leaning into this style and energy!"
        )
    elif verdict_norm == "mid":
        subject = f"{window_hours}h Review: \"{title}\" landed Mid ({views:,} views)"
        headline = f"Your {window_hours}-hour review is ready: Mid"
        intro = (
            f"After {window_hours} hours live, \"{title}\" performed right around your "
            f"middle range. Here are a few things you can improve to push the next one into a hit."
        )
    else:
        subject = f"{window_hours}h Review: \"{title}\" flopped ({views:,} views)"
        headline = f"Your {window_hours}-hour review is ready: Flop"
        intro = (
            f"After {window_hours} hours live, \"{title}\" didn't reach the audience it deserved. "
            "Encore watched the video and checked its YouTube stats. Here is what went wrong and what to try instead."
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

    if verdict_norm == "flop" and reasons_list:
        text_parts.append("\nWhat went wrong:")
        text_parts.extend(f"- {r}" for r in reasons_list)
    if verdict_norm in {"flop", "mid"} and suggestions_list:
        heading = "What to try instead:" if verdict_norm == "flop" else "Things you can improve:"
        text_parts.append(f"\n{heading}")
        text_parts.extend(f"- {s}" for s in suggestions_list)
    text_parts.append("\nEncore")
    text_body = "\n".join(text_parts)

    def _html_list(section_title: str, items: list[str]) -> str:
        if not items:
            return ""
        lis = "".join(f"<li style='margin-bottom:6px;color:#e4e4e7;'>{item}</li>" for item in items)
        return (
            f"<h3 style='margin:20px 0 8px;color:#ffffff;font-size:15px;'>{section_title}</h3>"
            f"<ul style='margin:0;padding-left:18px;font-size:14px;line-height:1.5;'>{lis}</ul>"
        )

    extra_html = ""
    if verdict_norm == "flop":
        extra_html += _html_list("What went wrong", reasons_list)
        extra_html += _html_list("What to try instead", suggestions_list)
    elif verdict_norm == "mid":
        extra_html += _html_list("Things you can improve", suggestions_list)

    link_html = (
        f"<p style='margin-top:20px;'><a href='{post_url}' style='color:#f97316;text-decoration:underline;'>Watch on YouTube</a></p>"
        if post_url
        else ""
    )

    html_body = f"""
    <!DOCTYPE html>
    <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0c0d0e; color: #f4f4f5; padding: 24px;">
        <div style="max-width: 540px; margin: 0 auto; background: #18191b; border: 1px solid #27272a; border-radius: 16px; padding: 28px;">
          <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:rgba(255,255,255,0.08);color:{badge_color};text-transform:uppercase;">
            {verdict_label} · {window_hours}h review
          </span>
          <h2 style="margin:12px 0 8px;color:#ffffff;">{headline}</h2>
          <p style="color:#a1a1aa;font-size:14px;line-height:1.5;">{intro}</p>
          <div style="background:#27272a;border-radius:12px;padding:14px 16px;margin:18px 0;font-size:14px;">
            <div><strong>Views:</strong> {views:,} <span style="color:#a1a1aa;">(median {median:,})</span></div>
            <div style="margin-top:4px;"><strong>Likes:</strong> {likes:,} &nbsp;·&nbsp; <strong>Comments:</strong> {comments:,}</div>
          </div>
          {extra_html}
          {link_html}
          <p style="color:#71717a;font-size:12px;margin-top:24px;">Sent automatically by Encore after your {window_hours}-hour review window.</p>
        </div>
      </body>
    </html>
    """
    return _send_email(to_email, subject, text_body, html_body)


def send_new_device_login_email(
    *,
    to_email: str,
    device: str,
    ip: str,
    when_label: str,
    settings_url: str,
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
    html_body = f"""
    <!DOCTYPE html>
    <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0c0d0e; color: #f4f4f5; padding: 24px;">
        <div style="max-width: 520px; margin: 0 auto; background: #18191b; border: 1px solid #27272a; border-radius: 16px; padding: 28px;">
          <h2 style="margin-top: 0; color: #ffffff;">New sign-in detected</h2>
          <p style="color: #a1a1aa; font-size: 14px; line-height: 1.5;">
            Your Encore account was just signed in from a new or unrecognized device or browser.
          </p>
          <div style="background: #27272a; border-radius: 12px; padding: 14px 16px; margin: 18px 0; font-size: 14px; line-height: 1.6;">
            <div><strong>Device:</strong> {device}</div>
            <div><strong>IP address:</strong> {ip}</div>
            <div><strong>Time:</strong> {when_label}</div>
          </div>
          <p style="color: #a1a1aa; font-size: 14px; line-height: 1.5;">
            If this was you, you can safely ignore this email. If you don't recognize this activity,
            sign out of all devices right away in your Security settings:
          </p>
          <p style="margin-top: 18px;">
            <a href="{settings_url}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:#f97316;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;">
              Review active devices
            </a>
          </p>
        </div>
      </body>
    </html>
    """
    return _send_email(to_email, subject, text_body, html_body)


def send_email_login_code(to_email: str, code: str) -> bool:
    """Send a 6-digit passwordless sign-in verification code via email."""
    subject = f"{code} is your Encore sign-in code"
    text_body = (
        f"Hello,\n\n"
        f"Use the 6-digit verification code below to sign in to Encore:\n\n"
        f"{code}\n\n"
        f"This code will expire in 15 minutes. If you didn't request this, you can safely ignore this email.\n\n"
        f"The Encore Team"
    )
    html_body = f"""
    <!DOCTYPE html>
    <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0c0d0e; color: #f4f4f5; padding: 24px;">
        <div style="max-width: 480px; margin: 0 auto; background: #18191b; border: 1px solid #27272a; border-radius: 16px; padding: 32px;">
          <h2 style="margin-top: 0; color: #ffffff;">Your sign-in code</h2>
          <p style="color: #a1a1aa; font-size: 14px;">Enter this 6-digit verification code to continue to Encore:</p>
          <div style="background: #27272a; border-radius: 12px; padding: 16px; text-align: center; margin: 24px 0;">
            <span style="font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #f97316;">{code}</span>
          </div>
          <p style="color: #71717a; font-size: 13px;">This code will expire in 15 minutes. If you didn't request it, you can safely ignore this email.</p>
        </div>
      </body>
    </html>
    """
    return _send_email(to_email, subject, text_body, html_body)


def send_magic_login_link_email(to_email: str, login_url: str) -> bool:
    """Send a secure, single-use magic sign-in link via email."""
    subject = "Your secure sign-in link for Encore"
    text_body = (
        f"Hello,\n\n"
        f"Click the secure link below to sign in to Encore:\n\n"
        f"{login_url}\n\n"
        f"This single-use link expires in 15 minutes. If you didn't request it, you can safely ignore this email.\n\n"
        f"The Encore Team"
    )
    html_body = f"""
    <!DOCTYPE html>
    <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0c0d0e; color: #f4f4f5; padding: 24px;">
        <div style="max-width: 480px; margin: 0 auto; background: #18191b; border: 1px solid #27272a; border-radius: 16px; padding: 32px;">
          <h2 style="margin-top: 0; color: #ffffff;">Sign in to Encore</h2>
          <p style="color: #a1a1aa; font-size: 14px; line-height: 1.5;">
            Click the button below to securely sign in to your Encore account.
          </p>
          <p style="margin: 26px 0; text-align: center;">
            <a href="{login_url}" style="display:inline-block;padding:12px 24px;border-radius:10px;background:#f97316;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;">
              Sign in to Encore
            </a>
          </p>
          <p style="color: #a1a1aa; font-size: 12px; word-break: break-all;">
            Or copy and paste this link into your browser:<br />
            <a href="{login_url}" style="color: #fb923c;">{login_url}</a>
          </p>
          <p style="color: #71717a; font-size: 13px; margin-top: 20px;">
            This single-use link expires in 15 minutes. If you didn't request it, you can safely ignore this email.
          </p>
        </div>
      </body>
    </html>
    """
    return _send_email(to_email, subject, text_body, html_body)


def send_account_deactivation_code(to_email: str, code: str) -> bool:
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
    html_body = f"""
    <!DOCTYPE html>
    <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0c0d0e; color: #f4f4f5; padding: 24px;">
        <div style="max-width: 480px; margin: 0 auto; background: #18191b; border: 1px solid #27272a; border-radius: 16px; padding: 32px;">
          <h2 style="margin-top: 0; color: #ffffff;">Confirm account deactivation</h2>
          <p style="color: #a1a1aa; font-size: 14px; line-height: 1.5;">
            Enter the 6-digit verification code below to deactivate your Encore account:
          </p>
          <div style="background: #27272a; border-radius: 12px; padding: 16px; text-align: center; margin: 24px 0;">
            <span style="font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #ffffff;">{code}</span>
          </div>
          <p style="color: #a1a1aa; font-size: 13px; line-height: 1.5;">
            After deactivation, your account is scheduled for permanent deletion in 7 days.
            If you change your mind, simply sign back in before the 7th day to reactivate it.
          </p>
          <p style="color: #71717a; font-size: 12px; margin-top: 16px;">
            This code expires in 15 minutes. If you didn't request this, you can safely ignore this email.
          </p>
        </div>
      </body>
    </html>
    """
    return _send_email(to_email, subject, text_body, html_body)


def send_admin_stepup_code(to_email: str, code: str) -> bool:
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
    html_body = f"""
    <!DOCTYPE html>
    <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #000000; color: #f4f4f5; padding: 24px;">
        <div style="max-width: 480px; margin: 0 auto; background: #0d0d0f; border: 1px solid #27272a; border-radius: 16px; padding: 32px;">
          <h2 style="margin-top: 0; color: #ffffff;">Verify admin session</h2>
          <p style="color: #a1a1aa; font-size: 14px; line-height: 1.5;">
            Enter the 6-digit verification code below to unlock the Encore Admin Console:
          </p>
          <div style="background: #18181b; border: 1px solid #27272a; border-radius: 12px; padding: 16px; text-align: center; margin: 24px 0;">
            <span style="font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #ffffff;">{code}</span>
          </div>
          <p style="color: #71717a; font-size: 12px; margin-top: 16px;">
            This code expires in 10 minutes. If you did not request this, sign out of your active sessions and update your password immediately.
          </p>
        </div>
      </body>
    </html>
    """
    return _send_email(to_email, subject, text_body, html_body)


def send_admin_invite_email(
    to_email: str,
    inviter_email: str,
    invite_url: str,
    role_label: str = "Editor",
    expires_hours: int = 48,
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
    html_body = f"""
    <!DOCTYPE html>
    <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #000000; color: #f4f4f5; padding: 24px;">
        <div style="max-width: 500px; margin: 0 auto; background: #0d0d0f; border: 1px solid #27272a; border-radius: 16px; padding: 32px;">
          <h2 style="margin-top: 0; color: #ffffff;">Encore Admin invitation</h2>
          <p style="color: #a1a1aa; font-size: 14px; line-height: 1.6;">
            <strong style="color: #ffffff;">{inviter_email}</strong> has invited you to join Encore as <strong style="color: #ffffff;">{role_label}</strong>.
          </p>
          <p style="color: #a1a1aa; font-size: 14px; line-height: 1.6;">
            Click the link below to accept or reject admin access:
          </p>
          <p style="margin: 26px 0; text-align: center;">
            <a href="{invite_url}" style="display:inline-block;padding:12px 24px;border-radius:10px;background:#ffffff;color:#000000;text-decoration:none;font-weight:600;font-size:15px;">
              Review invitation
            </a>
          </p>
          <p style="color: #a1a1aa; font-size: 12px; word-break: break-all;">
            Or copy and paste this link into your browser:<br />
            <a href="{invite_url}" style="color: #e4e4e7;">{invite_url}</a>
          </p>
          <p style="color: #71717a; font-size: 12px; margin-top: 20px;">
            This secure link expires in {expires_hours} hours. No admin access is granted unless you explicitly accept on Encore.
          </p>
        </div>
      </body>
    </html>
    """
    return _send_email(to_email, subject, text_body, html_body)
