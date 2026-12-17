#!/usr/bin/env bash
# Syntax-check every module of the iPhone app before publishing.
set -e
cd "$(dirname "$0")/../pwa"
for f in js/*.js sw.js; do node --check "$f"; done
for m in js/ai.js js/model.js js/textparse.js js/money.js js/backup.js js/excel.js js/pdf.js js/ocr.js; do
  node --input-type=module -e "import('./$m').then(()=>{}).catch(e=>{console.error('$m:', e.message); process.exit(1)})"
done
echo "pwa modules ok"
