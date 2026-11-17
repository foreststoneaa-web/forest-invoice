from decimal import Decimal

from app.money import fmt, parse_decimal


def test_parse_variants():
    assert parse_decimal("1,234.56") == Decimal("1234.56")
    assert parse_decimal("$12.00") == Decimal("12.00")
    assert parse_decimal("฿2,400") == Decimal("2400")
    assert parse_decimal("1.234,56") == Decimal("1234.56")
    assert parse_decimal("12,50") == Decimal("12.50")
    assert parse_decimal("-3.5") == Decimal("-3.5")
    assert parse_decimal("") is None
    assert parse_decimal(None) is None
    assert parse_decimal("n/a") is None


def test_fmt_zero_decimal_currency():
    assert fmt("1234", "JPY") == "1,234"
    assert fmt("1234.5", "USD") == "1,234.50"
    assert fmt(None, "USD") == ""
