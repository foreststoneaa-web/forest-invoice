"""Business logic: shipments, stores, receipts, line items, issues, packages.

All functions take an open sqlite3 connection. Money values are text in the
database and Decimal in Python (see money.py).
"""
from __future__ import annotations

import hashlib
import re
import sqlite3
import unicodedata
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Iterable, Sequence

from . import config
from .db import transaction
from .models import ExtractedReceipt
from .money import parse_decimal, to_text


class DuplicateImageError(Exception):
    def __init__(self, receipt_id: int, filename: str | None):
        self.receipt_id = receipt_id
        self.filename = filename
        super().__init__(f"image already registered on receipt #{receipt_id}")


class NotFound(Exception):
    pass


# --------------------------------------------------------------------------- helpers

def now_sql() -> str:
    return "datetime('now')"


def normalize_name(name: str | None) -> str:
    if not name:
        return ""
    s = unicodedata.normalize("NFKC", name).casefold()
    s = re.sub(r"[^0-9a-z฀-๿一-鿿぀-ヿ]+", " ", s)
    return " ".join(s.split())


def _row(conn: sqlite3.Connection, sql: str, params: Sequence = ()) -> sqlite3.Row:
    row = conn.execute(sql, params).fetchone()
    if row is None:
        raise NotFound(sql)
    return row


# --------------------------------------------------------------------------- shipments

