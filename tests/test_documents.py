from pathlib import Path

from openpyxl import load_workbook

from app import services
from app.documents import generate, invoice_data
from app.extraction import MockExtractor
from app.services import UploadedImage
from tests.conftest import make_image


def _prepared(conn):
    sid = services.create_shipment(conn, code="US-202511-01", origin_country="US")
    rid = services.create_receipt(conn, sid, [UploadedImage(make_image(), "image/jpeg")])
    services.run_extraction(conn, rid, MockExtractor())
    ex = MockExtractor()
    ex.set_next("receipt_th_market.json")
    rid2 = services.create_receipt(conn, sid, [UploadedImage(make_image((9, 9, 9)), "image/jpeg")])
    services.run_extraction(conn, rid2, ex)
    services.upsert_package(conn, sid, {"package_no": "1", "gross_weight_kg": "3.2"})
    return sid


def test_invoice_data_totals_and_draft(env):
    conn = env
    sid = _prepared(conn)
    data = invoice_data.build(conn, sid, 1)
    assert data.is_draft is True
    by_cur = {t.currency: t for t in data.totals}
    assert str(by_cur["USD"].amount) == "47.97"
    assert str(by_cur["THB"].amount) == "2400"
    assert data.incoterm == "TO BE CONFIRMED"
    assert data.importer.name == "FOREST.inc"
    assert data.importer.contact == "SHINICHI IKUTA"
    # unknown qty stays None, never defaulted to 1
    mug = next(l for l in data.lines if l.description.startswith("Travel mug"))
    assert mug.qty is None


def test_generate_all_documents_and_versions(env):
    conn = env
    sid = _prepared(conn)
    from app import config

    r1 = generate.generate(conn, sid, "commercial_invoice", "A4")
    r2 = generate.generate(conn, sid, "commercial_invoice", "Letter")
    r3 = generate.generate(conn, sid, "packing_list", "A4")
    r4 = generate.generate(conn, sid, "excel")
    assert (r1["version"], r2["version"], r3["version"], r4["version"]) == (1, 2, 1, 1)
    for r in (r1, r2, r3, r4):
        p = Path(r["path"])
        assert p.exists() and p.stat().st_size > 1000
        assert "_DRAFT" in p.name
    # paper sizes differ (MediaBox in the PDF)
    a4 = Path(r1["path"]).read_bytes()
    letter = Path(r2["path"]).read_bytes()
    import re
    assert re.search(rb"MediaBox \[ 0 0 595\.\d+ 841\.\d+ \]", a4)
    assert re.search(rb"MediaBox \[ 0 0 612 792 \]", letter)
    docs = services.list_documents(conn, sid)
    assert len(docs) == 4

    wb = load_workbook(r4["path"])
    assert set(wb.sheetnames) == {"Commercial Invoice", "Packing List", "Purchase Details", "Issues"}
    ws = wb["Commercial Invoice"]
    cells = [c.value for row in ws.iter_rows() for c in row if c.value is not None]
    assert "FOREST.inc" in cells and "DRAFT" in cells
    assert "Women's knit sweater" in cells
