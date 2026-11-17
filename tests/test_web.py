from tests.conftest import make_image


def test_full_flow_via_http(client):
    r = client.post("/shipments", data={"code": "US-202511-01", "origin_country": "US", "title": "LA"}, follow_redirects=False)
    assert r.status_code == 303
    sid = r.headers["location"].split("/")[2].split("?")[0]

    page = client.get(f"/shipments/{sid}")
    assert page.status_code == 200 and "領収書を追加" in page.text

    img = make_image()
    r = client.post(f"/shipments/{sid}/receipts", files=[("images", ("r.jpg", img, "image/jpeg"))], data={"extract": "1"},
                    headers={"Accept": "application/json"})
    assert r.status_code == 200, r.text
    rid = r.json()["receipt_id"]

    # duplicate upload rejected with 409
    r = client.post(f"/shipments/{sid}/receipts", files=[("images", ("r2.jpg", img, "image/jpeg"))], headers={"Accept": "application/json"})
    assert r.status_code == 409

    page = client.get(f"/receipts/{rid}")
    assert page.status_code == 200
    assert "TARGET" in page.text and "WOMENS KNIT SWEATER" in page.text

    # save edits through the form encoding used by the template
    form = {
        "store_name": "TARGET", "store_country": "US", "purchase_date": "2025-11-03", "currency": "USD",
        "receipt_number": "x", "subtotal": "47.97", "tax": "4.56", "total": "52.53", "notes": "",
        "action": "confirm",
    }
    items = client.get(f"/api/shipments/{sid}").json()["items"]
    for i, it in enumerate(items):
        form[f"items[{i}][id]"] = str(it["id"])
        form[f"items[{i}][description_raw]"] = it["description_raw"]
        form[f"items[{i}][description_en]"] = it["description_en"] or ""
        form[f"items[{i}][qty]"] = it["qty"] or "1"
        form[f"items[{i}][unit_price]"] = it["unit_price"] or ""
        form[f"items[{i}][amount]"] = it["amount"] or ""
        form[f"items[{i}][package_no]"] = "1"
        form[f"items[{i}][include_in_invoice]"] = "on"
    r = client.post(f"/receipts/{rid}", data=form, follow_redirects=False)
    assert r.status_code == 303

    data = client.get(f"/api/shipments/{sid}").json()
    assert data["receipts"][0]["status"] == "confirmed"
    assert all(i["confirmed"] for i in data["items"])

    r = client.post(f"/shipments/{sid}/documents", data={"doc_type": "commercial_invoice", "paper": "Letter"}, follow_redirects=False)
    assert r.status_code == 303
    docs = client.get(f"/api/shipments/{sid}").json()["documents"]
    assert len(docs) == 1
    pdf = client.get(f"/documents/{docs[0]['id']}/download")
    assert pdf.status_code == 200 and pdf.headers["content-type"] == "application/pdf"
    assert pdf.content.startswith(b"%PDF")

    img_resp = client.get(f"/receipts/{rid}/image/0")
    assert img_resp.status_code == 200

    assert client.get("/stores").status_code == 200
    assert client.get("/manifest.json").status_code == 200
    assert client.get("/health").json() == {"ok": True}


def test_login_required_when_password_set(env, monkeypatch):
    from app import config

    monkeypatch.setattr(config, "APP_PASSWORD", "secret")
    from fastapi.testclient import TestClient

    from app import main

    with TestClient(main.app) as c:
        r = c.get("/", follow_redirects=False)
        assert r.status_code == 303 and r.headers["location"].startswith("/login")
        r = c.post("/login", data={"password": "wrong", "next": "/"})
        assert "パスワードが違います" in r.text
        r = c.post("/login", data={"password": "secret", "next": "/"}, follow_redirects=False)
        assert r.status_code == 303
        assert c.get("/").status_code == 200
