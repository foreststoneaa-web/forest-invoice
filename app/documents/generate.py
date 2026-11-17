"""Create a new numbered version of a document for a shipment and record it."""
from __future__ import annotations

from datetime import datetime
from pathlib import Path

from .. import config, services
from . import excel, invoice_data, pdf

DOC_TYPES = {"commercial_invoice": "Commercial Invoice", "packing_list": "Packing List", "excel": "Excel workbook"}


def generate(conn, shipment_id: int, doc_type: str, paper: str = "A4") -> dict:
    if doc_type not in DOC_TYPES:
        raise ValueError(f"unknown document type {doc_type}")
    paper = "Letter" if (paper or "").lower().startswith("letter") else "A4"
    config.ensure_dirs()
    version = services.next_document_version(conn, shipment_id, doc_type)
    data = invoice_data.build(conn, shipment_id, version)
    folder = config.DOC_DIR / f"shipment_{shipment_id}"
    folder.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    safe_code = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in data.shipment_code)
    draft = "_DRAFT" if data.is_draft else ""
    if doc_type == "excel":
        path = folder / f"{safe_code}_documents_v{version}{draft}_{stamp}.xlsx"
        excel.render_workbook(data, path)
        paper_rec = None
    elif doc_type == "commercial_invoice":
        path = folder / f"{safe_code}_commercial_invoice_v{version}_{paper}{draft}_{stamp}.pdf"
        pdf.render_commercial_invoice(data, path, paper)
        paper_rec = paper
    else:
        path = folder / f"{safe_code}_packing_list_v{version}_{paper}{draft}_{stamp}.pdf"
        pdf.render_packing_list(data, path, paper)
        paper_rec = paper
    summary = ", ".join(f"{t.currency} {invoice_data.money(t.amount, t.currency)}" for t in data.totals) or "no lines"
    doc_id = services.record_document(conn, shipment_id, doc_type, version, paper_rec, path, data.is_draft, len(data.lines), summary)
    return {"id": doc_id, "path": path, "version": version, "is_draft": data.is_draft, "doc_type": doc_type, "paper": paper_rec}