def create_shipment(conn, *, code: str, origin_country: str, title: str | None = None,
                    destination_country: str | None = None, notes: str | None = None) -> int:
    code = code.strip()
    if not code:
        raise ValueError("code is required")
    defaults = config.company().get("defaults", {})
    with transaction(conn):
        cur = conn.execute(
            """INSERT INTO shipments (code, title, origin_country, destination_country, shipping_method, notes)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (code, title or None, origin_country, destination_country or defaults.get("destination_country", "JP"),
             defaults.get("shipping_method", "Door-to-Door"), notes or None),
        )
        return int(cur.lastrowid)


def suggest_shipment_code(conn, origin_country: str) -> str:
    today = date.today()
    prefix = f"{origin_country}-{today:%Y%m}-"
    rows = conn.execute("SELECT code FROM shipments WHERE code LIKE ?", (prefix + "%",)).fetchall()
    n = 1
    for r in rows:
        m = re.search(r"-(\d+)$", r["code"])
        if m:
            n = max(n, int(m.group(1)) + 1)
    return f"{prefix}{n:02d}"


def get_shipment(conn, shipment_id: int) -> sqlite3.Row:
    return _row(conn, "SELECT * FROM shipments WHERE id = ?", (shipment_id,))


def list_shipments(conn) -> list[dict]:
    rows = conn.execute(
        """SELECT s.*,
                  (SELECT COUNT(*) FROM receipts r WHERE r.shipment_id = s.id) AS receipt_count,
                  (SELECT COUNT(*) FROM issues i WHERE i.shipment_id = s.id AND i.resolved = 0) AS open_issues,
                  (SELECT COUNT(*) FROM line_items li JOIN receipts r ON r.id = li.receipt_id
                    WHERE r.shipment_id = s.id AND li.include_in_invoice = 1 AND li.confirmed = 0) AS unconfirmed_items
           FROM shipments s
           ORDER BY CASE s.status WHEN 'open' THEN 0 WHEN 'shipped' THEN 1 ELSE 2 END, s.created_at DESC"""
    ).fetchall()
    return [dict(r) for r in rows]


SHIPMENT_FIELDS = (
    "title", "origin_country", "destination_country", "status", "shipping_method", "incoterm",
    "carrier", "tracking_no", "ship_date", "invoice_no", "invoice_date",
    "exporter_name", "exporter_address", "exporter_contact", "notes",
)


def update_shipment(conn, shipment_id: int, data: dict) -> None:
    sets, params = [], []
    for f in SHIPMENT_FIELDS:
        if f in data:
            v = data[f]
            v = v.strip() if isinstance(v, str) else v
            sets.append(f"{f} = ?")
            params.append(v or None)
    if "incoterm_confirmed" in data:
        sets.append("incoterm_confirmed = ?")
        params.append(1 if data["incoterm_confirmed"] else 0)
    if not sets:
        return
    sets.append("updated_at = datetime('now')")
    params.append(shipment_id)
    with transaction(conn):
        conn.execute(f"UPDATE shipments SET {', '.join(sets)} WHERE id = ?", params)


def delete_shipment(conn, shipment_id: int) -> None:
    with transaction(conn):
        conn.execute("DELETE FROM shipments WHERE id = ?", (shipment_id,))


# --------------------------------------------------------------------------- stores

def get_or_create_store(conn, name: str, country: str | None, address: str | None = None) -> int | None:
    norm = normalize_name(name)
    if not norm:
        return None
    row = conn.execute(
        "SELECT id FROM stores WHERE normalized_name = ? AND (country = ? OR (country IS NULL AND ? IS NULL))",
        (norm, country, country),
    ).fetchone()
    if row:
        if address:
            conn.execute("UPDATE stores SET address = COALESCE(address, ?) WHERE id = ?", (address, row["id"]))
        return int(row["id"])
    # same name in another country? keep separate store (different legal entity) but reuse nothing
    cur = conn.execute(
        "INSERT INTO stores (name, normalized_name, country, address) VALUES (?, ?, ?, ?)",
        (name.strip(), norm, country, address),
    )
    return int(cur.lastrowid)


def list_stores(conn) -> list[dict]:
    rows = conn.execute(
        """SELECT st.*, COUNT(r.id) AS receipt_count
           FROM stores st LEFT JOIN receipts r ON r.store_id = st.id
           GROUP BY st.id ORDER BY st.country, st.name"""
    ).fetchall()
    return [dict(r) for r in rows]


def update_store(conn, store_id: int, *, name: str, country: str | None, address: str | None, notes: str | None) -> None:
    with transaction(conn):
        conn.execute(
            "UPDATE stores SET name = ?, normalized_name = ?, country = ?, address = ?, notes = ? WHERE id = ?",
            (name.strip(), normalize_name(name), country or None, address or None, notes or None, store_id),
        )


# --------------------------------------------------------------------------- receipts

@dataclass
class UploadedImage:
    data: bytes
    mime: str
    filename: str | None = None


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def find_image_by_hash(conn, digest: str) -> sqlite3.Row | None:
    return conn.execute(
        "SELECT ri.*, r.shipment_id FROM receipt_images ri JOIN receipts r ON r.id = ri.receipt_id WHERE ri.sha256 = ?",
        (digest,),
    ).fetchone()


def _ext_for(mime: str, filename: str | None) -> str:
    table = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif",
             "image/heic": ".heic", "image/heif": ".heif"}
    if mime in table:
        return table[mime]
    if filename and "." in filename:
        return "." + filename.rsplit(".", 1)[1].lower()[:5]
    return ".bin"


def create_receipt(conn, shipment_id: int, images: Iterable[UploadedImage]) -> int:
    """Store the images and create a receipt in state 'uploaded'.

    Raises DuplicateImageError before writing anything if any image was
    registered before (same bytes => same receipt photo)."""
    images = list(images)
    if not images:
        raise ValueError("at least one image is required")
    get_shipment(conn, shipment_id)
    digests = []
    for img in images:
        d = sha256_hex(img.data)
        existing = find_image_by_hash(conn, d)
        if existing:
            raise DuplicateImageError(int(existing["receipt_id"]), existing["original_filename"])
        if d in digests:
            raise DuplicateImageError(-1, img.filename)
        digests.append(d)

    config.ensure_dirs()
    folder = config.UPLOAD_DIR / f"shipment_{shipment_id}"
    folder.mkdir(parents=True, exist_ok=True)
    with transaction(conn):
        cur = conn.execute("INSERT INTO receipts (shipment_id, status) VALUES (?, 'uploaded')", (shipment_id,))
        receipt_id = int(cur.lastrowid)
        for pos, (img, d) in enumerate(zip(images, digests)):
            path = folder / f"receipt_{receipt_id}_{pos}{_ext_for(img.mime, img.filename)}"
            path.write_bytes(img.data)
            conn.execute(
                "INSERT INTO receipt_images (receipt_id, position, path, sha256, mime, original_filename) VALUES (?, ?, ?, ?, ?, ?)",
                (receipt_id, pos, str(path.relative_to(config.DATA_DIR)), d, img.mime, img.filename),
            )
    return receipt_id


def get_receipt(conn, receipt_id: int) -> sqlite3.Row:
    return _row(
        conn,
        """SELECT r.*, st.name AS store_name, st.country AS store_country, s.code AS shipment_code,
                  s.origin_country AS shipment_origin
           FROM receipts r LEFT JOIN stores st ON st.id = r.store_id
           JOIN shipments s ON s.id = r.shipment_id WHERE r.id = ?""",
        (receipt_id,),
    )


def receipt_images(conn, receipt_id: int) -> list[sqlite3.Row]:
    return conn.execute("SELECT * FROM receipt_images WHERE receipt_id = ? ORDER BY position", (receipt_id,)).fetchall()


def image_abs_path(row: sqlite3.Row) -> Path:
    return config.DATA_DIR / row["path"]


def list_receipts(conn, shipment_id: int) -> list[dict]:
    rows = conn.execute(
        """SELECT r.*, st.name AS store_name,
                  (SELECT COUNT(*) FROM line_items li WHERE li.receipt_id = r.id AND li.include_in_invoice = 1) AS item_count,
                  (SELECT COUNT(*) FROM line_items li WHERE li.receipt_id = r.id AND li.include_in_invoice = 1 AND li.confirmed = 0) AS unconfirmed_items,
                  (SELECT COUNT(*) FROM issues i WHERE i.receipt_id = r.id AND i.resolved = 0) AS open_issues,
                  (SELECT path FROM receipt_images ri WHERE ri.receipt_id = r.id ORDER BY position LIMIT 1) AS first_image
           FROM receipts r LEFT JOIN stores st ON st.id = r.store_id
           WHERE r.shipment_id = ? ORDER BY COALESCE(r.purchase_date, r.created_at), r.id""",
        (shipment_id,),
    ).fetchall()
    return [dict(r) for r in rows]


def list_items(conn, receipt_id: int) -> list[dict]:
    rows = conn.execute("SELECT * FROM line_items WHERE receipt_id = ? ORDER BY line_no, id", (receipt_id,)).fetchall()
    return [dict(r) for r in rows]


def run_extraction(conn, receipt_id: int, extractor=None) -> ExtractedReceipt:
    """Read the receipt images with the extractor and apply the result."""
    from .extraction import ExtractionError, get_extractor

    if extractor is None and not config.extraction_available():
        raise ExtractionError("自動読み取りは無効です (Claude API キー未設定)。テキスト貼り付けか手入力で登録してください。")
    extractor = extractor or get_extractor()
    imgs = receipt_images(conn, receipt_id)
    payload = [(image_abs_path(r).read_bytes(), r["mime"]) for r in imgs]
    conn.execute("UPDATE receipts SET status = 'extracting', extraction_error = NULL WHERE id = ?", (receipt_id,))
    try:
        extracted, model = extractor.extract(payload)
    except ExtractionError as e:
        conn.execute(
            "UPDATE receipts SET status = 'failed', extraction_error = ?, updated_at = datetime('now') WHERE id = ?",
            (str(e), receipt_id),
        )
        raise
    apply_extraction(conn, receipt_id, extracted, model)
    return extracted


def import_receipt_text(conn, receipt_id: int, text: str) -> ExtractedReceipt:
    """No-cost path: split text copied from the photo (iPhone text recognition) into lines."""
    from .textparse import parse_receipt_text

    ex = parse_receipt_text(text)
    apply_extraction(conn, receipt_id, ex, "text-paste")
    with transaction(conn):
        conn.execute("UPDATE receipts SET notes = COALESCE(notes, ''), extraction_json = ? WHERE id = ?",
                     (ex.model_dump_json(), receipt_id))
    return ex


def apply_extraction(conn, receipt_id: int, ex: ExtractedReceipt, model: str) -> None:
    """Write the transcription into receipts/line_items and open issues for
    everything the reader could not confirm. Existing items of the receipt are
    replaced (re-extraction)."""
    receipt = get_receipt(conn, receipt_id)
    shipment_id = int(receipt["shipment_id"])
    with transaction(conn):
        conn.execute("DELETE FROM line_items WHERE receipt_id = ?", (receipt_id,))
        conn.execute("DELETE FROM issues WHERE receipt_id = ? AND resolved = 0", (receipt_id,))

        country = ex.country
        store_id = get_or_create_store(conn, ex.store_name, country, ex.store_address) if ex.store_name else None

        conn.execute(
            """UPDATE receipts SET store_id = ?, store_name_raw = ?, purchase_date = ?, purchase_date_raw = ?,
                      currency = ?, receipt_number = ?, subtotal = ?, tax = ?, total = ?, status = 'extracted',
                      extraction_json = ?, extraction_model = ?, extraction_error = NULL,
                      extracted_at = datetime('now'), updated_at = datetime('now')
               WHERE id = ?""",
            (store_id, ex.store_name or None, ex.purchase_date or None, ex.purchase_date_raw or None, ex.currency or None, ex.receipt_number or None,
             to_text(parse_decimal(ex.subtotal)), to_text(parse_decimal(ex.tax)), to_text(parse_decimal(ex.total)),
             ex.model_dump_json(), model, receipt_id),
        )

        def issue(kind: str, message: str, line_item_id: int | None = None) -> None:
            conn.execute(
                "INSERT INTO issues (shipment_id, receipt_id, line_item_id, kind, message) VALUES (?, ?, ?, ?, ?)",
                (shipment_id, receipt_id, line_item_id, kind, message),
            )

        if not ex.is_receipt:
            issue("not_a_receipt", "The image does not look like a receipt. Check the photo.")
        if not ex.store_name:
            issue("store_unknown", "Store name could not be read.")
        if not ex.purchase_date:
            issue("date_unknown", "Purchase date is missing or ambiguous" + (f" (printed: {ex.purchase_date_raw})" if ex.purchase_date_raw else "") + ".")
        if not ex.currency:
            issue("currency_unknown", "Currency is not stated on the receipt. Select it manually.")
        if not ex.total:
            issue("total_unknown", "Grand total could not be read.")
        for p in ex.unclear_points:
            issue("unclear", p)

        product_sum = Decimal("0")
        product_sum_ok = True
        line_no = 0
        for it in ex.items:
            line_no += 1
            qty = parse_decimal(it.quantity)
            unit_price = parse_decimal(it.unit_price)
            amount = parse_decimal(it.amount)
            if amount is None and qty is not None and unit_price is not None:
                # arithmetic from printed values is not guessing, but mark for confirmation
                amount = qty * unit_price
                calc_note = "amount calculated from printed qty x unit price"
            else:
                calc_note = None
            cur = conn.execute(
                """INSERT INTO line_items (receipt_id, line_no, description_raw, description_en, qty, unit, unit_price, amount,
                                           include_in_invoice, confirmed, notes)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)""",
                (receipt_id, line_no, it.description, it.description_en or None, to_text(qty), it.unit or None, to_text(unit_price),
                 to_text(amount), 1 if it.is_product else 0,
                 " / ".join(x for x in (it.notes, calc_note) if x) or None),
            )
            item_id = int(cur.lastrowid)
            if it.is_product:
                if amount is None:
                    product_sum_ok = False
                    issue("missing_amount", f"Line {line_no} '{it.description}': amount not printed.", item_id)
                else:
                    product_sum += amount
                if qty is None:
                    issue("missing_qty", f"Line {line_no} '{it.description}': quantity not printed. Enter it manually.", item_id)
                if unit_price is None and qty is not None and amount is not None and qty != 0:
                    # printed qty & amount allow a unit price; recorded as a note, not written automatically
                    pass
                if it.notes:
                    issue("line_unclear", f"Line {line_no} '{it.description}': {it.notes}", item_id)
                if not it.description_en:
                    issue("missing_english", f"Line {line_no} '{it.description}': English description missing for the invoice.", item_id)

        subtotal = parse_decimal(ex.subtotal)
        total = parse_decimal(ex.total)
        reference = subtotal if subtotal is not None else total
        if product_sum_ok and reference is not None and ex.items and abs(product_sum - reference) > Decimal("0.01"):
            issue("total_mismatch",
                  f"Sum of product lines ({product_sum}) differs from printed {'subtotal' if subtotal is not None else 'total'} ({reference}). "
                  "Check for missed lines, discounts or tax.")

        _check_duplicate_receipt(conn, receipt_id, shipment_id, ex, total, issue)


def _check_duplicate_receipt(conn, receipt_id, shipment_id, ex: ExtractedReceipt, total, issue) -> None:
    """Soft duplicate detection: same store + same date + same total (or same
    receipt number at the same store) across all shipments."""
    if not ex.store_name:
        return
    norm = normalize_name(ex.store_name)
    rows = conn.execute(
        """SELECT r.id, r.shipment_id, r.purchase_date, r.total, r.receipt_number, r.store_name_raw, s.code
           FROM receipts r JOIN shipments s ON s.id = r.shipment_id WHERE r.id != ?""",
        (receipt_id,),
    ).fetchall()
    for r in rows:
        if normalize_name(r["store_name_raw"]) != norm:
            continue
        same_number = ex.receipt_number and r["receipt_number"] and ex.receipt_number.strip() == r["receipt_number"].strip()
        same_total = total is not None and parse_decimal(r["total"]) == total
        same_date = ex.purchase_date and r["purchase_date"] == ex.purchase_date
        if same_number or (same_total and same_date):
            where = "this shipment" if r["shipment_id"] == shipment_id else f"shipment {r['code']}"
            issue("duplicate_suspect",
                  f"Possible duplicate of receipt #{r['id']} ({where}): same store"
                  + (", same receipt number" if same_number else "")
                  + (", same date and total" if (same_total and same_date) else "") + ".")
            return


RECEIPT_FIELDS = ("purchase_date", "currency", "receipt_number", "subtotal", "tax", "total", "notes")


def update_receipt(conn, receipt_id: int, data: dict, items: list[dict], *, confirm: bool = False) -> None:
    """Save operator edits. `items` is a list of dicts with keys id (None for new),
    description_raw, description_en, qty, unit, unit_price, amount, package_no,
    include_in_invoice, confirmed, delete."""
    receipt = get_receipt(conn, receipt_id)
    with transaction(conn):
        sets, params = [], []
        for f in RECEIPT_FIELDS:
            if f in data:
                v = (data[f] or "").strip() if isinstance(data[f], str) else data[f]
                if f in ("subtotal", "tax", "total"):
                    v = to_text(parse_decimal(v))
                sets.append(f"{f} = ?")
                params.append(v or None)
        if "store_name" in data:
            name = (data.get("store_name") or "").strip()
            country = (data.get("store_country") or "").strip() or None
            store_id = get_or_create_store(conn, name, country) if name else None
            sets += ["store_id = ?", "store_name_raw = COALESCE(store_name_raw, ?)"]
            params += [store_id, name or None]
        if sets:
            sets.append("updated_at = datetime('now')")
            params.append(receipt_id)
            conn.execute(f"UPDATE receipts SET {', '.join(sets)} WHERE id = ?", params)

        existing = {r["id"]: r for r in conn.execute("SELECT * FROM line_items WHERE receipt_id = ?", (receipt_id,))}
        seen = set()
        line_no = 0
        for it in items:
            if it.get("delete"):
                if it.get("id") in existing:
                    conn.execute("DELETE FROM line_items WHERE id = ?", (it["id"],))
                continue
            desc = (it.get("description_raw") or "").strip()
            if not desc:
                continue
            line_no += 1
            qty = parse_decimal(it.get("qty"))
            unit_price = parse_decimal(it.get("unit_price"))
            amount = parse_decimal(it.get("amount"))
            pkg = it.get("package_no")
            pkg = int(pkg) if pkg not in (None, "", "None") else None
            vals = (
                line_no, desc, (it.get("description_en") or "").strip() or None, to_text(qty),
                (it.get("unit") or "").strip() or None, to_text(unit_price), to_text(amount),
                (it.get("hs_code") or "").strip() or None, (it.get("origin_country") or "").strip() or None,
                pkg, 1 if it.get("include_in_invoice", True) else 0, 1 if it.get("confirmed") else 0,
                (it.get("notes") or "").strip() or None,
            )
            if it.get("id") in existing:
                seen.add(it["id"])
                conn.execute(
                    """UPDATE line_items SET line_no=?, description_raw=?, description_en=?, qty=?, unit=?, unit_price=?, amount=?,
                              hs_code=?, origin_country=?, package_no=?, include_in_invoice=?, confirmed=?, notes=?,
                              updated_at=datetime('now') WHERE id=?""",
                    vals + (it["id"],),
                )
            else:
                conn.execute(
                    """INSERT INTO line_items (receipt_id, line_no, description_raw, description_en, qty, unit, unit_price, amount,
                                               hs_code, origin_country, package_no, include_in_invoice, confirmed, notes)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (receipt_id,) + vals,
                )
        # auto-resolve line issues whose item data is now complete
        for row in conn.execute(
            """SELECT i.id, i.kind, li.qty, li.amount, li.description_en FROM issues i
               JOIN line_items li ON li.id = i.line_item_id WHERE i.receipt_id = ? AND i.resolved = 0""",
            (receipt_id,),
        ).fetchall():
            done = (
                (row["kind"] == "missing_qty" and row["qty"] is not None)
                or (row["kind"] == "missing_amount" and row["amount"] is not None)
                or (row["kind"] == "missing_english" and row["description_en"])
            )
            if done:
                conn.execute("UPDATE issues SET resolved = 1, resolved_at = datetime('now') WHERE id = ?", (row["id"],))
        r = get_receipt(conn, receipt_id)
        for kind, ok in (
            ("currency_unknown", bool(r["currency"])),
            ("date_unknown", bool(r["purchase_date"])),
            ("store_unknown", r["store_id"] is not None),
            ("total_unknown", r["total"] is not None),
        ):
            if ok:
                conn.execute(
                    "UPDATE issues SET resolved = 1, resolved_at = datetime('now') WHERE receipt_id = ? AND kind = ? AND resolved = 0",
                    (receipt_id, kind),
                )
        if confirm:
            conn.execute("UPDATE line_items SET confirmed = 1 WHERE receipt_id = ? AND include_in_invoice = 1", (receipt_id,))
            conn.execute("UPDATE receipts SET status = 'confirmed', updated_at = datetime('now') WHERE id = ?", (receipt_id,))
        elif receipt["status"] == "confirmed":
            conn.execute("UPDATE receipts SET status = 'extracted' WHERE id = ?", (receipt_id,))


