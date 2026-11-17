# forest-invoice — 株式会社FOREST (FOREST.inc) 海外仕入れ・国際発送インボイス管理

アメリカ・タイ・中国などで仕入れた商品の領収書を iPhone で撮影するだけで仕入れ明細を蓄積し、
英語の Commercial Invoice / Packing List (PDF: A4・US Letter、Excel) を最新版として出力するシステムです。

- 輸入者: **FOREST.inc (株式会社FOREST)** 輸入担当者: **SHINICHI IKUTA**
- 発送方法: 原則 **Door-to-Door**。関税・輸入消費税は **日本側 (輸入者) 負担**
- 貿易条件 (Incoterms) は **発送案件ごとに確認** して登録 (未確認のまま正式版は出せません)
- **領収書に無い情報は推測で記入しません。** 読めなかった項目は空欄のまま「未確認事項」として表示されます

## できること (現在の実装)

| 機能 | 状態 |
|------|------|
| 領収書の写真・スクリーンショット読み取り (Claude の画像認識、複数枚=1枚の領収書に対応) | ✅ |
| 商品名・数量・単価・金額の自動登録 (印字どおりの原文 + 英語品名) | ✅ |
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

## セットアップ (PC またはサーバー)

必要なもの: Python 3.11 以上、Claude API キー (読み取りに使用。<https://platform.claude.com> で取得)

```bash
git clone https://github.com/foreststoneaa-web/forest-invoice.git
cd forest-invoice
cp .env.example .env        # ANTHROPIC_API_KEY と APP_PASSWORD を記入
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
   長いレシートは複数枚を一度に選ぶと 1 枚として読み取ります。20〜60 秒で確認画面へ。
3. **確認する** — 原本と照合し、未印字の数量などを入力、英語品名を整え、「保存して全明細を確認済みにする」。
   税・袋代などは「インボイスに含める」を外す。未確認事項は内容を確認して「済」。
4. **案件情報を編集** — 貿易条件 (DDP/DAP など) を運送会社と確認してチェック、発送者 (Shipper) 情報、運送会社・追跡番号。
5. **梱包を登録** — 箱番号・寸法・重量を入力し、各明細に箱番号を付ける (Packing List 用)。
6. **書類を作成** — 「最新版を作成」で Commercial Invoice / Packing List / Excel。用紙は A4 か US Letter。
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

- 読み取りモデルには「印字されているものだけを書き写し、無い値は null」と指示し、応答は JSON スキーマで固定しています。
  数量が無い行を 1 とみなす、通貨を国から決める、といった補完は行いません (画面には候補を表示するだけ)。
- 読み取り結果の全行は最初「未確認」です。担当者が原本と照合して確認済みにするまで正式版にはなりません。
- 同じ画像 (SHA-256 一致) は登録できません。同じ店・同日・同額、または同じ領収書番号は「重複の疑い」として表示します。
- 生成した PDF/Excel は毎回新しい版として保存され、過去の版も残ります。
