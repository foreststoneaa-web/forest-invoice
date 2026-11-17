from decimal import Decimal

import pytest

from app import services
from app.extraction import MockExtractor
from app.services import DuplicateImageError, UploadedImage
from tests.conftest import make_image


def _shipment(conn, code="US-202511-01", country="US"):
    return services.create_shipment(conn, code=code, origin_country=country, title="test")


def test_create_receipt_and_extract(env):
    conn = env
    sid = _shipment(conn)
    rid = services.create_receipt(conn, sid, [UploadedImage(make_image(), "image/jpeg", "a.jpg")])
    services.run_extraction(conn, rid, MockExtractor())
    r = services.get_receipt(conn, rid)
    assert r["status"] == "extracted"
    assert r["store_name"] == "TARGET"
    assert r["currency"] == "USD"
    assert r["total"] == "52.53"
    items = services.list_items(conn, rid)
    assert len(items) == 3
    product = [i for i in items if i["include_in_invoice"]]
    assert len(product) == 2  # bag fee excluded
    mug = next(i for i in items if i["description_raw"].startswith("TRAVEL MUG"))
    assert mug["qty"] is None  # not printed -> not guessed
    issues = services.list_issues(conn, sid)
    kinds = {i["kind"] for i in issues}
    assert "missing_qty" in kinds
    assert "unclear" in kinds
    # all items start unconfirmed
    assert all(i["confirmed"] == 0 for i in items)


def test_duplicate_image_rejected(env):
    conn = env
    sid = _shipment(conn)
    img = make_image()
    services.create_receipt(conn, sid, [UploadedImage(img, "image/jpeg", "a.jpg")])
    with pytest.raises(DuplicateImageError):
        services.create_receipt(conn, sid, [UploadedImage(img, "image/jpeg", "copy.jpg")])
    # also across shipments
    sid2 = _shipment(conn, "US-202511-02")
    with pytest.raises(DuplicateImageError):
        services.create_receipt(conn, sid2, [UploadedImage(img, "image/jpeg", "copy.jpg")])
    assert conn.execute("SELECT COUNT(*) FROM receipts").fetchone()[0] == 1


def test_duplicate_receipt_suspect(env):
    conn = env
    sid = _shipment(conn)
    ex = MockExtractor()
    rid1 = services.create_receipt(conn, sid, [UploadedImage(make_image((1, 2, 3)), "image/jpeg")])
    services.run_extraction(conn, rid1, ex)
    rid2 = services.create_receipt(conn, sid, [UploadedImage(make_image((4, 5, 6)), "image/jpeg")])
    services.run_extraction(conn, rid2, ex)
    issues = [i for i in services.list_issues(conn, sid) if i["kind"] == "duplicate_suspect"]
    assert len(issues) == 1 and issues[0]["receipt_id"] == rid2


def test_update_receipt_resolves_issues_and_confirms(env):
    conn = env
    sid = _shipment(conn)
    rid = services.create_receipt(conn, sid, [UploadedImage(make_image(), "image/jpeg")])
    services.run_extraction(conn, rid, MockExtractor())
    items = services.list_items(conn, rid)
    edits = []
    for it in items:
        d = dict(it)
        d["include_in_invoice"] = bool(it["include_in_invoice"])
        d["confirmed"] = False
        if it["description_raw"].startswith("TRAVEL MUG"):
            d["qty"] = "1"
            d["package_no"] = "1"
        edits.append(d)
    services.update_receipt(conn, rid, {}, edits, confirm=True)
    assert not [i for i in services.list_issues(conn, sid) if i["kind"] == "missing_qty"]
    r = services.get_receipt(conn, rid)
    assert r["status"] == "confirmed"
    items = services.list_items(conn, rid)
    assert all(i["confirmed"] for i in items if i["include_in_invoice"])
    totals = services.totals_by_currency(services.shipment_items(conn, sid))
    assert totals["USD"]["amount"] == Decimal("47.97")
    assert totals["USD"]["qty"] == Decimal("3")


