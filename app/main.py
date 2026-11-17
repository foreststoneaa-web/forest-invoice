"""FastAPI application: mobile-first web UI (PWA) + JSON endpoints."""
from __future__ import annotations

import logging
import re
import sqlite3
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from . import auth, config, services
from .db import get_conn, init_db
from .documents import generate as docgen
from .extraction import ExtractionError
from .money import fmt, fmt_qty, parse_decimal
from .services import DuplicateImageError, NotFound, UploadedImage

log = logging.getLogger("forest")
BASE = Path(__file__).resolve().parent

from contextlib import asynccontextmanager


@asynccontextmanager
async def lifespan(_app: FastAPI):
    config.ensure_dirs()
    init_db()
    yield


app = FastAPI(title="FOREST.inc Invoice Manager", docs_url=None, redoc_url=None, lifespan=lifespan)
app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")
templates = Jinja2Templates(directory=BASE / "templates")
templates.env.filters["money"] = lambda v, cur=None: fmt(v, cur)
templates.env.filters["qty"] = lambda v: fmt_qty(v)
templates.env.globals["company"] = config.company
templates.env.globals["country_name"] = config.country_name
templates.env.globals["auth_enabled"] = auth.auth_enabled
templates.env.globals["DOC_TYPES"] = docgen.DOC_TYPES
templates.env.globals["extraction_available"] = config.extraction_available

Conn = Annotated[sqlite3.Connection, Depends(get_conn)]

PUBLIC_PATHS = ("/login", "/static/", "/manifest.json", "/sw.js", "/health")


@app.middleware("http")
async def require_login(request: Request, call_next):
    path = request.url.path
    if auth.auth_enabled() and not path.startswith(PUBLIC_PATHS):
        if not auth.check_token(request.cookies.get(auth.COOKIE)):
            if request.headers.get("accept", "").startswith("application/json") or path.startswith("/api/"):
                return JSONResponse({"error": "login required"}, status_code=401)
            return RedirectResponse(f"/login?next={path}", status_code=303)
    return await call_next(request)


@app.exception_handler(NotFound)
async def _not_found(request: Request, exc: NotFound):
    return templates.TemplateResponse(request, "error.html", {"message": "見つかりませんでした (not found)"}, status_code=404)


def render(request: Request, name: str, **ctx) -> HTMLResponse:
    ctx.setdefault("flash", request.query_params.get("msg"))
    ctx.setdefault("flash_kind", request.query_params.get("kind", "info"))
    return templates.TemplateResponse(request, name, ctx)


def redirect(url: str, msg: str | None = None, kind: str = "info") -> RedirectResponse:
    if msg:
        from urllib.parse import urlencode

        url += ("&" if "?" in url else "?") + urlencode({"msg": msg, "kind": kind})
    return RedirectResponse(url, status_code=303)


# ----------------------------------------------------------------------------- auth / pwa

@app.get("/health")
def health():
    return {"ok": True}


@app.get("/login", response_class=HTMLResponse)
def login_form(request: Request):
    if not auth.auth_enabled():
        return RedirectResponse("/", status_code=303)
    return render(request, "login.html", next=request.query_params.get("next", "/"))


@app.post("/login")
def login(request: Request, password: str = Form(""), next: str = Form("/")):
    if not auth.check_password(password):
        return render(request, "login.html", next=next, flash="パスワードが違います", flash_kind="error")
    resp = RedirectResponse(next if next.startswith("/") else "/", status_code=303)
    resp.set_cookie(auth.COOKIE, auth.make_token(), max_age=auth.MAX_AGE, httponly=True, samesite="lax")
    return resp


@app.post("/logout")
def logout():
    resp = RedirectResponse("/login", status_code=303)
    resp.delete_cookie(auth.COOKIE)
    return resp


@app.get("/manifest.json")
def manifest():
    return FileResponse(BASE / "static" / "manifest.json", media_type="application/manifest+json")


