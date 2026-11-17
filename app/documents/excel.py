"""Excel workbook: Commercial Invoice, Packing List, Purchase Details, Issues."""
from __future__ import annotations

from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from .invoice_data import InvoiceData

THIN = Side(style="thin", color="999999")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
HEAD_FILL = PatternFill("solid", fgColor="E8E8E8")
BOLD = Font(bold=True)
RED = Font(color="8A1C1C")


def _num(v):
    return float(v) if v is not None else None


def _autosize(ws, widths: dict[int, int] | None = None, default=14):
    for col in range(1, ws.max_column + 1):
        ws.column_dimensions[get_column_letter(col)].width = (widths or {}).get(col, default)


def _header_rows(ws, data: InvoiceData, title: str) -> int:
    ws["A1"] = title
    ws["A1"].font = Font(bold=True, size=16)
    if data.is_draft:
        ws["D1"] = "DRAFT"
        ws["D1"].font = Font(bold=True, size=16, color="C00000")
    rows = [
        ("Invoice No.", data.invoice_no, "Shipper / Exporter", data.shipper.name or "— not set —"),
        ("Invoice Date", data.invoice_date, "", "\n".join(data.shipper.address_lines)),
        ("Shipment Ref.", data.shipment_code, "", data.shipper.contact),
        ("Revision", f"Rev.{data.version}", "Consignee / Importer", data.importer.name),
        ("Country of Purchase", data.origin_country, "", "\n".join(data.importer.address_lines)),
        ("Country of Destination", data.destination_country, "", f"Attn: {data.importer.contact}"),
        ("Shipping Method", data.shipping_method, "", f"Tel: {data.importer.phone}" + (f"  Mobile: {data.importer.mobile}" if data.importer.mobile else "")),
        ("Trade Terms (Incoterms)", data.incoterm, "", data.importer.email),
        ("Duties & Taxes", data.duties_text, "Carrier / Tracking", " / ".join(x for x in (data.carrier, data.tracking_no) if x)),
        ("Ship Date", data.ship_date, "", ""),
    ]
    r = 3
    for a, b, c, d in rows:
        ws.cell(row=r, column=1, value=a).font = BOLD
        ws.cell(row=r, column=2, value=b)
        ws.cell(row=r, column=4, value=c).font = BOLD
        ws.cell(row=r, column=5, value=d).alignment = Alignment(wrap_text=True, vertical="top")
        r += 1
    return r + 1


def _table(ws, start_row: int, headers: list[str], rows: list[list], number_cols: set[int] = frozenset()) -> int:
    for c, h in enumerate(headers, start=1):
        cell = ws.cell(row=start_row, column=c, value=h)
        cell.font = BOLD
        cell.fill = HEAD_FILL
        cell.border = BORDER
    r = start_row + 1
    for row in rows:
        for c, v in enumerate(row, start=1):
            cell = ws.cell(row=r, column=c, value=v)
            cell.border = BORDER
            cell.alignment = Alignment(wrap_text=True, vertical="top")
            if c in number_cols and v is not None:
                cell.number_format = "#,##0.00"
        r += 1
    return r


