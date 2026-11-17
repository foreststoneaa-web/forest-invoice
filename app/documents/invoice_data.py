"""Assemble everything the document renderers need from the database.

The same InvoiceData feeds the PDF and the Excel output so that both always
agree. Nothing here invents data: blanks stay blank and are reported in
`warnings`, which makes the document a DRAFT.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

from .. import config, services
from ..money import fmt, fmt_qty, parse_decimal


@dataclass
class InvoiceLine:
    no: int
    description: str
    description_raw: str
    qty: Decimal | None
    unit: str | None
    unit_price: Decimal | None
    amount: Decimal | None
    currency: str
    store: str
    purchase_date: str | None
    receipt_id: int
    receipt_number: str | None
    package_no: int | None
    hs_code: str | None
    origin_country: str | None
    confirmed: bool


@dataclass
class CurrencyTotal:
    currency: str
    lines: int
    qty: Decimal
    amount: Decimal
    missing_amount: int


@dataclass
class PackageInfo:
    package_no: int
    kind: str
    length_cm: Decimal | None
    width_cm: Decimal | None
    height_cm: Decimal | None
    gross_weight_kg: Decimal | None
    net_weight_kg: Decimal | None
    notes: str | None
    lines: list[InvoiceLine] = field(default_factory=list)

    @property
    def dimensions(self) -> str:
        parts = [self.length_cm, self.width_cm, self.height_cm]
        if any(p is None for p in parts):
            return ""
        return " x ".join(f"{p.normalize():f}" for p in parts) + " cm"


@dataclass
class Party:
    name: str
    address_lines: list[str]
    contact: str
    phone: str = ""
    email: str = ""
    mobile: str = ""


@dataclass
class InvoiceData:
    shipment_code: str
    invoice_no: str
    invoice_date: str
    version: int
    is_draft: bool
    warnings: list[str]
    shipper: Party
    importer: Party
    origin_country: str
    destination_country: str
    shipping_method: str
    incoterm: str
    duties_text: str
    carrier: str
    tracking_no: str
    ship_date: str
    lines: list[InvoiceLine]
    totals: list[CurrencyTotal]
    packages: list[PackageInfo]
    unassigned_lines: list[InvoiceLine]
    receipts: list[dict]
    issues: list[dict]
    notes: str
    prepared_by: str
    generated_at: str

    @property
    def total_gross_weight(self) -> Decimal | None:
        ws = [p.gross_weight_kg for p in self.packages]
        if not ws or any(w is None for w in ws):
            return None
        return sum(ws, Decimal("0"))

    @property
    def total_qty(self) -> Decimal:
        return sum((l.qty for l in self.lines if l.qty is not None), Decimal("0"))


def build(conn, shipment_id: int, version: int) -> InvoiceData:
    sh = services.get_shipment(conn, shipment_id)
    comp = config.company()
    imp = comp.get("importer", {})
    checks = services.shipment_checklist(conn, sh)
    warnings = [c.message for c in checks]
    is_draft = any(c.level == "error" for c in checks)
    _font_warnings(conn, shipment_id, warnings)

    rows = services.shipment_items(conn, shipment_id)
    lines: list[InvoiceLine] = []
    for i, r in enumerate(rows, start=1):
        lines.append(
            InvoiceLine(
                no=i,
                description=r["description_en"] or r["description_raw"],
                description_raw=r["description_raw"],
                qty=parse_decimal(r["qty"]),
                unit=r["unit"],
                unit_price=parse_decimal(r["unit_price"]),
                amount=parse_decimal(r["amount"]),
                currency=r["currency"] or "?",
                store=r["store_name"] or "",
                purchase_date=r["purchase_date"],
                receipt_id=int(r["receipt_id"]),
                receipt_number=r["receipt_number"],
                package_no=r["package_no"],
                hs_code=r["hs_code"],
                origin_country=r["origin_country"],
                confirmed=bool(r["confirmed"]),
            )
        )

    totals_map = services.totals_by_currency(rows)
    totals = [
        CurrencyTotal(cur, b["lines"], b["qty"], b["amount"], b["missing_amount"])
        for cur, b in sorted(totals_map.items())
    ]

    packages = [
        PackageInfo(
            package_no=int(p["package_no"]), kind=p["kind"],
            length_cm=parse_decimal(p["length_cm"]), width_cm=parse_decimal(p["width_cm"]), height_cm=parse_decimal(p["height_cm"]),
            gross_weight_kg=parse_decimal(p["gross_weight_kg"]), net_weight_kg=parse_decimal(p["net_weight_kg"]), notes=p["notes"],
        )
        for p in services.list_packages(conn, shipment_id)
    ]
    by_no = {p.package_no: p for p in packages}
    unassigned: list[InvoiceLine] = []
    for l in lines:
        if l.package_no is not None and l.package_no in by_no:
            by_no[l.package_no].lines.append(l)
        elif l.package_no is not None:
            # package number used on an item but not described: create a shell so it still appears
            shell = PackageInfo(l.package_no, "Carton", None, None, None, None, None, None, [l])
            by_no[l.package_no] = shell
            packages.append(shell)
            packages.sort(key=lambda p: p.package_no)
        else:
            unassigned.append(l)

    exporter_lines = [x.strip() for x in (sh["exporter_address"] or "").splitlines() if x.strip()]
    shipper = Party(sh["exporter_name"] or "", exporter_lines, sh["exporter_contact"] or "")
    importer = Party(
        imp.get("name", "FOREST.inc"), list(imp.get("address_lines", [])),
        imp.get("contact_person", ""), imp.get("phone", ""), imp.get("email", ""), imp.get("mobile", ""),
    )
    duties = comp.get("defaults", {}).get("duties_and_taxes", "")
    invoice_no = sh["invoice_no"] or sh["code"]
    return InvoiceData(
        shipment_code=sh["code"],
        invoice_no=invoice_no,
        invoice_date=sh["invoice_date"] or date.today().isoformat(),
        version=version,
        is_draft=is_draft,
        warnings=warnings,
        shipper=shipper,
        importer=importer,
        origin_country=config.country_name(sh["origin_country"]),
        destination_country=config.country_name(sh["destination_country"]),
        shipping_method=sh["shipping_method"] or "",
        incoterm=(sh["incoterm"] if sh["incoterm_confirmed"] and sh["incoterm"] else "TO BE CONFIRMED"),
        duties_text=duties,
        carrier=sh["carrier"] or "",
        tracking_no=sh["tracking_no"] or "",
        ship_date=sh["ship_date"] or "",
        lines=lines,
        totals=totals,
        packages=packages,
        unassigned_lines=unassigned,
        receipts=services.list_receipts(conn, shipment_id),
        issues=services.list_issues(conn, shipment_id, include_resolved=True),
        notes=sh["notes"] or "",
        prepared_by=imp.get("contact_person", ""),
        generated_at=date.today().isoformat(),
    )


def money(v: Decimal | None, currency: str) -> str:
    return fmt(v, currency, blank="—")


def qty(v: Decimal | None) -> str:
    return fmt_qty(v, blank="—")


def _font_warnings(conn, shipment_id: int, warnings: list[str]) -> None:
    """Warn (not block) when original-language text cannot be rendered in the PDF."""
    from .pdf import script_fonts_available, text_scripts

    needed: set[str] = set()
    for r in services.shipment_items(conn, shipment_id):
        needed |= text_scripts(r["description_raw"] or "") | text_scripts(r["store_name"] or "")
    avail = script_fonts_available()
    for sc in sorted(needed):
        if not avail.get(sc):
            warnings.append(
                f"Original text in {'Thai' if sc == 'thai' else 'Chinese/Japanese'} cannot be rendered in the PDF "
                "(font missing). Run: python manage.py fetch-fonts. English descriptions are unaffected."
            )