def delete_receipt(conn, receipt_id: int) -> None:
    imgs = receipt_images(conn, receipt_id)
    with transaction(conn):
        conn.execute("DELETE FROM receipts WHERE id = ?", (receipt_id,))
    for r in imgs:
        try:
            image_abs_path(r).unlink(missing_ok=True)
        except OSError:
            pass


def move_receipt(conn, receipt_id: int, shipment_id: int) -> None:
    get_shipment(conn, shipment_id)
    with transaction(conn):
        conn.execute("UPDATE receipts SET shipment_id = ?, updated_at = datetime('now') WHERE id = ?", (shipment_id, receipt_id))
        conn.execute("UPDATE issues SET shipment_id = ? WHERE receipt_id = ?", (shipment_id, receipt_id))
        conn.execute("UPDATE line_items SET package_no = NULL WHERE receipt_id = ?", (receipt_id,))


# --------------------------------------------------------------------------- issues

def list_issues(conn, shipment_id: int, include_resolved: bool = False) -> list[dict]:
    sql = """SELECT i.*, r.store_name_raw, li.description_raw
             FROM issues i LEFT JOIN receipts r ON r.id = i.receipt_id LEFT JOIN line_items li ON li.id = i.line_item_id
             WHERE i.shipment_id = ?"""
    if not include_resolved:
        sql += " AND i.resolved = 0"
    sql += " ORDER BY i.resolved, i.receipt_id, i.id"
    return [dict(r) for r in conn.execute(sql, (shipment_id,)).fetchall()]


