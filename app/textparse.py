"""Turn receipt text (copied with iPhone Live Text / any OCR) into an ExtractedReceipt.

This is the no-cost path: no API call. It only splits what is in the text into
lines, amounts and totals. Nothing is inferred: a line without a readable amount
stays amount-less, a quantity appears only when the text shows one, and the
currency is set only when the text states it unambiguously.
"""
from __future__ import annotations

import re
import unicodedata

from .models import ExtractedItem, ExtractedReceipt

TOTAL_WORDS = {
    "subtotal": ("subtotal", "sub total", "sub-total", "merchandise", "小計", "小计", "รวมย่อย"),
    "total": ("total", "amount due", "balance due", "合計", "総計", "お買上", "รวม", "ยอดรวม", "应付", "實付", "实付", "合计", "总计"),
    "tax": ("tax", "vat", "gst", "hst", "消費税", "税", "ภาษี", "增值税"),
}
# lines that are not goods but matter for reconciliation: kept, flagged is_product=False
NON_PRODUCT_LINE_WORDS = (
    "fee", "deposit", "tip", "gratuity", "discount", "coupon", "savings", "you saved", "promo", "rounding", "service charge",
    "袋", "手数料", "値引", "割引", "ส่วนลด", "ค่าถุง", "折扣", "优惠",
)
# payment / footer lines that carry no purchase information: dropped
SKIP_WORDS = (
    "cash", "change", "visa", "mastercard", "master card", "amex", "credit", "debit", "card", "tender", "paid", "payment",
    "approval", "auth", "balance", "points", "member", "お釣り", "釣銭", "現金", "クレジット", "เงินสด", "เงินทอน", "บัตร",
    "现金", "找零", "支付", "微信", "支付宝", "thank", "ありがとう", "ขอบคุณ", "tel", "phone", "fax", "www.", "http",
)
CURRENCY_HINTS = [
    (re.compile(r"\bUSD\b|US\$", re.I), "USD"), (re.compile(r"\bTHB\b|฿|บาท"), "THB"),
    (re.compile(r"\bCNY\b|\bRMB\b|人民币|元(?!気)"), "CNY"), (re.compile(r"\bHKD\b|HK\$"), "HKD"),
    (re.compile(r"\bJPY\b|円"), "JPY"), (re.compile(r"\bKRW\b|원"), "KRW"), (re.compile(r"\bTWD\b|NT\$"), "TWD"),
    (re.compile(r"\bVND\b|₫"), "VND"), (re.compile(r"\bEUR\b|€"), "EUR"), (re.compile(r"\bGBP\b|£"), "GBP"),
]
MONEY_RE = re.compile(r"(?<![\d.])-?(?:[$€£¥฿]\s?)?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?(?:\s?[-])?(?=\s|$|[A-Za-z]{1,3}$)")
MONEY_DEC_RE = re.compile(r"-?\d{1,3}(?:,\d{3})*\.\d{2}\b|-?\d+\.\d{2}\b")
QTY_AT_RE = re.compile(r"(?P<qty>\d+(?:\.\d+)?)\s*(?:x|×|@|\*)\s*(?P<unit>\d[\d,]*(?:\.\d{1,2})?)", re.I)
QTY_TRAIL_RE = re.compile(r"(?:^|\s)[x×]\s?(?P<qty>\d+)(?=\s|$)", re.I)
QTY_LEAD_RE = re.compile(r"^(?P<qty>\d{1,3})\s+(?=[^\d])")
QTY_UNIT_RE = re.compile(r"(?:^|\s)(?P<qty>\d+(?:\.\d+)?)(?:\s*(?P<unit>pcs?|pieces?|lbs?|pounds?|kgs?|bags?|box(?:es)?|flats?|sets?|pairs?|lots?)|\s+(?P<unit2>g|oz))\b\.?", re.I)
QTY_WORD_RE = re.compile(r"(?:qty|quantity|数量|จำนวน)\s*[:：]?\s*(?P<qty>\d+)", re.I)
DATE_ISO_RE = re.compile(r"\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b")
DATE_ANY_RE = re.compile(r"\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{4}[/.-]\d{1,2}[/.-]\d{1,2}\b|\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{2,4}\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b|\d{4}年\d{1,2}月\d{1,2}日", re.I)
RECEIPT_NO_RE = re.compile(r"(?:\b(?:receipt|invoice|order|trans(?:action)?|ticket|ref|rec|no)\b|#|伝票|レシート|注文|单号|票号|เลขที่)\.?\s*(?:no\.?|number|#|№)?\s*[:：#]?\s*([A-Z0-9][A-Z0-9\-/]{3,})", re.I)


TEXT_RE = re.compile(r"[A-Za-z\u0E00-\u0E7F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]")


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKC", s).replace("　", " ")
    return re.sub(r"[ \t]+", " ", s).strip()


def _clean_amount(tok: str) -> str:
    tok = tok.strip()
    neg = tok.endswith("-") or tok.startswith("-")
    tok = re.sub(r"[^\d.,]", "", tok)
    return ("-" if neg else "") + tok