def test_thai_receipt_missing_fields_become_issues(env):
    conn = env
    sid = _shipment(conn, "TH-202511-01", "TH")
    ex = MockExtractor()
    ex.set_next("receipt_th_market.json")
    rid = services.create_receipt(conn, sid, [UploadedImage(make_image(), "image/jpeg")])
    services.run_extraction(conn, rid, ex)
    r = services.get_receipt(conn, rid)
    assert r["purchase_date"] is None and r["purchase_date_raw"] == "15/11/68"
    kinds = {i["kind"] for i in services.list_issues(conn, sid)}
    assert {"date_unknown", "missing_english", "line_unclear"} <= kinds
    checks = {c.code for c in services.shipment_checklist(conn, services.get_shipment(conn, sid))}
    assert {"incoterm", "exporter", "unconfirmed_items", "missing_english"} <= checks


def test_checklist_clean_after_everything_confirmed(env, monkeypatch):
    conn = env
    from app import config

    comp = dict(config.company())
    comp = {**comp, "importer": {**comp["importer"], "address_lines": ["1-2-3 Test, Tokyo"]}}
    monkeypatch.setattr(config, "company", lambda: comp)
    sid = _shipment(conn)
    services.update_shipment(conn, sid, {"incoterm": "DDP", "incoterm_confirmed": True, "exporter_name": "S. Ikuta", "exporter_address": "LA", "invoice_no": "INV-1"})
    rid = services.create_receipt(conn, sid, [UploadedImage(make_image(), "image/jpeg")])
    services.run_extraction(conn, rid, MockExtractor())
    edits = []
    for it in services.list_items(conn, rid):
        d = dict(it)
        d["include_in_invoice"] = bool(it["include_in_invoice"])
        d["qty"] = it["qty"] or "1"
        d["package_no"] = "1"
        edits.append(d)
    services.update_receipt(conn, rid, {}, edits, confirm=True)
    for i in services.list_issues(conn, sid):
        services.resolve_issue(conn, i["id"])
    services.upsert_package(conn, sid, {"package_no": "1", "gross_weight_kg": "3.2", "length_cm": "40", "width_cm": "30", "height_cm": "20"})
    checks = services.shipment_checklist(conn, services.get_shipment(conn, sid))
    assert checks == []


def test_text_paste_import_without_api_key(env, monkeypatch):
    conn = env
    from app import config

    monkeypatch.setattr(config, "EXTRACTOR", "claude")
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert config.extraction_available() is False
    sid = _shipment(conn)
    rid = services.create_receipt(conn, sid, [UploadedImage(make_image(), "image/jpeg")])
    from app.extraction import ExtractionError

    with pytest.raises(ExtractionError):
        services.run_extraction(conn, rid)
    text = "TARGET\n11/03/2025\nWOMENS KNIT SWEATER\n2 @ 19.99  39.98\nTRAVEL MUG 20OZ  7.99\nSUBTOTAL 47.97\nTAX 4.56\nTOTAL 52.53\nVISA 52.53\n"
    ex = services.import_receipt_text(conn, rid, text)
    r = services.get_receipt(conn, rid)
    assert r["store_name"] == "TARGET" and r["total"] == "52.53" and r["subtotal"] == "47.97"
    assert r["purchase_date"] is None and r["purchase_date_raw"] == "11/03/2025"  # ambiguous date not converted
    assert r["currency"] is None  # '$' / no code -> not guessed
    items = [i for i in services.list_items(conn, rid) if i["include_in_invoice"]]
    assert [(i["description_raw"], i["qty"], i["amount"]) for i in items] == [("WOMENS KNIT SWEATER", "2", "39.98"), ("TRAVEL MUG 20OZ", None, "7.99")]
    assert r["extraction_model"] == "text-paste"
