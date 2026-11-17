# システム構成

この文書は PC/サーバー版 (`app/`) の構成です。iPhone 単体版 (`pwa/`) は [iphone-standalone.md](iphone-standalone.md) の「仕組み」を参照してください。両者はデータ項目・テキスト振り分け規則・書類レイアウトを揃えています。

## 全体像

```
┌───────────── iPhone / PC ブラウザ ─────────────┐
│ Safari (PWA: ホーム画面アプリ)                   │
│  ・案件一覧 / 案件詳細 / 領収書アップロード・確認  │
│  ・PDF 表示 → AirPrint、Excel ダウンロード        │
└────────────────────┬──────────────────────────┘
                     │ HTTP(S)  (APP_PASSWORD + 署名付き Cookie)
┌────────────────────▼──────────────────────────┐
│ FastAPI (app/main.py)                          │
│  routes ─ templates (Jinja2, 日本語 UI)         │
│  services.py ─ 業務ロジック・整合性チェック       │
│  extraction.py ─ Claude API 画像読み取り         │
│  documents/ ─ PDF (reportlab) / Excel (openpyxl) │
└───────┬──────────────────────┬─────────────────┘
        │                      │
   SQLite (data/)         Claude API (claude-opus-5-5)
   uploads/ 画像           structured outputs (JSON schema)
   documents/ 生成書類
```

- 1 プロセス・1 ファイル DB (SQLite, WAL) で、PC・Docker・小規模 VPS のどこでも同じ構成で動きます。
- データはすべて `FOREST_DATA_DIR` (既定 `./data`) 配下。バックアップはこのフォルダをコピーするだけです。

## データモデル (app/schema.sql)

| テーブル | 役割 |
|----------|------|
| `shipments` | 発送案件。仕入れ国・仕向国 (JP)・発送方法・Incoterms と確認フラグ・発送者・運送会社・インボイス番号 |
| `stores` | 店舗マスタ (正規化名 + 国でユニーク)。領収書から自動登録、画面で名寄せ |
| `receipts` | 領収書 1 枚。店舗・日付 (正規化と印字原文)・通貨・小計/税/合計・状態・読み取り JSON 全体 |
| `receipt_images` | 領収書の画像 (複数可)。SHA-256 をユニークにして同一画像の二重登録を拒否 |
| `line_items` | 明細行。原文 `description_raw` / 英語 `description_en` / 数量・単価・金額 (TEXT で Decimal 保持) / 箱番号 / インボイス対象 / 確認済み |
| `issues` | 未確認事項。読み取り時に自動生成 (未印字・曖昧・合計不一致・重複疑い)。解決で消し込み |
| `packages` | 梱包 (箱番号・寸法・総/正味重量) |
| `documents` | 生成書類の版 (種別・版番号・用紙・DRAFT か・ファイルパス) |

金額は浮動小数を避けるため TEXT に保存し、Python 側で `Decimal` として扱います (`app/money.py`)。

## 明細の作り方 (2 経路)

### A. テキスト貼り付け (app/textparse.py、無料・既定)

iPhone の写真アプリのテキスト認識でコピーした文字列を受け取り、行ごとに振り分けます。

- 行末の金額トークン (小数 2 桁) を金額とし、残りを品名にします。本文に小数の金額が 1 つも無いとき (タイ・中国・日本の整数表記) だけ整数も金額として扱います (郵便番号・商品コードの誤検出防止)。
- `2 @ 19.99`、`x2`、行頭の `4 ` などの数量表記があれば数量・単価に分けます。品名だけの行の直後に金額だけの行が来た場合は 1 明細にまとめます。
- TOTAL / SUBTOTAL / TAX (英・日・中・タイ語) は領収書の合計欄へ。支払い・釣銭・カード・お礼の行は捨てます。手数料・値引き行は残して「インボイス対象外」にします。
- 日付は `YYYY-MM-DD` 形式のときだけ変換し、`11/03/2025` や仏暦 `15/11/68` は原文のまま残して未確認事項にします。通貨は `THB`・`฿`・`CNY` など明示があるときだけ。`$` だけでは決めません。
- 変換後の全行は「未確認」で、担当者が原本と照合します。