def _trailing_amount(line: str, allow_integers: bool) -> tuple[str | None, str]:
    """Return (amount, remaining text) using the last money-like token of the line.

    Integer amounts (no decimals) are accepted only when the whole text has no
    decimal amounts at all (THB/JPY/CNY style receipts); otherwise a bare integer
    is more likely a zip code, product code or quantity."""
    m = None
    for m in MONEY_DEC_RE.finditer(line):
        pass
    if m is None:
        if not allow_integers:
            return None, line
        # integer amounts (THB, JPY, CNY receipts): last integer token at end of line, preceded by text
        mi = re.search(r"(?:^|\s)[$฿¥€£]?\s?(-?\d{1,3}(?:,\d{3})+|-?\d+)\s*(?:บาท|円|元|[A-Z]{3})?\s*$", line)
        if mi and re.search(r"[^\d\s.,$฿¥€£-]", line[: mi.start()]):
            return _clean_amount(mi.group(1)), line[: mi.start()].strip()
        return None, line
    return _clean_amount(m.group(0)), (line[: m.start()] + line[m.end():]).strip(" -:")


def _matches(words: tuple[str, ...], text: str) -> bool:
    low = text.lower()
    return any(w in low for w in words)


def parse_receipt_text(text: str) -> ExtractedReceipt:
    raw_lines = [_norm(l) for l in text.splitlines()]
    lines = [l for l in raw_lines if l]
    items: list[ExtractedItem] = []
    unclear = []
    store = date_iso = date_raw = currency = receipt_no = subtotal = tax = total = None

    full = "\n".join(lines)
    for rx, code in CURRENCY_HINTS:
        if rx.search(full):
            currency = code if currency in (None, code) else currency
            if currency != code:
                unclear.append("Several currency hints found; currency left blank.")
                currency = None
                break
    if "$" in full and currency is None:
        unclear.append("'$' found but no country/currency code: currency left blank (could be USD, HKD, TWD ...).")

    # store name: first line with letters that is not a date/number line
    for l in lines[:6]:
        if TEXT_RE.search(l) and not DATE_ANY_RE.search(l) and len(re.sub(r"\D", "", l)) < len(l) / 2:
            store = l
            break

    for l in lines:
        if date_raw is None:
            m = DATE_ANY_RE.search(l)
            if m:
                date_raw = m.group(0)
                mi = DATE_ISO_RE.search(l)
                if mi:
                    date_iso = f"{mi.group(1)}-{int(mi.group(2)):02d}-{int(mi.group(3)):02d}"
                else:
                    unclear.append(f"Date '{date_raw}' is ambiguous (day/month order or Buddhist year); enter it manually.")
        if receipt_no is None:
            m = RECEIPT_NO_RE.search(l)
            if m and not DATE_ANY_RE.fullmatch(m.group(1)):
                receipt_no = m.group(1)

    allow_integers = MONEY_DEC_RE.search(full) is None
    pending_desc: str | None = None
    for l in lines:
        amount, rest = _trailing_amount(l, allow_integers)
        low = l.lower()
        kind = None
        for k in ("subtotal", "total", "tax"):  # subtotal first so "sub total" is not taken as total
            if _matches(TOTAL_WORDS[k], low):
                kind = k
                break
        if kind and amount is not None:
            if kind == "total":
                total = amount  # last total line wins (grand total is usually printed last)
            elif kind == "subtotal" and subtotal is None:
                subtotal = amount
            elif kind == "tax":
                tax = amount
            items.append(ExtractedItem(description=l, description_en=None, quantity=None, unit=None, unit_price=None,
                                       amount=amount, is_product=False, notes=None))
            continue
        if _matches(SKIP_WORDS, low):
            pending_desc = None
            continue
        has_text = bool(TEXT_RE.search(rest))
        if amount is None:
            # a product name printed on its own line; the price usually follows on the next line
            if has_text and not DATE_ANY_RE.search(l) and l != store:
                pending_desc = l
            continue
        if not has_text:
            if pending_desc is None:
                continue  # a bare number line
            rest = pending_desc + " " + rest
        pending_desc = None
        qty = unit_price = None
        unit_txt = None
        mq = QTY_AT_RE.search(rest) or QTY_WORD_RE.search(rest)
        mu = None if mq else QTY_UNIT_RE.search(rest)
        if mq:
            qty = mq.group("qty")
            unit_price = _clean_amount(mq.group("unit")) if "unit" in mq.groupdict() and mq.group("unit") else None
            rest = (rest[: mq.start()] + rest[mq.end():]).strip()
        elif mu:
            qty = mu.group("qty"); unit_txt = (mu.group("unit") or mu.group("unit2")).lower()
            rest = (rest[: mu.start()] + rest[mu.end():]).strip()
        else:
            mt = QTY_TRAIL_RE.search(rest)
            ml = QTY_LEAD_RE.match(rest)
            if mt:
                qty = mt.group("qty")
                rest = (rest[: mt.start()] + rest[mt.end():]).strip()
            elif ml:
                qty = ml.group("qty")
                rest = rest[ml.end():].strip()
        desc = rest.strip(" -:*") or l
        desc_en = desc if re.fullmatch(r"[\x20-\x7E]+", desc) else None
        is_product = not _matches(NON_PRODUCT_LINE_WORDS, low)
        items.append(ExtractedItem(description=desc, description_en=desc_en, quantity=qty, unit=unit_txt, unit_price=unit_price,
                                   amount=amount, is_product=is_product, notes=None))

    if not items:
        unclear.append("No lines with amounts were found in the pasted text.")
    return ExtractedReceipt(
        is_receipt=bool(items), language=None, store_name=store, store_address=None, country=None,
        purchase_date=date_iso, purchase_date_raw=date_raw, currency=currency, receipt_number=receipt_no,
        subtotal=subtotal, tax=tax, total=total, payment_method=None, items=items, unclear_points=unclear,
    )