@app.get("/sw.js")
def service_worker():
    return FileResponse(BASE / "static" / "sw.js", media_type="application/javascript")


# ----------------------------------------------------------------------------- shipments

@app.get("/", response_class=HTMLResponse)
def index(request: Request, conn: Conn):
    return render(request, "index.html", shipments=services.list_shipments(conn))


@app.get("/shipments/new", response_class=HTMLResponse)
def shipment_new(request: Request, conn: Conn):
    countries = config.company().get("countries", {})
    return render(request, "shipment_new.html", countries=countries,
                  suggested={c: services.suggest_shipment_code(conn, c) for c in countries})


@app.post("/shipments")
def shipment_create(conn: Conn, code: str = Form(...), origin_country: str = Form(...), title: str = Form(""), notes: str = Form("")):
    try:
        sid = services.create_shipment(conn, code=code, origin_country=origin_country, title=title, notes=notes)
    except sqlite3.IntegrityError:
        return redirect("/shipments/new", f"案件コード {code} は既に使われています", "error")
    return redirect(f"/shipments/{sid}", "案件を作成しました。次に領収書を追加してください。")


@app.get("/shipments/{sid}", response_class=HTMLResponse)
def shipment_detail(request: Request, conn: Conn, sid: int):
    sh = services.get_shipment(conn, sid)
    items = services.shipment_items(conn, sid)
    return render(
        request, "shipment_detail.html", s=dict(sh), receipts=services.list_receipts(conn, sid),
        totals=services.totals_by_currency(items), item_count=len(items),
        checklist=services.shipment_checklist(conn, sh), issues=services.list_issues(conn, sid),
        packages=services.list_packages(conn, sid), documents=services.list_documents(conn, sid),
        unassigned=sum(1 for i in items if i["package_no"] is None),
    )


@app.get("/shipments/{sid}/edit", response_class=HTMLResponse)
def shipment_edit_form(request: Request, conn: Conn, sid: int):
    sh = services.get_shipment(conn, sid)
    comp = config.company()
    return render(request, "shipment_edit.html", s=dict(sh), countries=comp.get("countries", {}), incoterms=comp.get("incoterms", []))


@app.post("/shipments/{sid}/edit")
async def shipment_edit(request: Request, conn: Conn, sid: int):
    form = await request.form()
    data = {k: form.get(k, "") for k in services.SHIPMENT_FIELDS}
    data["incoterm_confirmed"] = form.get("incoterm_confirmed") == "on" and bool(data.get("incoterm"))
    services.update_shipment(conn, sid, data)
    return redirect(f"/shipments/{sid}", "案件情報を保存しました")


@app.post("/shipments/{sid}/delete")
def shipment_delete(conn: Conn, sid: int, confirm: str = Form("")):
    if confirm != "DELETE":
        return redirect(f"/shipments/{sid}", "削除するには DELETE と入力してください", "error")
    for r in services.list_receipts(conn, sid):
        services.delete_receipt(conn, r["id"])
    services.delete_shipment(conn, sid)
    return redirect("/", "案件を削除しました")


# ----------------------------------------------------------------------------- receipts

@app.get("/shipments/{sid}/receipts/new", response_class=HTMLResponse)
def receipt_upload_form(request: Request, conn: Conn, sid: int):
    sh = services.get_shipment(conn, sid)
    return render(request, "receipt_upload.html", s=dict(sh))


def _read_uploads(files: list[UploadFile]) -> list[UploadedImage]:
    out = []
    for f in files:
        if not f.filename and not f.size:
            continue
        data = f.file.read()
        if not data:
            continue
        if len(data) > config.MAX_UPLOAD_BYTES:
            raise HTTPException(413, f"{f.filename}: file too large")
        mime = (f.content_type or "application/octet-stream").lower()
        if mime == "application/octet-stream" and f.filename and f.filename.lower().endswith((".heic", ".heif")):
            mime = "image/heic"
        if mime not in config.ALLOWED_IMAGE_TYPES:
            raise HTTPException(415, f"{f.filename}: unsupported image type {mime}")
        out.append(UploadedImage(data=data, mime=mime, filename=f.filename))
    return out


