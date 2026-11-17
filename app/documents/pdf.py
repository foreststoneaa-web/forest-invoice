"""PDF rendering with reportlab. Paper: 'A4' or 'Letter'."""
from __future__ import annotations

from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import A4, letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table,
                                TableStyle)

from .invoice_data import InvoiceData, money, qty

import re
import unicodedata

from .. import config

FONT_DIR = Path(__file__).resolve().parent.parent / "fonts"
# Large optional fonts (downloaded with `python manage.py fetch-fonts`) live in the data folder.
SCRIPT_FONT_FILES = {
    "thai": ["NotoSansThai-Regular.ttf", "NotoSansThai[wdth,wght].ttf"],
    "cjk": ["NotoSansJP[wght].ttf", "NotoSansJP-Regular.ttf", "NotoSansSC[wght].ttf", "NotoSansSC-Regular.ttf", "NotoSansCJK-Regular.ttf"],
}
_FONTS_READY = False
_SCRIPT_FONTS: dict[str, str] = {}


def _font_dirs() -> list[Path]:
    return [FONT_DIR, config.DATA_DIR / "fonts"]


def _find_font(candidates: list[str]) -> Path | None:
    for name in candidates:
        for d in _font_dirs():
            p = d / name
            if p.exists():
                return p
    return None


def _register_fonts() -> tuple[str, str]:
    global _FONTS_READY
    regular, bold = "DejaVuSans", "DejaVuSans-Bold"
    if not _FONTS_READY:
        try:
            pdfmetrics.registerFont(TTFont(regular, str(FONT_DIR / "DejaVuSans.ttf")))
            pdfmetrics.registerFont(TTFont(bold, str(FONT_DIR / "DejaVuSans-Bold.ttf")))
            pdfmetrics.registerFontFamily(regular, normal=regular, bold=bold, italic=regular, boldItalic=bold)
        except Exception:
            regular, bold = "Helvetica", "Helvetica-Bold"
        for script, files in SCRIPT_FONT_FILES.items():
            path = _find_font(files)
            if path is None:
                continue
            name = f"Script-{script}"
            try:
                pdfmetrics.registerFont(TTFont(name, str(path)))
                _SCRIPT_FONTS[script] = name
            except Exception:
                pass
        _FONTS_READY = True
    return regular, bold


def script_fonts_available() -> dict[str, bool]:
    """Which non-Latin scripts the PDF can render. Used for checklist warnings."""
    _register_fonts()
    return {s: s in _SCRIPT_FONTS for s in SCRIPT_FONT_FILES}


def _script_of(ch: str) -> str:
    o = ord(ch)
    if 0x0E00 <= o <= 0x0E7F:
        return "thai"
    if (0x2E80 <= o <= 0x9FFF or 0xAC00 <= o <= 0xD7AF or 0xF900 <= o <= 0xFAFF or 0xFF00 <= o <= 0xFFEF
            or 0x20000 <= o <= 0x3134F):
        return "cjk"
    return "latin"


def text_scripts(s: str) -> set[str]:
    return {_script_of(ch) for ch in (s or "") if not ch.isspace()} - {"latin"}


def _wrap_scripts(escaped: str) -> str:
    """Wrap Thai/CJK runs in <font face=...> so reportlab picks a font that has the glyphs."""
    if not escaped or not _SCRIPT_FONTS:
        return escaped
    out, run, run_script = [], [], "latin"
    for ch in escaped:
        sc = _script_of(ch)
        if ch.isspace() or unicodedata.category(ch).startswith("P") and sc == "latin":
            sc = run_script  # punctuation/space stays with the current run
        if sc != run_script and run:
            out.append(_emit(run, run_script))
            run = []
        run_script = sc
        run.append(ch)
    if run:
        out.append(_emit(run, run_script))
    return "".join(out)


def _emit(run: list[str], script: str) -> str:
    text = "".join(run)
    font = _SCRIPT_FONTS.get(script)
    return f'<font face="{font}">{text}</font>' if font and script != "latin" else text


def _paper(name: str):
    return letter if (name or "").lower() in ("letter", "us letter", "us-letter") else A4


