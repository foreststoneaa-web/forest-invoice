from app.textparse import parse_receipt_text


def test_us_receipt_two_line_item_and_totals():
    r = parse_receipt_text("""TARGET
3535 S La Cienega Blvd
Los Angeles, CA 90016
11/03/2025 02:41 PM
WOMENS KNIT SWEATER 253-02-0123
2 @ 19.99        39.98
TRAVEL MUG 20OZ   7.99
BAG FEE          0.10
SUBTOTAL        47.97
TAX 9.5%         4.56
TOTAL           52.53
VISA            52.53
REC# 2-6358-0417-0032
""")
    assert r.store_name == "TARGET"
    assert r.receipt_number == "2-6358-0417-0032"
    assert (r.subtotal, r.tax, r.total) == ("47.97", "4.56", "52.53")
    products = [i for i in r.items if i.is_product]
    assert [(i.description, i.quantity, i.unit_price, i.amount) for i in products] == [
        ("WOMENS KNIT SWEATER 253-02-0123", "2", "19.99", "39.98"),
        ("TRAVEL MUG 20OZ", None, None, "7.99"),
    ]
    fee = next(i for i in r.items if i.description == "BAG FEE")
    assert fee.is_product is False
    assert not any("90016" in (i.amount or "") for i in r.items)  # zip code is not an amount


def test_thai_integer_amounts_and_buddhist_date():
    r = parse_receipt_text("ร้านผ้าไหมไทย\n15/11/68\nผ้าไหม x2  1,600\nกระเป๋าผ้า 4 x 200   800\nรวม 2400 บาท\nเงินสด 2500\n")
    assert r.currency == "THB" and r.total == "2400" and r.purchase_date is None and r.purchase_date_raw == "15/11/68"
    products = [i for i in r.items if i.is_product]
    assert [(i.description, i.quantity, i.unit_price, i.amount) for i in products] == [("ผ้าไหม", "2", None, "1,600"), ("กระเป๋าผ้า", "4", "200", "800")]
    assert products[0].description_en is None  # non-Latin text is not auto-translated


def test_chinese_receipt_iso_date_and_number():
    r = parse_receipt_text("义乌小商品 Yiwu Store\n2025-11-20\nNo. 20251120-0045\nLED灯串 10m   x5   75.00\n硅胶手机壳          120.00\n合计  195.00 CNY\n")
    assert r.purchase_date == "2025-11-20" and r.currency == "CNY" and r.total == "195.00"
    assert r.receipt_number == "20251120-0045"


def test_empty_text():
    r = parse_receipt_text("hello\nworld")
    assert r.is_receipt is False and r.items == []
