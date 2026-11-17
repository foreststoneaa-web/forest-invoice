"""Minimal password login with a signed cookie.

If APP_PASSWORD is not set the app runs without login (for a trusted LAN only);
the UI shows a banner in that case.
"""
from __future__ import annotations

from itsdangerous import BadSignature, URLSafeTimedSerializer

from . import config

COOKIE = "forest_session"
MAX_AGE = 60 * 60 * 24 * 30  # 30 days: convenient for a home-screen app on iPhone


def _serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(config.SECRET_KEY, salt="forest-invoice-login")


def auth_enabled() -> bool:
    return config.APP_PASSWORD is not None


def make_token() -> str:
    return _serializer().dumps({"ok": True})


def check_token(token: str | None) -> bool:
    if not token:
        return False
    try:
        data = _serializer().loads(token, max_age=MAX_AGE)
    except BadSignature:
        return False
    return bool(data.get("ok"))


def check_password(password: str) -> bool:
    import hmac

    return config.APP_PASSWORD is not None and hmac.compare_digest(password, config.APP_PASSWORD)