@app.post("/shipments/{sid}/receipts")
def receipt_upload(request: Request, conn: Conn, sid: int, images: list[UploadFile] = File(...), extract: str = Form("1")):
    wants_json = "application/json" in request.headers.get("accept", "")
    try:
        uploads = _read_uploads(images)
        if not uploads:
            raise HTTPException(400, "画像が選択されていません")
        rid = services.create_receipt(conn, sid, uploads)
    except DuplicateImageError as e:
        msg = f"この画像は既に登録されています (領収書 #{e.receipt_id})。重複登録を防ぐため取り込みませんでした。"
        if wants_json:
            return JSONResponse({"error": msg, "receipt_id": e.receipt_id}, status_code=409)
        return redirect(f"/receipts/{e.receipt_id}" if e.receipt_id > 0 else f"/shipments/{sid}", msg, "error")
    except HTTPException as e:
        if wants_json:
            return JSONResponse({"error": e.detail}, status_code=e.status_code)
        return redirect(f"/shipments/{sid}/receipts/new", str(e.detail), "error")

    msg, kind = "領収書を登録しました。内容を確認してください。", "info"
    if extract == "1" and not config.extraction_available():
        msg = "領収書の写真を保存しました。写真の文字をコピーして貼り付けるか、明細を手入力してください。"
    elif extract == "1":
        try:
            services.run_extraction(conn, rid)
        except ExtractionError as e:
            msg, kind = f"読み取りに失敗しました: {e}  画像を確認して再読み取りするか、手入力してください。", "error"
    if wants_json:
        return {"receipt_id": rid, "redirect": f"/receipts/{rid}", "message": msg, "kind": kind}
    return redirect(f"/receipts/{rid}", msg, kind)


@app.get("/receipts/{rid}", response_class=HTMLResponse)
def receipt_detail(request: Request, conn: Conn, rid: int):
    r = services.get_receipt(conn, rid)
    sh = services.get_shipment(conn, r["shipment_id"])
    comp = config.company()
    return render(
        request, "receipt_detail.html", r=dict(r), s=dict(sh), items=services.list_items(conn, rid),
        images=[dict(i) for i in services.receipt_images(conn, rid)],
        issues=[i for i in services.list_issues(conn, r["shipment_id"], include_resolved=True) if i["receipt_id"] == rid],
        countries=comp.get("countries", {}), packages=services.list_packages(conn, r["shipment_id"]),
        shipments=services.list_shipments(conn),
        default_currency=config.default_currency(sh["origin_country"]),
    )


_ITEM_RE = re.compile(r"^items\[(\d+)\]\[(\w+)\]$")


def _parse_items(form) -> list[dict]:
    items: dict[int, dict] = {}
    for key, value in form.multi_items():
        m = _ITEM_RE.match(key)
        if not m:
            continue
        idx, field = int(m.group(1)), m.group(2)
        items.setdefault(idx, {})[field] = value
    out = []
    for idx in sorted(items):
        it = items[idx]
        rid = it.get("id")
        out.append({
            "id": int(rid) if rid and rid.isdigit() else None,
            "description_raw": it.get("description_raw", ""),
            "description_en": it.get("description_en", ""),
            "qty": it.get("qty", ""), "unit": it.get("unit", ""),
            "unit_price": it.get("unit_price", ""), "amount": it.get("amount", ""),
            "hs_code": it.get("hs_code", ""), "origin_country": it.get("origin_country", ""),
            "package_no": it.get("package_no", ""),
            "include_in_invoice": it.get("include_in_invoice") == "on",
            "confirmed": it.get("confirmed") == "on",
            "delete": it.get("delete") == "on",
            "notes": it.get("notes", ""),
        })
    return out


