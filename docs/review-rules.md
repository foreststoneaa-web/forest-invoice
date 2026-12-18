# レビュー用ルール (Claude が最終チェックで使う記憶)

チャットで「チェック用ファイル」を見直すとき、Claude はこのファイルを最初に読んで従う。
運用で分かったことはここに追記する (このファイルが「記憶」)。

## 仕入れの内容 (ツーソン / 米国)

- ツーソンの仕入れは、ほぼ次の 2 種類 (2026-12-18 本人確認):
  1. **水晶の原石** — 黒水晶 (smoky)、ピンク水晶 (rose)、透明水晶 (clear)、黄色水晶 (golden / citrine)、レムリアン、クラスター、ポイント、フラット、オーラ加工の水晶。
  2. **シルバージュエリー** — 無地、またはターコイズ・色石付き。
- 伝票に「なんとか Crystal」「Qtz」「quartz」「cluster」「point」「lemurian」「色 + crystal」とあれば **全部 水晶原石** として扱う。
  - 英語品名: `Natural quartz crystal, rough (smoky)` のように「Natural quartz crystal, rough (伝票の種類)」で統一。
  - HS 候補: 7103.10 (未加工の半貴石)。鉱物標本扱いなら 2530.90 の可能性を注記。
- シルバージュエリー: `Sterling silver jewelry (with turquoise)` / `(with colored stones)`。HS 候補 7113.11。
- 例外: 明らかに彫刻 (angel carving など)、ビーズ、ブレスレット、タンブルは加工品 (7116.20 / 7103.99) のまま。

## 店ごとの癖

- **Crystal City (Collier Creek Crystals)**: 分数ポンド (33 1/4 lb)、「less 94」などの一括値引き、最終支払額は欄外に手書き。
- **Western Hills**: 商品はタンブルと置物。伝票は商品コードのみ。50% 引き後に端数調整あり。
- **Gruta Minerals**: 1 行に個別価格を並べる (個数 = 価格の数)。50% 引き。
- **Skyline Minerals**: 行合計と TOTAL に数十セントの差 → Rounding 行で合わせる。
- **店名のない伝票** (手書き Thank-You 伝票、ターコイズ伝票): 店名は `Seller not stated on receipt (slip no. …)`。今後は名刺を一緒に撮影する。
- **SM Crystals**: 伝票に日付なし。購入日に撮影して日付を入れる。

## 通し方

- 行の合計 = 実際に支払った額 に必ず合わせる (値引き行・Rounding 行で調整)。
- 数量のない納品書はまとめ行にして、合計金額が合えばよい (重さは発送会社が計量)。
- 発送者 (Shipper) 住所と箱の重量は発送会社が記入するので空欄で可。
