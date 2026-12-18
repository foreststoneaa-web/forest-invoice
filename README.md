# forest-invoice — 株式会社FOREST (FOREST.inc) 海外仕入れ・国際発送インボイス管理

アメリカ・タイ・中国などで仕入れた商品のレシートから仕入れ明細を蓄積し、
英語の Commercial Invoice / Packing List (PDF: A4・US Letter、Excel) を最新版として出力するシステムです。

## 2 つの版

| | **iPhone 単体版 (`pwa/`) — 推奨** | PC/サーバー版 (`app/`) |
|---|---|---|
| 必要なもの | iPhone だけ (無料) | PC かサーバーを動かし続ける |
| データの置き場所 | iPhone の中 (バックアップ書き出しあり) | サーバーの `data/` フォルダ |
| レシート入力 | AI 読み取り (Claude API、任意・従量課金)、端末内 OCR、iPhone の文字認識 → 貼り付け、手入力 | 同左 + 任意で Claude API 自動読み取り (有料) |
| 書類作成 | iPhone 内で PDF / Excel を作成し共有・印刷 | サーバーで作成 |
| 導入手順 | [docs/iphone-standalone.md](docs/iphone-standalone.md) | 下記 |
| 最終チェックのルール (Claude の記憶) | [docs/review-rules.md](docs/review-rules.md) | 下記 |

費用をかけず、PC をつけっぱなしにしない運用なら **iPhone 単体版** を使ってください。

- 輸入者: **FOREST.inc (株式会社FOREST)** 輸入担当者: **SHINICHI IKUTA**
- 発送方法: 原則 **Door-to-Door**。関税・輸入消費税は **日本側 (輸入者) 負担**
- 貿易条件 (Incoterms) は **発送案件ごとに確認** して登録 (未確認のまま正式版は出せません)
- **領収書に無い情報は推測で記入しません。** 読めなかった項目は空欄のまま「未確認事項」として表示されます

## できること (現在の実装)

| 機能 | 状態 |
|------|------|
| 領収書の写真・スクリーンショットの保存 (複数枚=1枚の領収書に対応) | ✅ |
| **無料モード**: iPhone 標準のテキスト認識で写真の文字をコピー → 貼り付けると明細・合計・日付に自動振り分け | ✅ |
| 有料オプション: Claude API による画像の自動読み取り (API キーを入れたときだけ有効) | ✅ (任意) |
| 商品名・数量・単価・金額の登録 (印字どおりの原文 + 英語品名) | ✅ |
| 複数店舗の仕入れをまとめて管理 (店舗マスタ、国別) | ✅ |
| 国別・発送案件別の管理 (案件 = 1 回の発送) | ✅ |
| 重複登録防止 (同一画像は拒否 / 同じ店・日付・合計は「重複の疑い」) | ✅ |
| 未確認事項の表示・消し込み、書類作成前チェックリスト | ✅ |
| 英語 Commercial Invoice (PDF A4 / US Letter) | ✅ |
| Packing List (PDF A4 / US Letter、梱包の寸法・重量・箱ごとの内容) | ✅ |
| Excel 出力 (Invoice・Packing List・仕入明細・未確認事項の 4 シート) | ✅ |
| 過去データ保持・版管理 (領収書を追加して「最新版を作成」すると Rev. が上がる) | ✅ |
| iPhone 操作 (ホーム画面に追加できる Web アプリ)・AirPrint 印刷 | ✅ → [docs/iphone-setup.md](docs/iphone-setup.md) |
| 領収書の為替換算 (円建て表示) | 未着手 (次段階) |
| HS コードの自動候補 | 未着手 (手入力欄のみ) |

## 構成 (概要)

```
iPhone (Safari / ホーム画面アプリ)
   │  写真アップロード・確認・PDF表示・AirPrint
   ▼
FastAPI サーバー (Python)  ← PC・社内サーバー・Docker のどこでも動作
   ├─ app/extraction.py   Claude API で領収書を構造化読み取り (印字されていない値は null)
   ├─ app/services.py     案件・店舗・領収書・明細・未確認事項・梱包・版管理
   ├─ app/documents/      Commercial Invoice / Packing List (reportlab PDF, openpyxl Excel)
   ├─ app/templates/      iPhone 向け画面 (日本語)
   └─ SQLite (data/forest_invoice.db) + 画像 (data/uploads) + 生成書類 (data/documents)
```