@app.post("/receipts/{rid}")
async def receipt_save(request: Request, conn: Conn, rid: int):
    form = await request.form()
    action = form.get("action", "save")
    data = {k: form.get(k, "") for k in services.RECEIPT_FIELDS}
    data["store_name"] = form.get("store_name", "")
    data["store_country"] = form.get("store_country", "")
    items = _parse_items(form)
    services.update_receipt(conn, rid, data, items, confirm=(action == "confirm"))
    r = services.get_receipt(conn, rid)
    if action == "confirm":
        return redirect(f"/shipments/{r['shipment_id']}", "領収書を確認済みにしました")
    return redirect(f"/receipts/{rid}", "保存しました")


@app.post("/receipts/{rid}/reextract")
def receipt_reextract(conn: Conn, rid: int):
    try:
        services.run_extraction(conn, rid)
        return redirect(f"/receipts/{rid}", "再読み取りしました。内容を確認してください。")
    except ExtractionError as e:
        return redirect(f"/receipts/{rid}", f"読み取りに失敗しました: {e}", "error")


@app.post("/receipts/{rid}/parse-text")
def receipt_parse_text(conn: Conn, rid: int, text: str = Form("")):
    services.get_receipt(conn, rid)
    if not text.strip():
        return redirect(f"/receipts/{rid}", "貼り付けるテキストが空です", "error")
    ex = services.import_receipt_text(conn, rid, text)
    n = sum(1 for i in ex.items if i.is_product)
    if n == 0:
        return redirect(f"/receipts/{rid}", "金額付きの行が見つかりませんでした。明細を手入力してください。", "error")
    return redirect(f"/receipts/{rid}", f"テキストから {n} 行の明細を作成しました。原本と照合してください。")


@app.post("/receipts/{rid}/images")
def receipt_add_images(conn: Conn, rid: int, images: list[UploadFile] = File(...)):
    r = services.get_receipt(conn, rid)
    uploads = _read_uploads(images)
    if not uploads:
        return redirect(f"/receipts/{rid}", "画像が選択されていません", "error")
    folder = config.UPLOAD_DIR / f"shipment_{r['shipment_id']}"
    folder.mkdir(parents=True, exist_ok=True)
    existing = services.receipt_images(conn, rid)
    pos = len(existing)
    for img in uploads:
        d = services.sha256_hex(img.data)
        if services.find_image_by_hash(conn, d):
            return redirect(f"/receipts/{rid}", "この画像は既に登録されています", "error")
        path = folder / f"receipt_{rid}_{pos}{services._ext_for(img.mime, img.filename)}"
        path.write_bytes(img.data)
        conn.execute(
            "INSERT INTO receipt_images (receipt_id, position, path, sha256, mime, original_filename) VALUES (?, ?, ?, ?, ?, ?)",
            (rid, pos, str(path.relative_to(config.DATA_DIR)), d, img.mime, img.filename),
        )
        pos += 1
    return redirect(f"/receipts/{rid}", "画像を追加しました。必要なら再読み取りしてください。")


@app.post("/receipts/{rid}/move")
def receipt_move(conn: Conn, rid: int, shipment_id: int = Form(...)):
    services.move_receipt(conn, rid, shipment_id)
    return redirect(f"/receipts/{rid}", "別の案件に移動しました")


@app.post("/receipts/{rid}/delete")
def receipt_delete(conn: Conn, rid: int):
    r = services.get_receipt(conn, rid)
    services.delete_receipt(conn, rid)
    return redirect(f"/shipments/{r['shipment_id']}", "領収書を削除しました")


@app.get("/receipts/{rid}/image/{pos}")
def receipt_image(conn: Conn, rid: int, pos: int):
    imgs = services.receipt_images(conn, rid)
    if pos < 0 or pos >= len(imgs):
        raise HTTPException(404)
    row = imgs[pos]
    path = services.image_abs_path(row)
    if not path.exists():
        raise HTTPException(404)
    mime = row["mime"]
    if mime in ("image/heic", "image/heif"):
        # Safari can show HEIC, but other browsers cannot: serve a JPEG rendition
        from .extraction import prepare_image

        data, mime = prepare_image(path.read_bytes())
        from fastapi.responses import Response

        return Response(content=data, media_type=mime)
    return FileResponse(path, media_type=mime)


