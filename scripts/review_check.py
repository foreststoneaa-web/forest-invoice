#!/usr/bin/env python3
"""Summarise a forest-check-*.json package (exported from the iPhone app) for the final review.

Usage: python3 scripts/review_check.py forest-check-XX.json [out_dir]

Prints every receipt with its lines, compares line sums with the printed totals,
lists missing fields, and writes the embedded photos to out_dir so they can be
viewed next to the data. Produces a skeleton forest-fix.json in out_dir to edit.
"""
from __future__ import annotations

import base64
import json
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path


def dec(v):
    try:
        return Decimal(str(v).replace(",", "")) if v not in (None, "") else None
    except InvalidOperation:
        return None


def main() -> int:
    src = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else src.with_suffix("")
    out.mkdir(parents=True, exist_ok=True)
    pkg = json.loads(src.read_text(encoding="utf-8"))
    if pkg.get("app") != "forest-invoice-check":
        print("not a forest-invoice-check package")
        return 1
    sh = pkg["shipment"]
    print(f"== Shipment {sh['code']}  {sh.get('origin_country')}->{sh.get('destination_country')}  incoterm={sh.get('incoterm')} "
          f"confirmed={sh.get('incoterm_confirmed')}  exporter={sh.get('exporter_name') or '-'} / {sh.get('exporter_address') or '-'}")
    print(f"   importer: {pkg['importer'].get('name')} {pkg['importer'].get('address_lines')}")
    print(f"   packages: {[(p['package_no'], p.get('gross_weight_kg')) for p in pkg.get('packages', [])]}")
    grand = {}
    fix = {"app": "forest-invoice-fix", "shipment": {"id": sh["id"]}, "receipts": [], "items": [], "new_items": [], "delete_items": [], "resolve_issues": True}
    for r in pkg["receipts"]:
        print(f"\n-- receipt {r['id']}  store={r.get('store_name') or '?'} ({r.get('store_country') or '?'})  date={r.get('purchase_date') or r.get('purchase_date_raw') or '?'}  "
              f"cur={r.get('currency') or '?'}  subtotal={r.get('subtotal') or '-'} total={r.get('total') or '-'}  status={r.get('status')}  source={r.get('source')}")
        inc_sum = Decimal(0)
        for it in r["items"]:
            flag = []
            if it.get("include_in_invoice"):
                a = dec(it.get("amount"))
                if a is None:
                    flag.append("NO AMOUNT")
                else:
                    inc_sum += a
                if dec(it.get("qty")) is None:
                    flag.append("NO QTY")
                if not it.get("description_en"):
                    flag.append("NO EN")
            mark = "+" if it.get("include_in_invoice") else "-"
            cons = " [consolidated]" if it.get("is_consolidated") else (" [hidden->merged]" if it.get("consolidated_into") else "")
            print(f"   {mark} {it['id']}  {it.get('description_en') or it.get('description_raw')!r}  qty={it.get('qty') or '-'} {it.get('unit') or ''}  "
                  f"unit={it.get('unit_price') or '-'}  amount={it.get('amount') or '-'}  hs={it.get('hs_code') or '-'}{cons}  {' '.join(flag)}")
            if it.get("notes"):
                print(f"        note: {it['notes'][:160]}")
        tot = dec(r.get("total"))
        state = "OK" if tot is not None and abs(inc_sum - tot) < Decimal("0.011") else f"DIFF {inc_sum - tot if tot is not None else '?'}"
        print(f"   lines sum={inc_sum}  printed total={tot}  -> {state}")
        grand[r.get("currency") or "?"] = grand.get(r.get("currency") or "?", Decimal(0)) + inc_sum
        for i, ph in enumerate(r.get("photos", [])):
            path = out / f"{r['id']}_{ph.get('kind', 'photo')}_{i}.jpg"
            path.write_bytes(base64.b64decode(ph["jpeg_base64"]))
            print(f"   photo -> {path}")
    print(f"\n== totals by currency: { {k: str(v) for k, v in grand.items()} }")
    open_issues = [i for i in pkg.get("issues", []) if not i.get("resolved")]
    print(f"== open issues: {len(open_issues)}")
    for i in open_issues:
        print(f"   - {i.get('receipt_id')}: {i.get('message_ja') or i.get('message')}")
    fix_path = out / "forest-fix.json"
    fix_path.write_text(json.dumps(fix, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\nskeleton fix file: {fix_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