def resolve_issue(conn, issue_id: int, resolved: bool = True) -> None:
    with transaction(conn):
        conn.execute(
            "UPDATE issues SET resolved = ?, resolved_at = CASE WHEN ? THEN datetime('now') ELSE NULL END WHERE id = ?",
            (1 if resolved else 0, 1 if resolved else 0, issue_id),
        )


# --------------------------------------------------------------------------- packages

def list_packages(conn, shipment_id: int) -> list[dict]:
    return [dict(r) for r in conn.execute("SELECT * FROM packages WHERE shipment_id = ? ORDER BY package_no", (shipment_id,))]


def upsert_package(conn, shipment_id: int, data: dict) -> int:
    pkg_no = int(data["package_no"])
    vals = (
        (data.get("kind") or "Carton").strip(), to_text(parse_decimal(data.get("length_cm"))), to_text(parse_decimal(data.get("width_cm"))),
        to_text(parse_decimal(data.get("height_cm"))), to_text(parse_decimal(data.get("gross_weight_kg"))),
        to_text(parse_decimal(data.get("net_weight_kg"))), (data.get("notes") or "").strip() or None,
    )
    with transaction(conn):
        row = conn.execute("SELECT id FROM packages WHERE shipment_id = ? AND package_no = ?", (shipment_id, pkg_no)).fetchone()
        if row:
            conn.execute(
                "UPDATE packages SET kind=?, length_cm=?, width_cm=?, height_cm=?, gross_weight_kg=?, net_weight_kg=?, notes=? WHERE id=?",
                vals + (row["id"],),
            )
            return int(row["id"])
        cur = conn.execute(
            "INSERT INTO packages (shipment_id, package_no, kind, length_cm, width_cm, height_cm, gross_weight_kg, net_weight_kg, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (shipment_id, pkg_no) + vals,
        )
        return int(cur.lastrowid)