### B. Claude API による画像読み取り (app/extraction.py、任意・従量課金)

1. 画像を EXIF 回転補正 → JPEG 化 → 長辺 1568px・4MB 以内に正規化 (HEIC も可)。
2. `client.beta.messages.create` に画像 + システムプロンプトを送信。
   `output_config.format` に Pydantic から生成した **厳密 JSON スキーマ** (`app/models.py`) を指定し、
   応答を `ExtractedReceipt` として検証します。サーバー側フォールバック (`fallbacks="default"`) を有効化。
3. プロンプトの要点: *印字されているものだけ。無い値は null。数量が無ければ null (1 と仮定しない)。
   通貨・国は領収書に明記がある場合のみ。曖昧な点は `unclear_points` に列挙。*
4. `services.apply_extraction()` が結果を DB に書き込み、null や曖昧点を `issues` に変換します。
   唯一の計算は「数量 × 単価が印字され金額だけ無い行」の金額で、これも備考に明記して確認対象にします。

`ANTHROPIC_API_KEY` が無いときは `config.extraction_available()` が False になり、UI から自動読み取りのボタンが消えます (経路 A と手入力のみ)。
テストでは `FOREST_EXTRACTOR=mock` で `tests/fixtures/*.json` を返すモックを使います。

## 重複防止

- **同一画像**: SHA-256 がすでに存在すれば HTTP 409 で登録自体を拒否 (案件をまたいでも)。
- **同一領収書の別写真**: 店舗名 (正規化) が同じで、領収書番号一致 または 日付+合計一致 → `duplicate_suspect` の未確認事項。
  自動では消さず、担当者が判断します。

## 「最新版」の作り方

書類は DB から毎回再構築します (`app/documents/invoice_data.py` → PDF/Excel)。
領収書を追加・修正したら「最新版を作成」を押すだけで、案件 × 書類種別ごとの版番号 (Rev.) が 1 つ進み、
ファイルは `data/documents/shipment_<id>/` に残ります。チェックリスト (`services.shipment_checklist`) に
エラーが残る間は DRAFT 透かし・`_DRAFT` ファイル名になります。

チェックリストのエラー項目: 輸入者住所未設定 / Incoterms 未確認 / 発送者未入力 / 未確認明細 / 英語品名なし /
金額・数量なし / 通貨なし / 読み取り失敗の領収書。警告項目: 未解決の未確認事項 / 梱包未登録・箱未割当・重量なし / インボイス番号未設定 / フォント不足。

## 書類レイアウト

- **Commercial Invoice**: ヘッダー (Invoice No./Date/Ref./Rev.)、Shipper / Consignee (FOREST.inc, Attn: SHINICHI IKUTA)、
  取引条件 (購入国・仕向国・Door-to-Door・Incoterms・関税は輸入者負担・運送会社)、明細 (英語品名 + 原文小文字、店舗・日付・領収書番号、数量・単価・金額・通貨)、
  通貨別合計、未解決事項、宣誓文と署名欄。
- **Packing List**: 同じヘッダー、箱ごとの寸法・重量・内容、合計、税関向け明細一覧。
- **Excel**: 上記 2 シート + 仕入明細 (領収書単位) + 未確認事項。
- 用紙は A4 と US Letter を選択。フォントは DejaVu Sans (欧文) + Noto Sans Thai (同梱) + Noto Sans JP/SC (`manage.py fetch-fonts` で取得)。

## セキュリティ

- `APP_PASSWORD` によるログイン、`itsdangerous` の署名付き Cookie (30 日)。未設定時は警告バナーを表示します。
- インターネットに公開する場合は必ず HTTPS 終端 (Caddy / nginx / クラウドの LB) を前段に置いてください。
- Claude API キーはサーバーの環境変数のみ。iPhone 側に鍵は渡りません。

## 今後の拡張候補

- 為替レート (日本円換算) と課税価格の試算
- 感熱プリンター (58/80 mm) 向けの簡易レイアウト
- HS コード候補の提示 (担当者が確定)
- 読み取りを非同期ジョブ化して複数枚の一括アップロードに対応
- 案件のアーカイブ・年度別集計