詳しくは [docs/architecture.md](docs/architecture.md) を参照してください。

## 読み取りの 2 つのモード

| モード | 費用 | 使い方 |
|--------|------|--------|
| **無料モード (既定)** | 0 円 | 写真を登録 → iPhone の写真アプリで「テキスト認識」→ すべて選択 → コピー → 領収書画面に貼り付け → 「明細に変換」。端末内の認識機能だけを使います。 |
| 自動読み取り (任意) | Claude API の従量課金 | `.env` に `ANTHROPIC_API_KEY` を入れると、アップロードと同時に画像を読み取ります。入れなければこの機能は表示されません。 |

どちらのモードでも、読めなかった値は空欄のまま「未確認事項」になり、推測で埋めることはありません。手入力だけで登録することもできます。

## セットアップ (PC またはサーバー)

必要なもの: Python 3.11 以上。API キーは不要です (無料モード)。

```bash
git clone https://github.com/foreststoneaa-web/forest-invoice.git
cd forest-invoice
cp .env.example .env        # APP_PASSWORD (ログイン用) を記入。API キーは空のままで OK
./run.sh                    # Windows は run.bat
```

ブラウザで <http://localhost:8000> を開きます。iPhone からは同じ Wi-Fi 上で `http://<PCのIPアドレス>:8000`。
初回のみ日本語・中国語フォント (PDF の原文表示用、約 28 MB) を取得できます:

```bash
python manage.py fetch-fonts
```

Docker の場合:

```bash
cp .env.example .env && docker compose up -d --build
```

### 会社情報の設定

`config/company.json` に輸入者情報 (FOREST.inc の英語住所・電話・携帯・メール・担当者) が入っています。
変更があればこのファイルを編集してサーバーを再起動してください。国と通貨の対応表、Incoterms の選択肢もここで編集できます。

## 日々の使い方

1. **案件を作る** — 「新規案件」で仕入れ国を選ぶ (例: `US-202511-01`)。案件 = 1 回の発送単位。
2. **領収書を追加** — 案件を開き「📷 領収書を追加」。カメラ撮影または写真/スクリーンショットを選択。
   長いレシートは複数枚を一度に選ぶと 1 枚の領収書として保存されます。
3. **明細を作る (無料モード)** — 写真アプリでレシートを開き「テキスト認識」→ すべて選択 → コピー。領収書画面の貼り付け欄にペーストして「明細に変換」。
4. **確認する** — 原本と照合し、未印字の数量などを入力、英語品名を整え、「保存して全明細を確認済みにする」。
   税・袋代などは「インボイスに含める」を外す。未確認事項は内容を確認して「済」。
5. **案件情報を編集** — 貿易条件 (DDP/DAP など) を運送会社と確認してチェック、発送者 (Shipper) 情報、運送会社・追跡番号。
6. **梱包を登録** — 箱番号・寸法・重量を入力し、各明細に箱番号を付ける (Packing List 用)。
7. **書類を作成** — 「最新版を作成」で Commercial Invoice / Packing List / Excel。用紙は A4 か US Letter。
   チェックリストに ✕ が残る間は **DRAFT** 透かしが入ります。領収書を追加したら、もう一度押すだけで次の版ができます。

## コマンドライン

```bash
python manage.py list
python manage.py add-shipment TH-202512-01 TH --title "バンコク仕入れ"
python manage.py add-receipt 1 IMG_0001.jpg IMG_0002.jpg
python manage.py docs 1 commercial_invoice Letter
```

## 開発

```bash
pip install -r requirements-dev.txt
FOREST_EXTRACTOR=mock python -m pytest -q      # API キー不要 (tests/fixtures の読み取り結果を使用)
```

## 設計上のルール

- テキスト貼り付けの振り分け (`app/textparse.py`) も自動読み取り (`app/extraction.py`) も、「印字されているものだけ、無い値は空欄」が原則です。
  数量が無い行を 1 とみなす、通貨を国から決める、`$` だけで USD と決める、日/月の順が曖昧な日付を変換する、といった補完は行いません。
- 読み取り結果の全行は最初「未確認」です。担当者が原本と照合して確認済みにするまで正式版にはなりません。
- 同じ画像 (SHA-256 一致) は登録できません。同じ店・同日・同額、または同じ領収書番号は「重複の疑い」として表示します。
- 生成した PDF/Excel は毎回新しい版として保存され、過去の版も残ります。