def render_workbook(data: InvoiceData, out_path: Path) -> Path:
    wb = Workbook()

    # ---------------- Commercial Invoice
    ws = wb.active
    ws.title = "Commercial Invoice"
    r = _header_rows(ws, data, "COMMERCIAL INVOICE")
    rows = []
    for l in data.lines:
        rows.append([l.no, l.description, l.description_raw if l.description_raw != l.description else "", l.store,
                     l.purchase_date, l.receipt_number, _num(l.qty), l.unit, _num(l.unit_price), _num(l.amount), l.currency,
                     l.hs_code, l.origin_country])
    r = _table(ws, r, ["No.", "Description of Goods", "As printed", "Store", "Purchase Date", "Receipt No.", "Qty", "Unit",
                       "Unit Price", "Amount", "Currency", "HS Code", "Origin"], rows, number_cols={9, 10})
    r += 1
    ws.cell(row=r, column=1, value="Totals by currency").font = BOLD
    r += 1
    tot_rows = [[t.currency, t.lines, _num(t.qty), _num(t.amount), (f"{t.missing_amount} line(s) without amount" if t.missing_amount else "")] for t in data.totals]
    r = _table(ws, r, ["Currency", "Lines", "Total Qty", "Total Amount", "Note"], tot_rows, number_cols={4})
    r += 1
    if data.warnings:
        ws.cell(row=r, column=1, value="Open points" if data.is_draft else "Notes").font = BOLD
        r += 1
        for w in data.warnings:
            ws.cell(row=r, column=1, value="• " + w).font = RED
            r += 1
    _autosize(ws, {1: 8, 2: 42, 3: 28, 4: 22, 5: 13, 6: 14, 7: 8, 8: 7, 9: 12, 10: 12, 11: 9, 12: 10, 13: 8})
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth = 1

    # ---------------- Packing List
    ws2 = wb.create_sheet("Packing List")
    r = _header_rows(ws2, data, "PACKING LIST")
    prow = []
    for p in data.packages:
        prow.append([p.package_no, p.kind, p.dimensions, _num(p.gross_weight_kg), _num(p.net_weight_kg),
                     "\n".join(f"{l.description} × {l.qty if l.qty is not None else '—'}" for l in p.lines) or "— no items assigned —", p.notes])
    if data.unassigned_lines:
        prow.append(["—", "Unassigned", "", None, None, "\n".join(f"{l.description} × {l.qty if l.qty is not None else '—'}" for l in data.unassigned_lines), ""])
    r = _table(ws2, r, ["Pkg No.", "Type", "Dimensions (cm)", "Gross Wt (kg)", "Net Wt (kg)", "Contents", "Notes"], prow, number_cols={4, 5})
    r += 1
    ws2.cell(row=r, column=1, value="Total Packages").font = BOLD
    ws2.cell(row=r, column=2, value=len(data.packages))
    r += 1
    ws2.cell(row=r, column=1, value="Total Gross Weight (kg)").font = BOLD
    ws2.cell(row=r, column=2, value=_num(data.total_gross_weight))
    r += 1
    ws2.cell(row=r, column=1, value="Total Quantity").font = BOLD
    ws2.cell(row=r, column=2, value=_num(data.total_qty))
    r += 2
    ws2.cell(row=r, column=1, value="Itemised contents").font = BOLD
    r += 1
    _table(ws2, r, ["No.", "Description of Goods", "Qty", "Unit", "Pkg", "Store", "Purchase Date"],
           [[l.no, l.description, _num(l.qty), l.unit, l.package_no, l.store, l.purchase_date] for l in data.lines])
    _autosize(ws2, {1: 10, 2: 40, 3: 18, 4: 14, 5: 12, 6: 50, 7: 20})

    # ---------------- Purchase details (every receipt line, including non-product lines)
    ws3 = wb.create_sheet("Purchase Details")
    rows3 = []
    for rc in data.receipts:
        rows3.append([rc["id"], rc.get("store_name") or rc.get("store_name_raw") or "", rc.get("purchase_date") or rc.get("purchase_date_raw") or "",
                      rc.get("receipt_number"), rc.get("currency"), _num_text(rc.get("subtotal")), _num_text(rc.get("tax")), _num_text(rc.get("total")),
                      rc.get("status"), rc.get("item_count"), rc.get("open_issues"), rc.get("first_image")])
    _table(ws3, 1, ["Receipt ID", "Store", "Purchase Date", "Receipt No.", "Currency", "Subtotal", "Tax", "Total", "Status",
                    "Product lines", "Open issues", "Image file"], rows3, number_cols={6, 7, 8})
    _autosize(ws3, {1: 10, 2: 28, 3: 14, 4: 16, 5: 9, 6: 12, 7: 10, 8: 12, 9: 11, 10: 12, 11: 11, 12: 40})

    # ---------------- Issues
    ws4 = wb.create_sheet("Issues")
    rows4 = [[i["id"], i.get("receipt_id"), i.get("store_name_raw"), i["kind"], i["message"], "resolved" if i["resolved"] else "open", i["created_at"]] for i in data.issues]
    _table(ws4, 1, ["ID", "Receipt", "Store", "Kind", "Message", "Status", "Created"], rows4)
    _autosize(ws4, {1: 6, 2: 9, 3: 22, 4: 18, 5: 80, 6: 10, 7: 20})

    wb.save(out_path)
    return out_path


def _num_text(v):
    from ..money import parse_decimal
    d = parse_decimal(v)
    return float(d) if d is not None else None
