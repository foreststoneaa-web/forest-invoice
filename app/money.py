"""Decimal helpers. Amounts are stored as text in SQLite and handled as Decimal."""
from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

_CLEAN_RE = re.compile(r"[^0-9.,\-]")

ZERO_DECIMAL_CURRENCIES = {"JPY", "KRW", "VND"}


def parse_decimal(value) -> Decimal | None:
    """Parse a printed number such as '1,234.56', '$12.00', '12' or '-3.5'.

    Returns None when the value is empty or cannot be parsed. We never guess:
    an ambiguous string (e.g. '1.234,56') is returned only when it has a single
    unambiguous interpretation, otherwise None.
    """
    if value is None:
        return None
    if isinstance(value, Decimal):
        return value
    if isinstance(value, (int, float)):
        return Decimal(str(value))
    s = str(value).strip()
    if not s:
        return None
    s = _CLEAN_RE.sub("", s)
    if not s or s in {"-", ".", ","}:
        return None
    # European style "1.234,56" -> comma is decimal separator
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        # "12,50" (two digits after comma) is most likely a decimal comma; "1,250" is a thousands separator
        tail = s.split(",")[-1]
        if len(tail) == 2 and s.count(",") == 1:
            s = s.replace(",", ".")
        else:
            s = s.replace(",", "")
    try:
        return Decimal(s)
    except InvalidOperation:
        return None


def to_text(value: Decimal | None) -> str | None:
    return None if value is None else format(value, "f")


def quantize(value: Decimal, currency: str | None) -> Decimal:
    places = Decimal("1") if (currency or "").upper() in ZERO_DECIMAL_CURRENCIES else Decimal("0.01")
    return value.quantize(places, rounding=ROUND_HALF_UP)


def fmt(value, currency: str | None = None, blank: str = "") -> str:
    """Format for display: thousands separators, currency-aware decimals."""
    d = parse_decimal(value)
    if d is None:
        return blank
    d = quantize(d, currency)
    if (currency or "").upper() in ZERO_DECIMAL_CURRENCIES:
        return f"{d:,.0f}"
    return f"{d:,.2f}"


def fmt_qty(value, blank: str = "") -> str:
    d = parse_decimal(value)
    if d is None:
        return blank
    if d == d.to_integral_value():
        return f"{int(d):,}"
    return f"{d.normalize():f}"