def delete_package(conn, package_id: int) -> None:
    with transaction(conn):
        conn.execute("DELETE FROM packages WHERE id = ?", (package_id,))


# --------------------------------------------------------------------------- summaries & checklist

def shipment_items(conn, shipment_id: int, only_included: bool = True) -> list[dict]:
    sql = """SELECT li.*, r.currency, r.purchase_date, r.receipt_number, r.id AS receipt_id, st.name AS store_name, st.country AS store_country
             FROM line_items li JOIN receipts r ON r.id = li.receipt_id LEFT JOIN stores st ON st.id = r.store_id
             WHERE r.shipment_id = ?"""
    if only_included:
        sql += " AND li.include_in_invoice = 1"
    sql += " ORDER BY COALESCE(r.purchase_date, r.created_at), r.id, li.line_no, li.id"
    return [dict(r) for r in conn.execute(sql, (shipment_id,)).fetchall()]


def totals_by_currency(items: Iterable[dict]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for it in items:
        cur = it.get("currency") or "?"
        bucket = out.setdefault(cur, {"amount": Decimal("0"), "qty": Decimal("0"), "lines": 0, "missing_amount": 0})
        bucket["lines"] += 1
        a = parse_decimal(it.get("amount"))
        q = parse_decimal(it.get("qty"))
        if a is None:
            bucket["missing_amount"] += 1
        else:
            bucket["amount"] += a
        if q is not None:
            bucket["qty"] += q
    return out


@dataclass
class Check:
    level: str  # error | warning
    code: str
    message: str


def shipment_checklist(conn, shipment: sqlite3.Row) -> list[Check]:
    """Things that must be confirmed before the documents are final. The PDF/Excel
    generators mark the output DRAFT while any 'error' remains."""
    checks: list[Check] = []
    sid = int(shipment["id"])
    imp = config.company().get("importer", {})
    if not imp.get("address_lines"):
        checks.append(Check("error", "importer_address", "Importer address is not set in config/company.json."))
    if not shipment["incoterm"] or not shipment["incoterm_confirmed"]:
        checks.append(Check("error", "incoterm", "Trade terms (Incoterms) for this shipment have not been confirmed."))
    if not shipment["exporter_name"]:
        checks.append(Check("error", "exporter", "Shipper / exporter name and address are not entered."))
    receipts = list_receipts(conn, sid)
    if not receipts:
        checks.append(Check("error", "no_receipts", "No receipts have been added."))
    items = shipment_items(conn, sid)
    if receipts and not items:
        checks.append(Check("error", "no_items", "No product lines are marked for the invoice."))
    unconfirmed = [i for i in items if not i["confirmed"]]
    if unconfirmed:
        checks.append(Check("error", "unconfirmed_items", f"{len(unconfirmed)} product line(s) have not been confirmed."))
    missing_en = [i for i in items if not i["description_en"]]
    if missing_en:
        checks.append(Check("error", "missing_english", f"{len(missing_en)} product line(s) have no English description."))
    missing_amt = [i for i in items if parse_decimal(i["amount"]) is None]
    if missing_amt:
        checks.append(Check("error", "missing_amount", f"{len(missing_amt)} product line(s) have no amount."))
    missing_qty = [i for i in items if parse_decimal(i["qty"]) is None]
    if missing_qty:
        checks.append(Check("error", "missing_qty", f"{len(missing_qty)} product line(s) have no quantity."))
    no_currency = [r for r in receipts if not r["currency"]]
    if no_currency:
        checks.append(Check("error", "currency", f"{len(no_currency)} receipt(s) have no currency."))
    failed = [r for r in receipts if r["status"] == "failed"]
    if failed:
        checks.append(Check("error", "failed_receipts", f"{len(failed)} receipt(s) could not be read. Re-run or enter manually."))
    open_issues = list_issues(conn, sid)
    if open_issues:
        checks.append(Check("warning", "open_issues", f"{len(open_issues)} open issue(s) from receipt reading."))
    packages = list_packages(conn, sid)
    if not packages:
        checks.append(Check("warning", "packages", "No packages entered: the packing list will have no weights/dimensions."))
    else:
        unassigned = [i for i in items if i["package_no"] is None]
        if unassigned:
            checks.append(Check("warning", "unassigned_items", f"{len(unassigned)} product line(s) are not assigned to a package."))
        missing_w = [p for p in packages if parse_decimal(p["gross_weight_kg"]) is None]
        if missing_w:
            checks.append(Check("warning", "package_weight", f"{len(missing_w)} package(s) have no gross weight."))
    if not shipment["invoice_no"]:
        checks.append(Check("warning", "invoice_no", "Invoice number not set; the shipment code will be used."))
    return checks


# --------------------------------------------------------------------------- documents

def next_document_version(conn, shipment_id: int, doc_type: str) -> int:
    row = conn.execute("SELECT COALESCE(MAX(version), 0) AS v FROM documents WHERE shipment_id = ? AND doc_type = ?", (shipment_id, doc_type)).fetchone()
    return int(row["v"]) + 1


def record_document(conn, shipment_id: int, doc_type: str, version: int, paper: str | None, path: Path,
                    is_draft: bool, item_count: int, summary: str) -> int:
    with transaction(conn):
        cur = conn.execute(
            "INSERT INTO documents (shipment_id, doc_type, version, paper, path, is_draft, item_count, summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (shipment_id, doc_type, version, paper, str(path.relative_to(config.DATA_DIR)), 1 if is_draft else 0, item_count, summary),
        )
        return int(cur.lastrowid)


def list_documents(conn, shipment_id: int) -> list[dict]:
    return [dict(r) for r in conn.execute("SELECT * FROM documents WHERE shipment_id = ? ORDER BY created_at DESC, id DESC", (shipment_id,))]


def get_document(conn, document_id: int) -> sqlite3.Row:
    return _row(conn, "SELECT * FROM documents WHERE id = ?", (document_id,))