def _styles():
    reg, bold = _register_fonts()
    base = ParagraphStyle("base", fontName=reg, fontSize=8.5, leading=11)
    return {
        "base": base,
        "small": ParagraphStyle("small", parent=base, fontSize=7.5, leading=9.5, textColor=colors.HexColor("#444444")),
        "bold": ParagraphStyle("bold", parent=base, fontName=bold),
        "title": ParagraphStyle("title", parent=base, fontName=bold, fontSize=18, leading=22, alignment=TA_CENTER, spaceAfter=4),
        "h2": ParagraphStyle("h2", parent=base, fontName=bold, fontSize=10, leading=13, spaceBefore=6, spaceAfter=3),
        "right": ParagraphStyle("right", parent=base, alignment=TA_RIGHT),
        "cell": ParagraphStyle("cell", parent=base, fontSize=8, leading=10),
        "cellr": ParagraphStyle("cellr", parent=base, fontSize=8, leading=10, alignment=TA_RIGHT),
        "cellb": ParagraphStyle("cellb", parent=base, fontName=bold, fontSize=8, leading=10),
        "warn": ParagraphStyle("warn", parent=base, fontSize=7.5, leading=9.5, textColor=colors.HexColor("#8a1c1c")),
    }


def _esc(s) -> str:
    s = "" if s is None else str(s)
    _register_fonts()
    return _wrap_scripts(s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"))


def _page_decorator(data: InvoiceData, doc_title: str):
    reg, bold = _register_fonts()

    def draw(canvas, doc):
        canvas.saveState()
        w, h = doc.pagesize
        canvas.setFont(reg, 7.5)
        canvas.setFillColor(colors.HexColor("#555555"))
        canvas.drawString(doc.leftMargin, 10 * mm, f"{doc_title}  {data.invoice_no}  Rev.{data.version}  generated {data.generated_at}")
        canvas.drawRightString(w - doc.rightMargin, 10 * mm, f"Page {doc.page}")
        if data.is_draft:
            canvas.setFont(bold, 72)
            canvas.setFillColor(colors.Color(0.85, 0.1, 0.1, alpha=0.12))
            canvas.translate(w / 2, h / 2)
            canvas.rotate(35)
            canvas.drawCentredString(0, 0, "DRAFT")
        canvas.restoreState()

    return draw


def _party_block(title: str, party, st) -> list:
    out = [Paragraph(f"<b>{_esc(title)}</b>", st["cell"])]
    out.append(Paragraph(_esc(party.name) or "<font color='#8a1c1c'>— not set —</font>", st["cell"]))
    for line in party.address_lines:
        out.append(Paragraph(_esc(line), st["cell"]))
    if party.contact:
        out.append(Paragraph(f"Attn: {_esc(party.contact)}", st["cell"]))
    if party.phone:
        out.append(Paragraph(f"Tel: {_esc(party.phone)}", st["cell"]))
    if party.mobile:
        out.append(Paragraph(f"Mobile: {_esc(party.mobile)}", st["cell"]))
    if party.email:
        out.append(Paragraph(_esc(party.email), st["cell"]))
    return out


def _header(data: InvoiceData, title: str, st, avail_w: float) -> list:
    flow = [Paragraph(title, st["title"])]
    meta = [
        ["Invoice No.", data.invoice_no],
        ["Invoice Date", data.invoice_date],
        ["Shipment Ref.", data.shipment_code],
        ["Revision", f"Rev.{data.version}" + ("  (DRAFT)" if data.is_draft else "")],
    ]
    meta_t = Table([[Paragraph(f"<b>{_esc(k)}</b>", st["cell"]), Paragraph(_esc(v), st["cell"])] for k, v in meta],
                   colWidths=[avail_w * 0.18, avail_w * 0.3])
    meta_t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("BOTTOMPADDING", (0, 0), (-1, -1), 1), ("TOPPADDING", (0, 0), (-1, -1), 1)]))

    parties = Table(
        [[_party_block("SHIPPER / EXPORTER", data.shipper, st), _party_block("CONSIGNEE / IMPORTER", data.importer, st)]],
        colWidths=[avail_w * 0.5, avail_w * 0.5],
    )
    parties.setStyle(TableStyle([
        ("BOX", (0, 0), (-1, -1), 0.6, colors.black), ("INNERGRID", (0, 0), (-1, -1), 0.6, colors.black),
        ("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 5), ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    terms = [
        ("Country of Purchase / Export", data.origin_country),
        ("Country of Destination", data.destination_country),
        ("Shipping Method", data.shipping_method),
        ("Trade Terms (Incoterms)", data.incoterm),
        ("Duties & Taxes", data.duties_text),
        ("Carrier / Tracking", " / ".join(x for x in (data.carrier, data.tracking_no) if x)),
        ("Ship Date", data.ship_date),
    ]
    rows = []
    for i in range(0, len(terms), 2):
        pair = terms[i:i + 2]
        row = []
        for k, v in pair:
            row += [Paragraph(f"<b>{_esc(k)}</b>", st["cell"]), Paragraph(_esc(v) or "—", st["cell"])]
        while len(row) < 4:
            row += ["", ""]
        rows.append(row)
    terms_t = Table(rows, colWidths=[avail_w * 0.17, avail_w * 0.33, avail_w * 0.17, avail_w * 0.33])
    terms_t.setStyle(TableStyle([
        ("BOX", (0, 0), (-1, -1), 0.6, colors.black), ("INNERGRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#999999")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]))
    flow += [meta_t, Spacer(1, 4), parties, Spacer(1, 4), terms_t, Spacer(1, 6)]
    return flow


def _grid_style(header_bg="#e8e8e8") -> TableStyle:
    return TableStyle([
        ("BOX", (0, 0), (-1, -1), 0.6, colors.black), ("INNERGRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#999999")),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor(header_bg)), ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 2.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
    ])


def _footer(data: InvoiceData, st) -> list:
    flow = []
    if data.warnings:
        flow.append(Spacer(1, 6))
        flow.append(Paragraph("<b>Open points (document is a DRAFT until resolved):</b>" if data.is_draft else "<b>Notes for the operator:</b>", st["warn"]))
        for w in data.warnings:
            flow.append(Paragraph("• " + _esc(w), st["warn"]))
    flow.append(Spacer(1, 10))
    flow.append(Paragraph(
        "I hereby certify that the information on this document is true and correct and that the goods are as described. "
        "Values are the purchase prices shown on the original receipts, in the currency of purchase.", st["small"]))
    flow.append(Spacer(1, 16))
    sig = Table([[Paragraph("Signature: ________________________________", st["cell"]),
                  Paragraph(f"Name: {_esc(data.prepared_by)}<br/>{_esc(data.importer.name)}<br/>Date: {_esc(data.invoice_date)}", st["cell"])]],
                colWidths=["55%", "45%"])
    flow.append(sig)
    return flow


def render_commercial_invoice(data: InvoiceData, out_path: Path, paper: str = "A4") -> Path:
    st = _styles()
    doc = SimpleDocTemplate(str(out_path), pagesize=_paper(paper), leftMargin=14 * mm, rightMargin=14 * mm,
                            topMargin=12 * mm, bottomMargin=16 * mm, title=f"Commercial Invoice {data.invoice_no}",
                            author=data.importer.name)
    avail_w = doc.width
    flow = _header(data, "COMMERCIAL INVOICE", st, avail_w)

    head = ["No.", "Description of Goods", "Store / Receipt", "Qty", "Unit Price", "Amount", "Cur."]
    rows = [[Paragraph(f"<b>{h}</b>", st["cell"]) for h in head]]
    for l in data.lines:
        desc = _esc(l.description)
        if l.description_raw and l.description_raw != l.description:
            desc += f"<br/><font size='6.5' color='#666666'>{_esc(l.description_raw)}</font>"
        extra = []
        if l.hs_code:
            extra.append(f"HS {l.hs_code}")
        if l.origin_country:
            extra.append(f"Origin {l.origin_country}")
        if extra:
            desc += f"<br/><font size='6.5' color='#666666'>{_esc(' · '.join(extra))}</font>"
        src = _esc(l.store)
        if l.purchase_date:
            src += f"<br/><font size='6.5' color='#666666'>{_esc(l.purchase_date)}</font>"
        if l.receipt_number:
            src += f"<br/><font size='6.5' color='#666666'>#{_esc(l.receipt_number)}</font>"
        rows.append([
            Paragraph(str(l.no), st["cellr"]), Paragraph(desc, st["cell"]), Paragraph(src, st["cell"]),
            Paragraph(qty(l.qty) + (f" {_esc(l.unit)}" if l.unit else ""), st["cellr"]),
            Paragraph(money(l.unit_price, l.currency), st["cellr"]), Paragraph(money(l.amount, l.currency), st["cellr"]),
            Paragraph(_esc(l.currency), st["cell"]),
        ])
    if not data.lines:
        rows.append(["", Paragraph("No product lines.", st["cell"]), "", "", "", "", ""])
    widths = [avail_w * f for f in (0.065, 0.355, 0.20, 0.08, 0.12, 0.12, 0.06)]
    t = Table(rows, colWidths=widths, repeatRows=1)
    t.setStyle(_grid_style())
    flow.append(t)

    tot_rows = [[Paragraph("<b>Currency</b>", st["cell"]), Paragraph("<b>Lines</b>", st["cellr"]), Paragraph("<b>Total Qty</b>", st["cellr"]), Paragraph("<b>Total Amount</b>", st["cellr"])]]
    for tc in data.totals:
        amt = money(tc.amount, tc.currency) + (f" (+{tc.missing_amount} line(s) without amount)" if tc.missing_amount else "")
        tot_rows.append([Paragraph(_esc(tc.currency), st["cellb"]), Paragraph(str(tc.lines), st["cellr"]), Paragraph(qty(tc.qty), st["cellr"]), Paragraph(amt, st["cellr"])])
    tt = Table(tot_rows, colWidths=[avail_w * 0.15, avail_w * 0.1, avail_w * 0.15, avail_w * 0.3], hAlign="RIGHT")
    tt.setStyle(_grid_style("#f3f3f3"))
    flow += [Spacer(1, 4), KeepTogether([tt])]
    flow += _footer(data, st)
    doc.build(flow, onFirstPage=_page_decorator(data, "Commercial Invoice"), onLaterPages=_page_decorator(data, "Commercial Invoice"))
    return out_path


def render_packing_list(data: InvoiceData, out_path: Path, paper: str = "A4") -> Path:
    st = _styles()
    doc = SimpleDocTemplate(str(out_path), pagesize=_paper(paper), leftMargin=14 * mm, rightMargin=14 * mm,
                            topMargin=12 * mm, bottomMargin=16 * mm, title=f"Packing List {data.invoice_no}", author=data.importer.name)
    avail_w = doc.width
    flow = _header(data, "PACKING LIST", st, avail_w)

    head = ["Pkg No.", "Type", "Dimensions", "Gross Wt (kg)", "Net Wt (kg)", "Contents"]
    rows = [[Paragraph(f"<b>{h}</b>", st["cell"]) for h in head]]
    groups = list(data.packages)
    for p in groups:
        contents = "<br/>".join(f"{_esc(l.description)} × {qty(l.qty)}" for l in p.lines) or "<font color='#8a1c1c'>— no items assigned —</font>"
        rows.append([
            Paragraph(str(p.package_no), st["cellr"]), Paragraph(_esc(p.kind), st["cell"]), Paragraph(_esc(p.dimensions) or "—", st["cell"]),
            Paragraph(qty(p.gross_weight_kg), st["cellr"]), Paragraph(qty(p.net_weight_kg), st["cellr"]), Paragraph(contents, st["cell"]),
        ])
    if data.unassigned_lines:
        contents = "<br/>".join(f"{_esc(l.description)} × {qty(l.qty)}" for l in data.unassigned_lines)
        rows.append([Paragraph("—", st["cellr"]), Paragraph("<font color='#8a1c1c'>Unassigned</font>", st["cell"]), "", "", "", Paragraph(contents, st["cell"])])
    if len(rows) == 1:
        rows.append(["", Paragraph("No packages entered.", st["cell"]), "", "", "", ""])
    widths = [avail_w * f for f in (0.08, 0.10, 0.17, 0.11, 0.11, 0.43)]
    t = Table(rows, colWidths=widths, repeatRows=1)
    t.setStyle(_grid_style())
    flow.append(t)

    summary = [
        ("Total Packages", str(len(data.packages))),
        ("Total Gross Weight", (f"{data.total_gross_weight.normalize():f} kg" if data.total_gross_weight is not None else "—")),
        ("Total Quantity", qty(data.total_qty)),
    ]
    stt = Table([[Paragraph(f"<b>{_esc(k)}</b>", st["cell"]), Paragraph(_esc(v), st["cellr"])] for k, v in summary],
                colWidths=[avail_w * 0.25, avail_w * 0.2], hAlign="RIGHT")
    stt.setStyle(_grid_style("#f3f3f3"))
    flow += [Spacer(1, 4), stt]

    # itemised list for customs
    flow.append(Paragraph("Itemised contents", st["h2"]))
    head2 = ["No.", "Description of Goods", "Qty", "Pkg", "Store", "Date"]
    rows2 = [[Paragraph(f"<b>{h}</b>", st["cell"]) for h in head2]]
    for l in data.lines:
        rows2.append([
            Paragraph(str(l.no), st["cellr"]), Paragraph(_esc(l.description), st["cell"]),
            Paragraph(qty(l.qty) + (f" {_esc(l.unit)}" if l.unit else ""), st["cellr"]),
            Paragraph(str(l.package_no) if l.package_no is not None else "—", st["cellr"]),
            Paragraph(_esc(l.store), st["cell"]), Paragraph(_esc(l.purchase_date or ""), st["cell"]),
        ])
    t2 = Table(rows2, colWidths=[avail_w * f for f in (0.06, 0.44, 0.10, 0.07, 0.20, 0.13)], repeatRows=1)
    t2.setStyle(_grid_style())
    flow.append(t2)
    flow += _footer(data, st)
    doc.build(flow, onFirstPage=_page_decorator(data, "Packing List"), onLaterPages=_page_decorator(data, "Packing List"))
    return out_path
