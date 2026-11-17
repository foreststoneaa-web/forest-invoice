#!/usr/bin/env python3
"""Command-line helpers (run from the project folder).

  python manage.py init-db
  python manage.py add-shipment US-202511-01 US --title "LA trip"
  python manage.py add-receipt <shipment_id> photo1.jpg [photo2.jpg ...]
  python manage.py docs <shipment_id> [commercial_invoice|packing_list|excel] [A4|Letter]
  python manage.py list
  python manage.py fetch-fonts      # download Japanese/Chinese fonts for the PDF output (one time)
"""
from __future__ import annotations

import argparse
import mimetypes
import sys
from pathlib import Path

from app import config, services
from app.db import connect, init_db
from app.documents import generate
from app.extraction import ExtractionError
from app.services import DuplicateImageError, UploadedImage


FONT_URLS = {
    "NotoSansJP[wght].ttf": "https://raw.githubusercontent.com/google/fonts/main/ofl/notosansjp/NotoSansJP%5Bwght%5D.ttf",
    "NotoSansSC[wght].ttf": "https://raw.githubusercontent.com/google/fonts/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf",
}


def fetch_fonts() -> int:
    """Download the large CJK fonts (SIL OFL) into <data dir>/fonts for the PDF renderer."""
    import urllib.request

    target = config.DATA_DIR / "fonts"
    target.mkdir(parents=True, exist_ok=True)
    rc = 0
    for name, url in FONT_URLS.items():
        dest = target / name
        if dest.exists() and dest.stat().st_size > 1_000_000:
            print(f"already present: {dest}")
            continue
        print(f"downloading {name} ...")
        try:
            tmp = dest.with_suffix(".part")
            urllib.request.urlretrieve(url, tmp)
            if tmp.stat().st_size < 1_000_000:
                raise OSError("download too small; probably an error page")
            tmp.replace(dest)
            print(f"  saved {dest} ({dest.stat().st_size // 1024} KB)")
        except Exception as e:
            print(f"  failed: {e}")
            rc = 1
    return rc


def main(argv=None) -> int:
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("init-db")
    sub.add_parser("list")
    sub.add_parser("fetch-fonts")
    a = sub.add_parser("add-shipment"); a.add_argument("code"); a.add_argument("origin_country"); a.add_argument("--title", default="")
    r = sub.add_parser("add-receipt"); r.add_argument("shipment_id", type=int); r.add_argument("images", nargs="+"); r.add_argument("--no-extract", action="store_true")
    d = sub.add_parser("docs"); d.add_argument("shipment_id", type=int); d.add_argument("doc_type", nargs="?", default="commercial_invoice"); d.add_argument("paper", nargs="?", default="A4")
    args = p.parse_args(argv)

    config.ensure_dirs()
    init_db()
    conn = connect()
    try:
        if args.cmd == "fetch-fonts":
            return fetch_fonts()
        if args.cmd == "init-db":
            print(f"database ready at {config.DB_PATH}")
        elif args.cmd == "list":
            for s in services.list_shipments(conn):
                print(f"[{s['id']}] {s['code']} {s['origin_country']}→{s['destination_country']} {s['status']} receipts={s['receipt_count']} open_issues={s['open_issues']}")
        elif args.cmd == "add-shipment":
            sid = services.create_shipment(conn, code=args.code, origin_country=args.origin_country, title=args.title)
            print(f"created shipment id={sid}")
        elif args.cmd == "add-receipt":
            uploads = []
            for path in args.images:
                pth = Path(path)
                mime = mimetypes.guess_type(pth.name)[0] or "image/jpeg"
                uploads.append(UploadedImage(pth.read_bytes(), mime, pth.name))
            try:
                rid = services.create_receipt(conn, args.shipment_id, uploads)
            except DuplicateImageError as e:
                print(f"duplicate image: already registered on receipt #{e.receipt_id}")
                return 1
            print(f"receipt id={rid}")
            if not args.no_extract:
                try:
                    ex = services.run_extraction(conn, rid)
                    print(f"store={ex.store_name} date={ex.purchase_date} total={ex.total} {ex.currency} items={len(ex.items)}")
                    for u in ex.unclear_points:
                        print(f"  ! {u}")
                except ExtractionError as e:
                    print(f"extraction failed: {e}")
                    return 1
        elif args.cmd == "docs":
            res = generate.generate(conn, args.shipment_id, args.doc_type, args.paper)
            print(f"{res['doc_type']} Rev.{res['version']} {'DRAFT ' if res['is_draft'] else ''}-> {res['path']}")
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
