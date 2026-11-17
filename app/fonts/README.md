# Fonts used in the PDF output

| File | Covers | Bundled? |
|------|--------|----------|
| DejaVuSans.ttf / DejaVuSans-Bold.ttf | Latin, Greek, Cyrillic (invoice body) | yes |
| NotoSansThai-Regular.ttf | Thai receipts (original text sub-line) | yes |
| NotoSansJP[wght].ttf | Japanese + common Chinese characters | no (10 MB) – `python manage.py fetch-fonts` |
| NotoSansSC[wght].ttf | Simplified Chinese | no (18 MB) – `python manage.py fetch-fonts` |

`fetch-fonts` stores the large files in `<FOREST_DATA_DIR>/fonts/`. The PDF
renderer looks in this folder first and then in the data folder. Without the
CJK font, Chinese/Japanese original text in a PDF shows as boxes; the English
description is unaffected and the checklist shows a warning.

Licences: DejaVu (Bitstream Vera licence), Noto (SIL Open Font License 1.1).