# ----------------------------------------------------------------------------- issues

@app.post("/issues/{iid}/resolve")
def issue_resolve(conn: Conn, iid: int, back: str = Form("/"), undo: str = Form("")):
    services.resolve_issue(conn, iid, resolved=(undo != "1"))
    return redirect(back if back.startswith("/") else "/")


# ----------------------------------------------------------------------------- packages

@app.post("/shipments/{sid}/packages")
async def package_save(request: Request, conn: Conn, sid: int):
    form = await request.form()
    if not form.get("package_no"):
        return redirect(f"/shipments/{sid}", "箱番号を入力してください", "error")
    services.upsert_package(conn, sid, dict(form))
    return redirect(f"/shipments/{sid}#packages", "梱包情報を保存しました")


@app.post("/packages/{pid}/delete")
def package_delete(conn: Conn, pid: int, sid: int = Form(...)):
    services.delete_package(conn, pid)
    return redirect(f"/shipments/{sid}#packages", "梱包を削除しました")


# ----------------------------------------------------------------------------- documents

@app.post("/shipments/{sid}/documents")
def document_generate(conn: Conn, sid: int, doc_type: str = Form(...), paper: str = Form("A4")):
    services.get_shipment(conn, sid)
    try:
        result = docgen.generate(conn, sid, doc_type, paper)
    except ValueError as e:
        return redirect(f"/shipments/{sid}", str(e), "error")
    label = docgen.DOC_TYPES[doc_type]
    draft = " ※未確認事項があるため DRAFT 表示です" if result["is_draft"] else ""
    return redirect(f"/shipments/{sid}#documents", f"{label} Rev.{result['version']} を作成しました。{draft}")


@app.get("/documents/{did}/download")
def document_download(conn: Conn, did: int, inline: int = 1):
    d = services.get_document(conn, did)
    path = config.DATA_DIR / d["path"]
    if not path.exists():
        raise HTTPException(404, "file missing")
    media = "application/pdf" if path.suffix == ".pdf" else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    headers = {"Content-Disposition": f'{"inline" if inline and path.suffix == ".pdf" else "attachment"}; filename="{path.name}"'}
    return FileResponse(path, media_type=media, headers=headers)


# ----------------------------------------------------------------------------- stores

@app.get("/stores", response_class=HTMLResponse)
def stores(request: Request, conn: Conn):
    return render(request, "stores.html", stores=services.list_stores(conn), countries=config.company().get("countries", {}))


@app.post("/stores/{stid}")
def store_save(conn: Conn, stid: int, name: str = Form(...), country: str = Form(""), address: str = Form(""), notes: str = Form("")):
    try:
        services.update_store(conn, stid, name=name, country=country, address=address, notes=notes)
    except sqlite3.IntegrityError:
        return redirect("/stores", "同名・同国の店舗が既にあります", "error")
    return redirect("/stores", "店舗を保存しました")


# ----------------------------------------------------------------------------- JSON API (for scripts / future native app)

@app.get("/api/shipments")
def api_shipments(conn: Conn):
    return services.list_shipments(conn)


@app.get("/api/shipments/{sid}")
def api_shipment(conn: Conn, sid: int):
    sh = services.get_shipment(conn, sid)
    items = services.shipment_items(conn, sid)
    return {
        "shipment": dict(sh), "receipts": services.list_receipts(conn, sid), "items": items,
        "totals": {k: {kk: (str(vv) if not isinstance(vv, int) else vv) for kk, vv in v.items()} for k, v in services.totals_by_currency(items).items()},
        "checklist": [c.__dict__ for c in services.shipment_checklist(conn, sh)],
        "issues": services.list_issues(conn, sid), "packages": services.list_packages(conn, sid),
        "documents": services.list_documents(conn, sid),
    }
