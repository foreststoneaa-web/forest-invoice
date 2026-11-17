"""Application settings.

Everything that differs between machines lives in environment variables (see
.env.example). Company-level master data (importer name, contact person,
default trade terms, country/currency table) lives in config/company.json so it
can be edited without touching code.
"""
from __future__ import annotations

import hashlib
import json
import os
from functools import lru_cache
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

DATA_DIR = Path(os.environ.get("FOREST_DATA_DIR", BASE_DIR / "data")).resolve()
UPLOAD_DIR = DATA_DIR / "uploads"
DOC_DIR = DATA_DIR / "documents"
DB_PATH = DATA_DIR / "forest_invoice.db"

COMPANY_FILE = Path(os.environ.get("FOREST_COMPANY_FILE", BASE_DIR / "config" / "company.json"))

APP_PASSWORD = os.environ.get("APP_PASSWORD", "").strip() or None
# When no secret is configured derive one from the machine so cookies survive restarts.
SECRET_KEY = os.environ.get("APP_SECRET_KEY") or hashlib.sha256(
    f"forest-invoice:{DATA_DIR}".encode()
).hexdigest()

CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "claude-opus-5-5")
# "claude" (default) calls the Claude API. "mock" loads tests/fixtures JSON and is used by tests.
EXTRACTOR = os.environ.get("FOREST_EXTRACTOR", "claude")

def extraction_available() -> bool:
    """True when receipt images can be read automatically (Claude API key set, or mock in tests)."""
    if EXTRACTOR == "mock":
        return True
    return bool(os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"))


MAX_UPLOAD_BYTES = 25 * 1024 * 1024
ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif"}


def ensure_dirs() -> None:
    for d in (DATA_DIR, UPLOAD_DIR, DOC_DIR):
        d.mkdir(parents=True, exist_ok=True)


@lru_cache(maxsize=1)
def company() -> dict:
    """config/company.json merged with config/company.local.json (gitignored: address, phone, email)."""
    with open(COMPANY_FILE, encoding="utf-8") as f:
        data = json.load(f)
    local = COMPANY_FILE.with_name("company.local.json")
    if local.exists():
        with open(local, encoding="utf-8") as f:
            extra = json.load(f)
        for section, values in extra.items():
            if isinstance(values, dict) and isinstance(data.get(section), dict):
                data[section].update(values)
            else:
                data[section] = values
    return data


def country_name(code: str | None) -> str:
    if not code:
        return ""
    return company().get("countries", {}).get(code, {}).get("name", code)


def default_currency(code: str | None) -> str | None:
    if not code:
        return None
    return company().get("countries", {}).get(code, {}).get("currency")
