// Single-page app: hash router + views. All data stays on the device (IndexedDB).
import * as db from './db.js';
import * as M from './model.js';
import { fmt, fmtQty } from './money.js';
import { renderCommercialInvoice, renderPackingList, renderReceiptPad, renderReceiptPadQuarter, renderReceiptCards } from './pdf.js';
import { buildWorkbook } from './excel.js';
import { exportBackup, importBackup, importSettings, shareOrDownload, downloadBlob } from './backup.js';
import { recognizeMany, langsFor } from './ocr.js';
import { readReceipt, readBusinessCard, suggestHsCodes, testKey, AI_MODEL } from './ai.js';

export const APP_VERSION = '1.14.0';
const $ = (sel, root = document) => root.querySelector(sel);
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const val = (s) => h(s ?? '');
let flash = null;

function toast(msg, kind = 'info', ms = 3500) {
  const t = document.createElement('div'); t.className = 'toast ' + kind; t.textContent = msg; document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}
function busy(on, msg = '処理中…') {
  let b = $('#busy');
  if (!on) { b && b.remove(); return; }
  if (!b) { b = document.createElement('div'); b.id = 'busy'; b.className = 'busy'; b.innerHTML = `<span class="spinner"></span><div></div>`; document.body.appendChild(b); }
  b.lastElementChild.textContent = msg;
}
function setHeader(title, back = null, right = '') {
  $('#title').textContent = title; const b = $('#back'); b.hidden = !back; if (back) b.href = back; $('#header-right').innerHTML = right;
}
function setNav(name) { document.querySelectorAll('nav.bottom a').forEach((a) => a.classList.toggle('active', a.dataset.nav === name)); }
function render(html) {
  const f = flash ? `<div class="flash ${flash.kind}">${h(flash.msg)}</div>` : ''; flash = null;
  $('#main').innerHTML = f + html; window.scrollTo(0, 0);
}
function go(hash, msg = null, kind = 'info') { if (msg) flash = { msg, kind }; if (location.hash === hash) route(); else location.hash = hash; }
const statusBadge = (r) => r.status === 'confirmed' ? '<span class="badge ok">確認済</span>' : r.item_count === 0 ? '<span class="badge">明細なし</span>' : '<span class="badge warn">要確認</span>';
const countryOptions = (sel, blank = null) => (blank !== null ? `<option value="">${h(blank)}</option>` : '') + Object.entries(M.COUNTRIES).map(([c, v]) => `<option value="${c}" ${c === sel ? 'selected' : ''}>${h(v.name)}</option>`).join('');

const ocrBlock = (country, open = true) => `<details class="card" ${open ? 'open' : ''}><summary>📷 写真から読む (アプリ内の簡易文字認識)</summary>
  <p class="muted small">印字がきれいなレシート向けの簡易読み取りです。かすれ・手書きは読めません (その場合は上の iPhone の文字認識か手入力)。撮影するか写真を選ぶと文字を貼り付け欄に入れます (${langsFor(country).replace('eng', '英語').replace('tha', 'タイ語').replace('chi_sim', '中国語').replace('jpn', '日本語').replace('+', ' + ')})。長いレシートは数枚に分けて選択。初回は読み取り用データ (数 MB) を取得します。</p>
  <label class="btn secondary block"><input type="file" accept="image/*" multiple data-ocr hidden>📷 撮影 / 写真を選ぶ</label>
  <div class="progress" data-ocr-progress><span class="spinner"></span><span>読み取り中…</span></div>
  <p class="muted small">読み取れた文字は貼り付け欄で直せます。読み終わったら「明細に変換」を押してください。</p></details>`;

const aiBlock = (hasKey) => hasKey ? `<div class="card"><strong>🤖 AI で写真から読む (手書きも可・有料: 1 枚 数円〜十数円)</strong>
  <p class="muted small">撮影するか写真を選ぶと、Claude が店名・日付・品名・数量・金額を読み取り、明細を作ります。長いレシートは複数枚をまとめて選択。書かれていない値は空欄のままです。</p>
  <label class="btn block"><input type="file" accept="image/*" multiple data-ai hidden>🤖 撮影 / 写真を選んで AI 読み取り</label>
  <div class="progress" data-ai-progress><span class="spinner"></span><span>読み取り中…</span></div></div>`
  : `<a class="card link" href="#/settings"><strong>🤖 AI 読み取り (手書きも可) は未設定</strong><div class="muted small">設定画面で Claude API キーを入れると、写真を選ぶだけで読み取れます (使った分だけ課金、1 枚 数円〜)。</div></a>`;

function wireAi(onResult) {
  const input = $('[data-ai]'); if (!input) return;
  input.addEventListener('change', async () => {
    const files = Array.from(input.files || []); if (!files.length) return;
    const prog = $('[data-ai-progress]'); const label = prog.querySelector('span:last-child'); prog.classList.add('show');
    try {
      const st = await M.getSettings();
      const res = await readReceipt(st.ai_api_key, files, { onProgress: (m) => { label.textContent = m; } });
      await onResult(res, files);
    } catch (err) { console.error(err); toast(err.message || String(err), 'error', 7000); }
    finally { prog.classList.remove('show'); input.value = ''; }
  });
}
const costText = (usd) => usd == null ? '' : ` (今回の費用 約 $${usd.toFixed(3)})`;

// Fields the documents cannot do without: label gets "必須", empty inputs turn red until filled.
function wireRequired() {
  const check = (el) => {
    const empty = el.type === 'checkbox' ? !el.checked : !(el.value || '').trim();
    el.classList.toggle('is-empty', empty);
  };
  document.querySelectorAll('[data-req]').forEach((el) => { check(el); el.addEventListener('input', () => check(el)); el.addEventListener('change', () => check(el)); });
}
const REQ_LEGEND = '<p class="req-legend">赤い「必須」= インボイスを作るのに最低限必要な項目だけです。ほかは空欄でも構いません。</p>';

function wireClipboard() {
  document.querySelectorAll('[data-clip]').forEach((btn) => btn.addEventListener('click', async () => {
    const ta = btn.closest('form').querySelector('textarea[name=text]');
    try {
      if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error('unsupported');
      const text = await navigator.clipboard.readText();
      if (!text.trim()) { toast('クリップボードに文字がありません。先にレシートの文字をコピーしてください。', 'error', 5000); return; }
      ta.value = (ta.value.trim() ? ta.value.trimEnd() + '\n' : '') + text.trim();
      toast('貼り付けました。内容を確認して「明細に変換」を押してください。');
    } catch { ta.focus(); toast('欄を長押しして「ペースト」を選んでください。', 'info', 5000); }
  }));
}

function wireOcr(country) {
  const input = $('[data-ocr]'); if (!input) return;
  input.addEventListener('change', async () => {
    const files = Array.from(input.files || []); if (!files.length) return;
    const prog = $('[data-ocr-progress]'); const label = prog.querySelector('span:last-child'); prog.classList.add('show');
    const ta = $('textarea[name=text]');
    try {
      const text = await recognizeMany(files, { langs: langsFor(country), onProgress: (m) => {
        const pct = m.progress != null ? ` ${Math.round(m.progress * 100)}%` : '';
        const page = m.count > 1 ? ` (${m.index + 1}/${m.count} 枚目)` : '';
        label.textContent = (m.status === 'recognizing text' ? '文字を読み取り中' : m.status && m.status.startsWith('loading') ? '読み取りデータを準備中' : '準備中') + pct + page;
      } });
      ta.value = (ta.value.trim() ? ta.value.trimEnd() + '\n' : '') + text.trim();
      ta.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast(text.trim() ? '読み取りました。内容を確認して「明細に変換」を押してください。' : '文字を読み取れませんでした。明るい場所で真上から撮り直してください。', text.trim() ? 'info' : 'error', 5000);
    } catch (err) { console.error(err); toast('読み取りに失敗しました: ' + (err.message || err), 'error', 6000); }
    finally { prog.classList.remove('show'); input.value = ''; }
  });
}

// ----------------------------------------------------------------------------- views
async function viewHome() {
  setHeader('発送案件'); setNav('home');
  const ships = await M.listShipments();
  const settings = await M.getSettings();
  const setupHint = settings.importer.address_lines.length ? '' : `<a class="card link" href="#/settings"><strong>⚙️ 初期設定が未完了</strong><div class="muted small">輸入者 (FOREST.inc) の住所・連絡先を設定画面で入れてください。設定ファイルの読み込みでも可。</div></a>`;
  render(`${setupHint}<div class="actions"><a class="btn block" href="#/shipments/new">＋ 新しい発送案件</a></div>
    ${ships.length ? '' : '<div class="card muted">まだ案件がありません。国ごと・発送ごとに案件を作り、その中に領収書を追加していきます。</div>'}
    ${ships.map((s) => `<a class="card link" href="#/shipments/${s.id}">
      <div class="row"><div class="grow"><div><strong>${h(s.code)}</strong> <span class="muted">${h(s.title)}</span></div>
        <div class="muted small">${h(M.countryName(s.origin_country))} → ${h(M.countryName(s.destination_country))} · 領収書 ${s.receipt_count} 件</div></div>
        <span class="badge ${s.status === 'open' ? 'brand' : s.status === 'shipped' ? 'ok' : ''}">${M.STATUS_LABEL[s.status] || s.status}</span></div>
      <div class="row small" style="margin-top:6px">${s.open_issues ? `<span class="badge warn">未確認 ${s.open_issues}</span>` : ''}${s.unconfirmed_items ? `<span class="badge warn">未確認明細 ${s.unconfirmed_items}</span>` : ''}
        ${!s.open_issues && !s.unconfirmed_items && s.receipt_count ? '<span class="badge ok">確認済み</span>' : ''}${!s.incoterm_confirmed ? '<span class="badge danger">貿易条件 未確認</span>' : ''}</div></a>`).join('')}`);
}

async function viewShipmentNew() {
  setHeader('新しい発送案件', '#/'); setNav('new');
  const codes = {}; for (const c of Object.keys(M.COUNTRIES)) codes[c] = await M.suggestCode(c);
  render(`<div class="card"><form data-action="shipment-create">
    <label>仕入れ国</label><select name="origin_country" id="origin">${Object.entries(M.COUNTRIES).filter(([c]) => c !== 'JP').map(([c, v]) => `<option value="${c}" data-code="${codes[c]}">${h(v.name)} (${c}) · ${v.currency}</option>`).join('')}</select>
    <label>案件コード (インボイス参照番号に使います)</label><input type="text" name="code" id="code" value="${codes.US}" required>
    <label>件名 (任意)</label><input type="text" name="title" placeholder="例: 11月 ロサンゼルス仕入れ">
    <label>メモ (任意)</label><textarea name="notes"></textarea>
    <p class="muted small">発送方法は原則 Door-to-Door、関税・輸入消費税は日本側負担。貿易条件 (Incoterms) は案件ごとに「編集」で確認してください。</p>
    <div class="actions"><button type="submit" class="block">作成</button></div></form></div>`);
  $('#origin').addEventListener('change', (e) => { $('#code').value = e.target.selectedOptions[0].dataset.code; });
}

async function viewShipment(id) {
  const s = await db.get('shipments', id);
  if (!s) return render('<div class="card">案件が見つかりません</div>');
  setHeader(`${s.code}${s.title ? ' · ' + s.title : ''}`, '#/', `<a href="#/shipments/${id}/edit">編集</a>`); setNav('home');
  const [receipts, items, checks, issues, packages, docs] = await Promise.all([M.listReceipts(id), M.shipmentItems(id), M.checklist(s), db.byIndex('issues', 'shipment_id', id), M.listPackages(id), db.byIndex(db.FILE_STORE, 'shipment_id', id)]);
  const totals = M.totalsByCurrency(items);
  const openIssues = issues.filter((i) => !i.resolved);
  const unassigned = items.filter((i) => !i.package_no).length;
  const reviewedCount = receipts.filter((r) => r.reviewed_at).length; const unreviewedCount = receipts.length - reviewedCount;
  docs.sort((a, b) => b.created_at.localeCompare(a.created_at));
  render(`
  <div class="card"><dl class="kv">
    <dt>ルート</dt><dd>${h(M.countryName(s.origin_country))} → ${h(M.countryName(s.destination_country))}</dd>
    <dt>発送方法</dt><dd>${h(s.shipping_method)}</dd>
    <dt>貿易条件</dt><dd>${s.incoterm && s.incoterm_confirmed ? `<span class="ok-text">${h(s.incoterm)} (確認済)</span>` : s.incoterm ? `<span class="badge warn">${h(s.incoterm)} 未確認</span>` : '<span class="badge danger">未確認</span>'}</dd>
    <dt>関税・消費税</dt><dd>日本側 (輸入者) 負担</dd>
    <dt>発送者</dt><dd>${h(s.exporter_name) || '未入力'}</dd>
    ${s.carrier || s.tracking_no ? `<dt>運送</dt><dd>${h(s.carrier)} ${h(s.tracking_no)}</dd>` : ''}
    <dt>状態</dt><dd>${M.STATUS_LABEL[s.status] || s.status}</dd></dl></div>
  <div class="actions"><a class="btn block" href="#/shipments/${id}/receipts/new">🧾 領収書を追加</a></div>

  <h2>合計 (領収書の通貨ごと)</h2>
  <div class="card">${Object.keys(totals).length ? `<table><tr><th>通貨</th><th class="num">明細数</th><th class="num">数量</th><th class="num">金額</th></tr>
    ${Object.entries(totals).map(([c, t]) => `<tr><td><strong>${h(c)}</strong></td><td class="num">${t.lines}</td><td class="num">${fmtQty(t.qty)}</td><td class="num totals">${fmt(t.amount, c)}${t.missing_amount ? `<div class="small muted">+金額不明 ${t.missing_amount}</div>` : ''}</td></tr>`).join('')}</table>` : '<span class="muted">商品明細はまだありません。</span>'}</div>

  <h2>書類作成の前に (チェックリスト)</h2>
  <div class="card">${checks.length ? `<ul class="check-list" style="padding-left:0;list-style:none;margin:0">${checks.map((c) => `<li class="${c.level}">${h(c.ja || c.message)}</li>`).join('')}</ul>
    <p class="muted small" style="margin-bottom:0">✕ が残っている間、PDF/Excel には DRAFT が表示されます。領収書に無い情報は自動では埋めません。</p>` : '<span class="ok-text">すべて確認済みです。正式版を出力できます。</span>'}</div>

  <h2>領収書 (${receipts.length})</h2>
  ${receipts.map((r) => `<a class="card link" href="#/receipts/${r.id}"><div class="row"><div class="grow"><div><strong>${h(r.store_name) || '店舗不明'}</strong></div>
    <div class="muted small">${h(r.purchase_date || r.purchase_date_raw) || '日付不明'} · ${h(r.currency) || '通貨?'} ${r.total ? fmt(r.total, r.currency) : '合計不明'} · 明細 ${r.item_count}</div></div>
    <div style="text-align:right">${statusBadge(r)}${r.reviewed_at ? '<div class="small muted">✅ Claude チェック済</div>' : ''}${r.open_issues ? `<div class="small muted">未確認 ${r.open_issues}</div>` : ''}</div></div></a>`).join('') || '<div class="card muted">領収書がありません。「領収書を追加」から登録してください。</div>'}

  ${openIssues.length ? `<h2>未確認事項 (${openIssues.length})</h2>${openIssues.map((i) => `<div class="issue"><div>${h(i.message_ja || i.message)}</div><button class="small secondary" data-action="resolve-issue" data-id="${i.id}">済</button></div>`).join('')}` : ''}

  <h2 id="packages">梱包 (Packing List 用)</h2>
  <div class="card">${packages.length ? `<table><tr><th>箱</th><th>種類</th><th>寸法 cm</th><th class="num">総重量 kg</th><th></th></tr>
    ${packages.map((p) => `<tr><td>${p.package_no}</td><td>${h(p.kind)}</td><td>${h(p.length_cm) || '-'}×${h(p.width_cm) || '-'}×${h(p.height_cm) || '-'}</td><td class="num">${h(p.gross_weight_kg) || '-'}</td><td><button class="small danger" data-action="package-delete" data-id="${p.id}">削除</button></td></tr>`).join('')}</table>
    ${unassigned ? `<p class="small muted">箱番号が未設定の明細: ${unassigned} 件 (各領収書の明細で箱番号を指定)</p>` : ''}` : ''}
    <details><summary>＋ 梱包を追加 / 更新</summary><form data-action="package-save">
      <div class="grid3"><div><label>箱番号</label><input type="number" name="package_no" min="1" value="${packages.length + 1}" required></div>
      <div><label>種類</label><input type="text" name="kind" value="Carton"></div><div><label>総重量 kg</label><input type="text" name="gross_weight_kg" inputmode="decimal"></div>
      <div><label>長さ cm</label><input type="text" name="length_cm" inputmode="decimal"></div><div><label>幅 cm</label><input type="text" name="width_cm" inputmode="decimal"></div>
      <div><label>高さ cm</label><input type="text" name="height_cm" inputmode="decimal"></div><div><label>正味重量 kg</label><input type="text" name="net_weight_kg" inputmode="decimal"></div></div>
      <label>メモ</label><input type="text" name="notes"><div class="actions"><button type="submit" class="secondary">保存</button></div></form></details></div>

  <h2>最終チェック (Claude に送る)</h2>
  <div class="card"><p class="muted small">毎晩 (または出張の最後に)、この案件をファイルに書き出して Claude とのチャットに添付してください。伝票の写真・明細をもとに、品名の英語・数量・値引き・HS コードを整えた「修正ファイル」が返ってきます。それを下で取り込むと、その伝票は「チェック済み」になり、次回の書き出しには含まれません。</p>
    <p class="muted small">チェック済み ${reviewedCount} 枚 / 未チェック ${unreviewedCount} 枚</p>
    <div class="actions"><button type="button" class="block" data-action="check-export" data-scope="unreviewed">📤 未チェックの伝票を書き出す (Claude へ)</button></div>
    <div class="actions"><button type="button" class="secondary small" data-action="check-export" data-scope="all">全部の伝票を書き出す</button></div>
    <label>修正ファイルを取り込む (forest-fix-….json)</label><input type="file" id="fix-file" accept="application/json,.json">
    <div class="actions"><button type="button" class="secondary small" data-action="fix-import">修正を取り込む</button></div></div>
  <h2 id="documents">書類出力</h2>
  <div class="card"><form data-action="doc-generate">
    <label>書類</label><select name="doc_type"><option value="both">📄 Invoice + Packing List を 1 つの PDF に (発送会社に渡す用・おすすめ)</option><option value="commercial_invoice">Commercial Invoice だけ (PDF)</option><option value="packing_list">Packing List だけ (PDF)</option><option value="excel">Excel (打ち直し用・控え: Invoice / Packing List / 仕入明細 / メモ)</option></select>
    <label>用紙 (PDF)</label><select name="paper"><option value="A4">A4</option><option value="Letter">US Letter</option></select>
    <div class="actions"><button type="submit" class="block">最新版を作成して共有 / 印刷</button></div></form>
    <p class="muted small">作成すると共有シートが開きます。「プリント」で AirPrint 対応プリンターに印刷、「"ファイル"に保存」で保存できます。領収書を追加・修正した後にもう一度押すと新しい版 (Rev.) になります。</p>
    ${docs.length ? docs.map((d) => `<div class="doc-row"><div class="grow">${h(M.DOC_TYPES[d.doc_type])}${d.paper ? ` <span class="muted small">${d.paper}</span>` : ''} Rev.${d.version}${d.is_draft ? ' <span class="badge warn">DRAFT</span>' : ''}<div class="small muted">${h(d.summary)} · ${h(d.created_at.slice(0, 16).replace('T', ' '))}</div></div>
      <button class="small secondary" data-action="doc-open" data-id="${d.id}">共有</button></div>`).join('') : ''}</div>

  <details class="card"><summary>案件の削除</summary><form data-action="shipment-delete"><label>確認のため DELETE と入力</label><input type="text" name="confirm" autocomplete="off"><div class="actions"><button class="danger">案件を削除</button></div></form></details>`);
}

async function viewShipmentEdit(id) {
  const s = await db.get('shipments', id);
  const st = await M.getSettings();
  setHeader('案件情報の編集', `#/shipments/${id}`); setNav('home');
  render(`<form data-action="shipment-save">${REQ_LEGEND}
  <div class="card"><label>件名</label><input type="text" name="title" value="${val(s.title)}">
    <div class="grid2"><div><label>仕入れ国</label><select name="origin_country">${countryOptions(s.origin_country)}</select></div><div><label>仕向国</label><select name="destination_country">${countryOptions(s.destination_country)}</select></div></div>
    <label>状態</label><select name="status">${Object.entries(M.STATUS_LABEL).map(([v, l]) => `<option value="${v}" ${v === s.status ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
  <div class="card"><h2 style="margin-top:0">貿易条件 (この発送で確認)</h2>
    <label>発送方法</label><input type="text" name="shipping_method" value="${val(s.shipping_method || 'Door-to-Door')}">
    <label class="req">Incoterms</label><select name="incoterm" data-req><option value="">— 未確認 —</option>${M.INCOTERMS.map((t) => `<option value="${t}" ${t === s.incoterm ? 'selected' : ''}>${t}</option>`).join('')}</select>
    <label class="check req"><input type="checkbox" name="incoterm_confirmed" data-req ${s.incoterm_confirmed ? 'checked' : ''}> 運送会社・発送者と貿易条件を確認した</label>
    <p class="muted small">新しい案件には DAP が「確認済み」で最初から入っています。運送会社から別の条件を言われたときだけ変えてください。会社ルール: 関税・輸入消費税は日本側 (輸入者) 負担。この場合は通常 <strong>DAP</strong> (送料は発送側、関税・税は受取側 = FOREST.inc) です。発送会社が「関税込みで請求する」契約なら DDP。迷ったら運送会社に「DAP でよいか」を確認してチェックを入れてください。</p></div>
  <div class="card"><h2 style="margin-top:0">発送者 (Shipper / Exporter)</h2>
    <p class="muted small">荷物を発送会社に渡す側です。ご自身で持ち込む場合は担当者名 + FOREST.inc と、現地で荷物を引き渡す住所 (フォワーダーや滞在先)。フォワーダーが輸出者になる場合はその会社名・住所。</p>
    ${st.ai_api_key ? `<label class="btn secondary block"><input type="file" accept="image/*" data-card hidden>📇 名刺を撮って発送者に入力 (AI)</label><div class="progress" data-card-progress><span class="spinner"></span><span>読み取り中…</span></div>` : '<p class="muted small">設定で AI 読み取りを有効にすると、名刺の写真から発送者欄を埋められます。</p>'}
    <label class="req">名称</label><input type="text" name="exporter_name" data-req value="${val(s.exporter_name)}" placeholder="例: SHINICHI IKUTA (FOREST.inc)"><label>住所 (改行可・発送会社が記入するなら空欄で可)</label><textarea name="exporter_address">${val(s.exporter_address)}</textarea>
    <label>連絡先・担当</label><input type="text" name="exporter_contact" value="${val(s.exporter_contact)}"></div>
  <div class="card"><h2 style="margin-top:0">運送・インボイス情報</h2><div class="grid2">
    <div><label>運送会社</label><input type="text" name="carrier" value="${val(s.carrier)}"></div><div><label>追跡番号</label><input type="text" name="tracking_no" value="${val(s.tracking_no)}"></div>
    <div><label>発送日</label><input type="date" name="ship_date" value="${val(s.ship_date)}"></div><div><label>インボイス番号</label><input type="text" name="invoice_no" value="${val(s.invoice_no)}" placeholder="${val(s.code)}"></div>
    <div><label>インボイス日付</label><input type="date" name="invoice_date" value="${val(s.invoice_date)}"></div></div>
    <label>メモ</label><textarea name="notes">${val(s.notes)}</textarea></div>
  <div class="actions"><button type="submit" class="block">保存</button></div></form>`);
  wireRequired();
  const cardInput = $('[data-card]');
  if (cardInput) cardInput.addEventListener('change', async () => {
    const files = Array.from(cardInput.files || []); if (!files.length) return;
    const prog = $('[data-card-progress]'); const label = prog.querySelector('span:last-child'); prog.classList.add('show');
    try {
      const c = await readBusinessCard(st.ai_api_key, files, { onProgress: (m) => { label.textContent = m; } });
      const nameParts = [c.company, c.person].filter(Boolean);
      $('input[name=exporter_name]').value = nameParts.join(' / ');
      $('textarea[name=exporter_address]').value = c.address_lines.join('\n');
      $('input[name=exporter_contact]').value = [c.person, c.phone, c.email].filter(Boolean).join(' · ');
      wireRequired();
      toast(`名刺を読み取りました${c.cost_usd != null ? ` (約 $${c.cost_usd.toFixed(3)})` : ''}。内容を確認して「保存」を押してください。${c.notes ? ' メモ: ' + c.notes : ''}`, 'info', 8000);
      if (!c.address_lines.length) toast('名刺に住所が印刷されていないようです。住所は手入力してください。', 'error', 7000);
    } catch (err) { console.error(err); toast(err.message || String(err), 'error', 7000); }
    finally { prog.classList.remove('show'); cardInput.value = ''; }
  });
}

async function viewReceiptNew(shipmentId) {
  const s = await db.get('shipments', shipmentId);
  const st = await M.getSettings();
  setHeader(`領収書を追加 · ${s.code}`, `#/shipments/${shipmentId}`); setNav('home');
  render(`${aiBlock(!!st.ai_api_key)}<div class="card">
    <strong>📋 iPhone の文字認識で読む (精度が高い・おすすめ)</strong>
    <ol class="small muted" style="padding-left:20px;margin:8px 0">
      <li>ショートカット「レシート読取」を実行して撮影 (設定方法は設定画面の「ショートカット」)。
        ショートカットが無い場合は <strong>カメラ</strong> でレシートに向け、右下の <strong>テキスト認識ボタン</strong> → <strong>すべて選択</strong> → <strong>コピー</strong></li>
      <li>このアプリに戻り、下の <strong>「コピーした文字をここに貼り付ける」</strong> を押す → 「明細に変換」</li></ol>
    <form data-action="receipt-paste"><div class="actions"><button type="button" class="secondary block" data-clip>📋 コピーした文字をここに貼り付ける</button></div>
      <textarea name="text" class="paste" placeholder="ここに貼り付け (欄を長押し → ペースト でも可)"></textarea>
      <div class="actions"><button type="submit" class="block">明細に変換</button></div></form>
    <p class="muted small">金額のある行を明細に、TOTAL / TAX / 日付 / 店名をそれぞれの欄に振り分けます。読めなかった値は空欄のまま「未確認事項」になります。推測で埋めることはありません。同じ内容を 2 回貼ると拒否されます。</p></div>
  ${ocrBlock(s.origin_country, false)}
  <div class="card"><strong>✍️ 手入力で登録</strong><div class="muted small">文字認識が使えないレシートは、空の領収書を作って明細を手で入力します。</div>
    <div class="actions"><button class="secondary block" data-action="receipt-manual">空の領収書を作る</button></div></div>`);
  wireOcr(s.origin_country); wireClipboard();
  wireAi(async (res, files) => {
    const r = await M.createReceipt(shipmentId, { source: 'ai', extraction_json: res.raw, extraction_model: res.model, cost_usd: res.cost_usd });
    await M.applyParsed(r.id, res.parsed);
    for (const f of files || []) { try { await M.savePhoto(r.id, shipmentId, f, 'receipt'); } catch (e) { console.warn('photo not saved', e); } }
    const n = res.parsed.items.filter((i) => i.is_product).length;
    go(`#/receipts/${r.id}`, `AI が ${n} 行の明細を読み取りました${costText(res.cost_usd)}。原本と照合してください。`);
  });
}

async function viewReceipt(id) {
  const r = await db.get('receipts', id);
  if (!r) return render('<div class="card">領収書が見つかりません</div>');
  const s = await db.get('shipments', r.shipment_id);
  const st = await M.getSettings();
  setHeader(`領収書 · ${s.code}`, `#/shipments/${r.shipment_id}`); setNav('home');
  const [items, issues, packages, ships, photos] = await Promise.all([db.byIndex('items', 'receipt_id', id), db.byIndex('issues', 'receipt_id', id), M.listPackages(r.shipment_id), db.all('shipments'), M.listPhotos(id)]);
  const photoStrip = `<div class="card"><div class="row" style="justify-content:space-between"><strong>📷 写真 (${photos.length})</strong><label class="btn secondary small"><input type="file" accept="image/*" multiple data-product-photo hidden>＋ 商品の写真を追加</label></div>
    <div class="thumbs" style="margin-top:8px">${photos.map((p) => `<div style="position:relative"><img src="${URL.createObjectURL(p.blob)}" alt="" style="height:120px"><span class="badge ${p.kind === 'receipt' ? 'brand' : 'ok'}" style="position:absolute;left:4px;top:4px">${p.kind === 'receipt' ? '伝票' : '商品'}</span><button type="button" class="small danger" data-action="photo-delete" data-id="${p.id}" style="position:absolute;right:4px;bottom:4px;min-height:28px;padding:0 8px">×</button></div>`).join('') || '<span class="muted small">伝票の写真は AI 読み取り時に自動で保存されます。商品(原石など)の写真は任意で追加。最後のチェック用ファイルに含まれ、HS コード判定にも使われます。</span>'}</div></div>`;
  items.sort((a, b) => a.line_no - b.line_no);
  const open = issues.filter((i) => !i.resolved);
  const itemCard = (it, idx) => `<div class="item ${it.confirmed ? '' : 'unconfirmed'} ${it.include_in_invoice ? '' : 'excluded'}">
    <input type="hidden" name="items[${idx}][id]" value="${val(it.id)}">
    ${it.consolidated_into ? '<div class="small muted">↳ まとめ行に含まれています (インボイスには出ません)</div>' : ''}${it.is_consolidated ? '<div class="small ok-text">🧮 まとめ行</div>' : ''}
    <label>品名 (印字どおり)</label><input type="text" name="items[${idx}][description_raw]" value="${val(it.description_raw)}">
    <label class="${it.include_in_invoice ? 'req' : ''}">英語品名 (インボイス用)</label><input type="text" name="items[${idx}][description_en]" ${it.include_in_invoice ? 'data-req' : ''} value="${val(it.description_en)}">
    <div class="grid3"><div><label class="${it.include_in_invoice ? 'req' : ''}">数量</label><input type="text" name="items[${idx}][qty]" inputmode="decimal" ${it.include_in_invoice ? 'data-req' : ''} value="${val(it.qty)}"></div>
      <div><label>単価 (任意)</label><input type="text" name="items[${idx}][unit_price]" inputmode="decimal" value="${val(it.unit_price)}"></div>
      <div><label class="${it.include_in_invoice ? 'req' : ''}">金額</label><input type="text" name="items[${idx}][amount]" inputmode="decimal" ${it.include_in_invoice ? 'data-req' : ''} value="${val(it.amount)}"></div>
      <div><label>単位</label><input type="text" name="items[${idx}][unit]" value="${val(it.unit)}" placeholder="pcs"></div>
      <div><label>箱番号</label><input type="number" name="items[${idx}][package_no]" value="${val(it.package_no)}" min="1"></div>
      <div><label>HS コード (任意)</label><input type="text" name="items[${idx}][hs_code]" value="${val(it.hs_code)}"></div></div>
    ${it.notes ? `<div class="small muted" style="margin-top:6px">メモ: ${h(it.notes)}</div>` : ''}<input type="hidden" name="items[${idx}][notes]" value="${val(it.notes)}"><input type="hidden" name="items[${idx}][hs_note]" value="${val(it.hs_note)}">
    <div class="row" style="flex-wrap:wrap"><label class="check"><input type="checkbox" name="items[${idx}][include_in_invoice]" ${it.include_in_invoice ? 'checked' : ''}> インボイスに含める</label>
      <label class="check"><input type="checkbox" name="items[${idx}][confirmed]" ${it.confirmed ? 'checked' : ''}> 原本と照合した</label><label class="check"><input type="checkbox" name="items[${idx}][delete]"> 削除</label></div></div>`;
  const inc = items.filter((it) => it.include_in_invoice);
  const quick = inc.length ? `<div class="card" id="quick">
    <strong>✅ かんたん確認</strong> <span class="muted small">数量と金額だけ紙と見比べて、合っていれば OK。ほかは触らなくて構いません。</span>
    <table class="quick"><tr><th>品名</th><th class="num">数量</th><th class="num">金額</th><th>HS</th></tr>
      ${inc.map((it, i) => `<tr><td>${h(it.description_en || it.description_raw)}${it.hs_note ? `<div class="small muted">${h(it.hs_note)}</div>` : ''}</td>
        <td class="num"><input type="text" inputmode="decimal" class="mini ${it.qty ? '' : 'is-empty'}" value="${val(it.qty)}" data-mirror="items[${items.indexOf(it)}][qty]" placeholder="数"></td>
        <td class="num"><input type="text" inputmode="decimal" class="mini ${it.amount ? '' : 'is-empty'}" value="${val(it.amount)}" data-mirror="items[${items.indexOf(it)}][amount]" placeholder="金額"></td>
        <td><input type="text" class="mini hs" value="${val(it.hs_code)}" data-mirror="items[${items.indexOf(it)}][hs_code]" placeholder="任意"></td></tr>`).join('')}
      <tr><td><strong>合計</strong> <span class="muted small">${r.total ? `支払額: ${fmt(r.total, r.currency)}` : '伝票に合計なし'}${r.subtotal && r.subtotal !== r.total ? ` / 小計 ${fmt(r.subtotal, r.currency)}` : ''}</span></td><td></td><td class="num"><strong id="quick-sum">—</strong> <span id="quick-ok"></span></td></tr></table>
    <div id="quick-discount" hidden class="small" style="margin:6px 0"><span class="muted">値引き後の支払額に合わせる:</span> <button type="button" class="secondary small" data-action="prorate">各行に按分する</button> <span class="muted">または下の「1 行にまとめる」(金額は支払額)</span></div>
    <div class="row small" style="margin-top:6px;flex-wrap:wrap"><span>通貨: <strong>${h(r.currency) || '未設定'}</strong>${r.currency_auto ? ` <span class="muted">(${r.currency_auto_from === 'store' ? '店の住所の国' : '案件の国'}から自動)</span>` : ''}</span>
      <span>· 日付: <strong>${h(r.purchase_date) || (r.purchase_date_raw ? `読めず (${h(r.purchase_date_raw)})` : '不明')}</strong></span><span>· 店: <strong>${h(r.store_name) || '不明'}</strong></span></div>
    ${st.ai_api_key ? `<div class="actions"><button type="button" class="secondary small" data-hs="text">🔎 HS コードを AI に提案させる</button><label class="btn secondary small"><input type="file" accept="image/*" multiple data-hs="photo" hidden>📷 商品を撮って HS コード</label></div>
    <div class="progress" data-hs-progress><span class="spinner"></span><span>判定中…</span></div>
    <p class="muted small" style="margin:0 0 6px">HS コードは任意です (発送会社・通関業者が最終決定します)。AI の提案は「候補」なので、理由を読んで納得したら残してください。</p>` : ''}
    <div class="actions">${items.some((it) => it.is_consolidated) ? `<button type="button" class="secondary small" data-action="unconsolidate">↩ まとめを元に戻す (${items.filter((it) => it.consolidated_into).length} 行)</button>` : `<button type="button" class="secondary small" data-action="merge-same">🔗 同じ品名の行を合算</button><button type="button" class="secondary small" data-action="consolidate">🧮 1 行にまとめる (全部同じ種類のとき)</button>`}</div>
    <p class="muted small" style="margin:0 0 6px">例: 全部が天然水晶なら「Natural quartz crystals, assorted」1 行・金額は伝票の最終支払額。元の行は仕入れ明細に残ります。</p>
    <div class="actions"><button type="submit" name="action" value="confirm" form="receipt-form" class="block">✅ これで OK (確認済みにして案件へ戻る)</button></div>
    <p class="muted small" style="margin:0">日付や店名を直したいときは下の欄で。赤い欄は空欄です。</p></div>` : '';
  render(`
  ${items.length ? '' : '<div class="flash">明細はまだありません。下の貼り付け欄か「明細を手入力で追加」で登録してください。</div>'}
  ${quick}
  ${r.source === 'paste' ? '<p class="muted small">この明細は貼り付けたテキストから作成したものです (画像の読み取りではありません)。必ず原本と照合してください。</p>' : ''}
  ${photoStrip}
  ${r.source === 'ai' ? `<p class="muted small">この明細は AI (${h(r.extraction_model || AI_MODEL)}) が写真から読み取ったものです${r.cost_usd != null ? ` · 費用 約 $${Number(r.cost_usd).toFixed(3)}` : ''}。必ず原本と照合してください。</p>` : ''}
  ${st.ai_api_key ? `<details class="card" ${items.length ? '' : 'open'}><summary>🤖 AI で写真から読み直す (有料)</summary><p class="muted small">${items.length ? '現在の明細は置き換えられます。' : ''}長いレシートは複数枚を選択。</p>
    <label class="btn block"><input type="file" accept="image/*" multiple data-ai hidden>🤖 撮影 / 写真を選んで AI 読み取り</label><div class="progress" data-ai-progress><span class="spinner"></span><span>読み取り中…</span></div></details>` : ''}
  ${ocrBlock(s.origin_country, !items.length)}
  <details class="card" ${items.length ? '' : 'open'}><summary>📋 レシートの文字を貼り付けて明細を作る</summary>
    <p class="muted small">カメラ/写真のテキスト認識 → すべて選択 → コピー → 下に貼り付け。${items.length ? '現在の明細は置き換えられます。' : ''}</p>
    <form data-action="receipt-reparse" ${items.length ? 'data-confirm="現在の明細を貼り付けた内容で置き換えます。よろしいですか?"' : ''}><div class="actions"><button type="button" class="secondary block" data-clip>📋 コピーした文字をここに貼り付ける</button></div><textarea name="text" class="paste" placeholder="ここに貼り付け"></textarea><div class="actions"><button class="secondary">明細に変換</button></div></form></details>
  ${open.length ? `<details class="card"><summary>📝 読み取り時のメモ (${open.length}) — 「これで OK」を押すと自動で消えます</summary>${open.map((i) => `<div class="issue"><div>${h(i.message_ja || i.message)}</div><button class="small secondary" data-action="resolve-issue" data-id="${i.id}">済</button></div>`).join('')}</details>` : ''}
  <form data-action="receipt-save" id="receipt-form">
  <h2>領収書の情報</h2>
  ${REQ_LEGEND}
  <div class="card"><div class="grid2">
    <div><label>店舗名</label><input type="text" name="store_name" value="${val(r.store_name)}"></div>
    <div><label>店舗の国</label><select name="store_country">${countryOptions(r.store_country, '— 不明 —')}</select></div>
    <div><label>購入日</label><input type="date" name="purchase_date" value="${val(r.purchase_date)}">${r.purchase_date_raw ? `<div class="small muted">印字: ${h(r.purchase_date_raw)}</div>` : ''}</div>
    <div><label class="req">通貨</label><select name="currency" data-req><option value="">— 不明 —</option>${M.CURRENCIES.map((c) => `<option value="${c}" ${c === r.currency ? 'selected' : ''}>${c}</option>`).join('')}</select>
      ${!r.currency && M.COUNTRIES[s.origin_country] ? `<div class="small muted">案件の国の通貨は ${M.COUNTRIES[s.origin_country].currency} ですが、領収書に表記がないため自動設定していません。</div>` : ''}</div>
    <div><label>領収書番号</label><input type="text" name="receipt_number" value="${val(r.receipt_number)}"></div>
    <div><label>小計</label><input type="text" name="subtotal" inputmode="decimal" value="${val(r.subtotal)}"></div>
    <div><label>税</label><input type="text" name="tax" inputmode="decimal" value="${val(r.tax)}"></div>
    <div><label>合計</label><input type="text" name="total" inputmode="decimal" value="${val(r.total)}"></div></div>
    <label>メモ</label><input type="text" name="notes" value="${val(r.notes)}"></div>
  <h2>明細 (${items.length})</h2>
  <p class="muted small">「インボイスに含める」を外した行 (税・袋代・値引きなど) は仕入れ明細にだけ残ります。英語品名は Commercial Invoice に印字されます。箱番号は Packing List 用${packages.length ? ` (登録済み: ${packages.map((p) => p.package_no).join(', ')})` : ''}。</p>
  <div id="items">${items.map(itemCard).join('')}</div>
  <div class="actions"><button type="button" id="add-item" class="secondary small">＋ 明細を手入力で追加</button></div>
  <div class="actions"><button type="submit" name="action" value="save" class="secondary grow">保存</button><button type="submit" name="action" value="confirm" class="grow">保存して全明細を確認済みにする</button></div>
  </form>
  <details class="card"><summary>その他の操作</summary>
    <form data-action="receipt-move"><label>別の案件へ移動</label><select name="shipment_id">${ships.map((x) => `<option value="${x.id}" ${x.id === r.shipment_id ? 'selected' : ''}>${h(x.code)}</option>`).join('')}</select><div class="actions"><button class="small secondary">移動</button></div></form>
    <button class="small danger" data-action="receipt-delete" data-confirm="この領収書と明細を削除します。よろしいですか?">領収書を削除</button>
    ${r.raw_text ? `<details style="margin-top:10px"><summary class="small">貼り付けた元テキスト</summary><pre class="small muted" style="white-space:pre-wrap">${h(r.raw_text)}</pre></details>` : ''}</details>`);
  wireOcr(s.origin_country); wireClipboard(); wireRequired();
  const recalc = () => {
    const sumEl = $('#quick-sum'); if (!sumEl) return;
    const vals = Array.from(document.querySelectorAll('#quick input[data-mirror$="[amount]"]')).map((e) => e.value);
    const total = vals.reduce((a, v) => { const n = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return a + (isNaN(n) ? 0 : n); }, 0);
    sumEl.textContent = fmt(total, r.currency);
    const finalTotal = parseFloat(String(r.total || '').replace(/[^0-9.\-]/g, ''));
    const subtotal = parseFloat(String(r.subtotal || '').replace(/[^0-9.\-]/g, ''));
    const ok = $('#quick-ok'); if (!ok) return;
    const disc = $('#quick-discount');
    if (isNaN(finalTotal)) { ok.textContent = ''; if (disc) disc.hidden = true; return; }
    if (Math.abs(finalTotal - total) < 0.011) { ok.textContent = '✓ 支払額と一致'; ok.className = 'ok-text'; if (disc) disc.hidden = true; }
    else {
      const matchesSub = !isNaN(subtotal) && Math.abs(subtotal - total) < 0.011;
      ok.textContent = matchesSub ? `小計 ${fmt(subtotal, r.currency)} とは一致。最終支払額 ${fmt(finalTotal, r.currency)} との差 ${fmt(total - finalTotal, r.currency)} (値引き)` : `✗ 支払額 ${fmt(finalTotal, r.currency)} と差 ${fmt(total - finalTotal, r.currency)}`;
      ok.className = 'badge danger';
      if (disc) disc.hidden = false;
    }
  };
  document.querySelectorAll('#quick input[data-mirror]').forEach((el) => {
    el.addEventListener('input', () => { const target = document.querySelector(`[name="${el.dataset.mirror}"]`); if (target) { target.value = el.value; target.dispatchEvent(new Event('input')); } el.classList.toggle('is-empty', !el.value.trim()); recalc(); });
  });
  recalc();
  const runHs = async (photos) => {
    const prog = $('[data-hs-progress]'); const label = prog.querySelector('span:last-child'); prog.classList.add('show');
    try {
      const res = await suggestHsCodes(st.ai_api_key, inc.map((it) => ({ id: it.id, description_en: it.description_en, description_raw: it.description_raw, unit: it.unit })), { photos, onProgress: (m) => { label.textContent = m; } });
      const byId = Object.fromEntries(res.items.map((x) => [x.id, x]));
      const updates = [];
      for (const it of inc) {
        const x = byId[it.id]; if (!x || !x.hs6) continue;
        const conf = { high: '高', medium: '中', low: '低' }[x.confidence] || x.confidence;
        const note = `HS 候補 ${x.hs6} (${x.heading}) 確度:${conf} — ${x.reason_ja}${x.question_ja ? ' ／ 確認: ' + x.question_ja : ''}`;
        updates.push({ ...it, hs_code: x.hs6, hs_note: note, description_en: it.description_en || x.description_en || '' });
      }
      if (updates.length) await db.putMany('items', updates);
      flash = { msg: `HS コードの候補を ${updates.length} 行に入れました${res.cost_usd != null ? ` (約 $${res.cost_usd.toFixed(3)})` : ''}。理由を確認して「これで OK」。`, kind: 'info' };
      route();
    } catch (err) { console.error(err); toast(err.message || String(err), 'error', 7000); }
    finally { prog.classList.remove('show'); }
  };
  const prodInput = $('[data-product-photo]');
  if (prodInput) prodInput.addEventListener('change', async () => { const files = Array.from(prodInput.files || []); for (const f of files) await M.savePhoto(id, r.shipment_id, f, 'product'); if (files.length) go(`#/receipts/${id}`, `商品の写真を ${files.length} 枚保存しました`); });
  const hsText = $('[data-hs="text"]'); if (hsText) hsText.addEventListener('click', async () => { const stored = (await M.listPhotos(id)).filter((p) => p.kind === 'product').map((p) => new File([p.blob], 'p.jpg', { type: 'image/jpeg' })); runHs(stored); });
  const hsPhoto = $('[data-hs="photo"]'); if (hsPhoto) hsPhoto.addEventListener('change', () => { const files = Array.from(hsPhoto.files || []); if (files.length) runHs(files); hsPhoto.value = ''; });
  wireAi(async (res, files) => {
    if (items.length && !confirm('現在の明細を AI の読み取り結果で置き換えます。よろしいですか?')) return;
    await db.put('receipts', { ...(await db.get('receipts', id)), source: 'ai', extraction_json: res.raw, extraction_model: res.model, cost_usd: res.cost_usd });
    await M.applyParsed(id, res.parsed);
    for (const f of files || []) { try { await M.savePhoto(id, r.shipment_id, f, 'receipt'); } catch (e) { console.warn('photo not saved', e); } }
    go(`#/receipts/${id}`, `AI が ${res.parsed.items.filter((i) => i.is_product).length} 行の明細を読み取りました${costText(res.cost_usd)}。原本と照合してください。`);
  });
  $('#add-item').addEventListener('click', () => {
    const list = $('#items'); const idx = list.querySelectorAll('.item').length;
    const div = document.createElement('div'); div.innerHTML = itemCard({ id: '', description_raw: '', description_en: '', qty: '', unit: '', unit_price: '', amount: '', hs_code: '', package_no: '', include_in_invoice: true, confirmed: false, notes: '' }, idx);
    list.appendChild(div.firstElementChild); div.remove && null;
    list.lastElementChild.querySelector('input[type=text]').focus();
  });
}

async function viewPaste(query) {
  setHeader('文字から領収書を作る', '#/'); setNav('home');
  const ships = (await M.listShipments()).filter((x) => x.status !== 'closed');
  const text = query.get('text') || '';
  render(`<div class="card"><form data-action="paste-create"><label>登録する案件</label><select name="shipment_id">${ships.map((x) => `<option value="${x.id}">${h(x.code)} ${h(x.title)}</option>`).join('')}</select>
    <div class="actions"><button type="button" class="secondary block" data-clip>📋 コピーした文字をここに貼り付ける</button></div>
    <textarea name="text" class="paste">${h(text)}</textarea><div class="actions"><button type="submit" class="block">明細に変換</button></div></form>
    ${ships.length ? '' : '<p class="muted small">案件がありません。先に「新規案件」を作ってください。</p>'}</div>`);
  wireClipboard();
}

// PC side: paste the API key, get a QR code that the iPhone camera opens (nothing is sent anywhere:
// the key travels only inside the QR / URL fragment, which browsers never send to the server).
async function viewKeyQr() {
  setHeader('API キーを iPhone に渡す (QR)', '#/settings'); setNav('settings');
  render(`<div class="card"><p class="small">PC のブラウザでこの画面を開き、Claude の API キーを下に貼り付けると QR コードが出ます。iPhone の <strong>カメラ</strong> でそれを読み取り、出てきたリンクを開くと「キーをコピー」ボタンが表示されます。キーはどこにも送信されません。</p>
    <label>API キー</label><input type="text" id="qr-key" autocomplete="off" placeholder="sk-ant-…"><div class="actions"><button type="button" class="block" id="qr-make">QR コードを作る</button></div>
    <div id="qr-out" style="text-align:center;margin-top:12px"></div></div>`);
  $('#qr-make').addEventListener('click', async () => {
    const key = ($('#qr-key').value || '').trim(); if (!key) { toast('キーを貼り付けてください', 'error'); return; }
    if (!globalThis.qrcode) await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'vendor/qrcode.js'; sc.onload = res; sc.onerror = rej; document.head.appendChild(sc); });
    const url = new URL(location.href); url.hash = '#/setkey?key=' + encodeURIComponent(key);
    try {
      const q = globalThis.qrcode(0, 'M'); q.addData(url.toString()); q.make();
      $('#qr-out').innerHTML = q.createSvgTag({ cellSize: 4, margin: 8, scalable: true }) + '<p class="muted small">iPhone のカメラをかざす → 上に出る黄色のリンクをタップ → 「キーをコピー」</p>';
      const svg = $('#qr-out svg'); if (svg) { svg.style.width = '320px'; svg.style.maxWidth = '100%'; svg.style.height = 'auto'; svg.style.background = '#fff'; }
    } catch (e) { toast('QR を作れませんでした: ' + e.message, 'error'); }
  });
}

// iPhone side (opened from the QR): copy the key into the clipboard, or save it into this browser's app data.
async function viewSetKey(query) {
  setHeader('API キーの受け取り', '#/settings'); setNav('settings');
  const key = (query.get('key') || '').trim();
  try { history.replaceState(null, '', location.pathname + '#/setkey'); } catch { /* ignore */ }
  if (!key) return render('<div class="card">キーが含まれていません。PC 側で QR コードを作り直してください。</div>');
  const masked = key.slice(0, 12) + '…' + key.slice(-4);
  render(`<div class="card"><p>API キーを受け取りました: <code>${h(masked)}</code></p>
    <p class="small muted">この画面が <strong>Safari</strong> で開いている場合は「キーをコピー」を押し、ホーム画面の FOREST Inv を開いて 設定 → AI 読み取りの欄に <strong>ペースト</strong> → 保存 → 接続テスト。<br>この画面自体が FOREST Inv (ホーム画面のアプリ) で開いているなら「このアプリに保存」だけで完了です。</p>
    <div class="actions"><button type="button" class="block" id="key-copy">📋 キーをコピー</button></div>
    <div class="actions"><button type="button" class="secondary block" id="key-save">このアプリに保存</button></div>
    <textarea id="key-text" class="paste" readonly style="min-height:80px">${h(key)}</textarea><p class="muted small">コピーできない場合は上の欄を長押し → すべて選択 → コピー。</p></div>`);
  $('#key-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(key); toast('コピーしました。FOREST Inv の設定画面でペーストしてください。', 'info', 6000); } catch { $('#key-text').select(); toast('欄を長押しして「すべて選択」→「コピー」してください。', 'error', 6000); } });
  $('#key-save').addEventListener('click', async () => { const st = await M.getSettings(); st.ai_api_key = key; await M.saveSettings(st); go('#/settings', 'API キーを保存しました。「接続テスト」で確認してください。'); });
}

async function viewStores() {
  setHeader('店舗 (仕入れ先)', '#/'); setNav('stores');
  const receipts = await db.all('receipts');
  const groups = {};
  for (const r of receipts) { const k = r.store_name || '(店舗不明)'; (groups[k] ||= { name: r.store_name, country: r.store_country, count: 0 }).count += 1; if (r.store_country) groups[k].country = r.store_country; }
  const list = Object.values(groups).sort((a, b) => (a.country || '').localeCompare(b.country || '') || (a.name || '').localeCompare(b.name || ''));
  render(`<p class="muted small">領収書から読み取った店舗名がここに集まります。表記ゆれ (同じ店が別名で登録) は名前を揃えて保存すると、その店の領収書すべてに反映されます。</p>
    ${list.map((g) => `<details class="card"><summary>${h(g.name) || '(店舗不明)'} <span class="muted small" style="margin-left:8px">${h(M.countryName(g.country)) || '国不明'} · 領収書 ${g.count}</span></summary>
      <form data-action="store-rename" data-old="${val(g.name)}"><label>店舗名</label><input type="text" name="name" value="${val(g.name)}" required><label>国</label><select name="country">${countryOptions(g.country, '— 不明 —')}</select>
      <div class="actions"><button class="small secondary">保存</button></div></form></details>`).join('') || '<div class="card muted">まだ店舗がありません。</div>'}`);
}

async function viewSettings() {
  setHeader('設定', '#/'); setNav('settings');
  const st = await M.getSettings(); const imp = st.importer;
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : null;
  const est = navigator.storage?.estimate ? await navigator.storage.estimate() : null;
  const counts = { shipments: (await db.all('shipments')).length, receipts: (await db.all('receipts')).length, items: (await db.all('items')).length };
  render(`<form data-action="settings-save"><div class="card"><h2 style="margin-top:0">輸入者 (Consignee / Importer)</h2>
    <label class="req">英語社名</label><input type="text" name="name" data-req value="${val(imp.name)}"><label>日本語社名</label><input type="text" name="name_ja" value="${val(imp.name_ja)}">
    <label class="req">英語住所 (改行で複数行)</label><textarea name="address_lines" data-req>${val(imp.address_lines.join('\n'))}</textarea>
    <div class="grid2"><div><label>会社電話</label><input type="text" name="phone" value="${val(imp.phone)}"></div><div><label>携帯電話</label><input type="text" name="mobile" value="${val(imp.mobile)}"></div></div>
    <label>メール</label><input type="text" name="email" value="${val(imp.email)}"><label class="req">担当者 (英語表記)</label><input type="text" name="contact_person" data-req value="${val(imp.contact_person)}">
    <label>既定の発送方法</label><input type="text" name="shipping_method" value="${val(st.shipping_method)}"><label>関税・税の文言 (書類に印字)</label><input type="text" name="duties_text" value="${val(st.duties_text)}">
    <label>新しい案件に最初から入れる Incoterms</label><select name="default_incoterm">${M.INCOTERMS.map((t) => `<option value="${t}" ${t === (st.default_incoterm || 'DAP') ? 'selected' : ''}>${t}</option>`).join('')}</select>
    <label>新しい案件に最初から入れる発送者 (Shipper) 名</label><input type="text" name="default_exporter_name" value="${val(st.default_exporter_name)}">
    <label>同・発送者の住所 (毎回同じ場合のみ)</label><textarea name="default_exporter_address">${val(st.default_exporter_address)}</textarea>
    <div class="actions"><button type="submit" class="block">保存</button></div></div></form>
  <div class="card"><h2 style="margin-top:0">🧾 手書きレシート用紙 (納品書をもらえない店用)</h2>
    <p class="muted small">品名が英語で印刷された用紙を PDF で作り、出発前に何枚か印刷して持っていきます。相手は数量・金額を書いてサインするだけ。帰国後はその紙を AI 読み取りにかけます。品名は 1 行 1 品目で、よく買うものに書き換えてください。</p>
    <form data-action="pad-make"><label>印刷する品名 (英語、1 行 1 つ)</label><textarea name="pad_items" style="min-height:140px">${val((st.pad_items || []).join('\n'))}</textarea>
      <label>大きさ</label><select name="pad_size"><option value="card1">名刺 1 枚ずつ (91×55 mm のページ、最低限の欄だけ) — 会社の名刺用紙に 1 枚ずつ印刷・おすすめ</option><option value="card">名刺用紙 A4 10 面シート (91×55 mm × 10)</option><option value="quarter">小 (A4 を 4 分割・品名は先頭 7 行を印刷) — 露店・少量向け</option><option value="full">大 (A4 1 枚に 1 枚、品名は全行) — 卸など品数が多いとき</option></select>
      <div class="grid2"><div><label>用紙 (大・小のとき)</label><select name="paper"><option value="A4">A4</option><option value="Letter">US Letter</option></select></div><div><label>枚数 (名刺 1 枚ずつ = 名刺の枚数、それ以外 = 用紙の枚数)</label><input type="number" name="copies" value="10" min="1" max="100"></div></div>
      <p class="muted small">「名刺 1 枚ずつ」は PDF の 1 ページが名刺 1 枚 (91×55 mm) です。プリンターの用紙サイズを「名刺 (91×55 mm)」か「ユーザー定義 91×55 mm」にし、拡大縮小なし (100%) で、名刺を手差しで 1 枚ずつ印刷してください。「名刺用紙 A4 10 面シート」は市販の 10 面名刺用紙 (A-one 51002 など、上余白 11 mm・左余白 14 mm の 2 列×5 段) に合わせています。プリント時は「用紙に合わせる」をオフ (100%) にしてください。名刺サイズには品名の印刷リストは入らないので、品名は手書きです。「小」は印刷後に点線で 4 つに切ります。品名リストは上の欄の順に使われます。</p>
      <div class="actions"><button type="submit" class="block">用紙の PDF を作る (共有 / 印刷)</button></div></form></div>
  <div class="card"><h2 style="margin-top:0">🤖 AI 読み取り (有料・使った分だけ)</h2>
    <p class="muted small">Claude API キーを入れると、手書きやかすれたレシートも写真から読み取れます。費用は 1 枚あたり数円〜十数円 (写真の大きさと明細の量による) で、月額はありません。キーはこの iPhone の中にだけ保存されます。</p>
    <details><summary class="small">API キーの取り方 (PC で 5 分)</summary><ol class="small" style="padding-left:20px">
      <li>platform.claude.com を開き、アカウントを作る (claude.ai とは別の「開発者向け」アカウント)</li>
      <li>左メニュー <strong>Billing</strong> でカードを登録し、前払いクレジットを入れる (まず $5〜10 で十分)</li>
      <li>左メニュー <strong>API Keys</strong> → <strong>Create Key</strong> → 表示された <code>sk-ant-…</code> をコピー (この画面を閉じると二度と表示されません)</li>
      <li>下の欄に貼り付けて保存 → 「接続テスト」</li></ol>
      <p class="small">PC で作ったキーを iPhone に渡すには: PC のブラウザで <strong>このアプリの「設定 → QR で渡す」</strong> を開いてキーを貼る → iPhone のカメラで QR を読む → 「キーをコピー」。</p></details>
    <div class="actions"><a class="btn secondary small" href="#/key-qr">QR で渡す (PC で開く)</a></div>
    <form data-action="ai-save"><label>Claude API キー</label><input type="password" name="ai_api_key" value="${val(st.ai_api_key || '')}" autocomplete="off" placeholder="sk-ant-…">
      <div class="actions"><button type="submit" class="secondary grow">保存</button><button type="button" class="secondary grow" data-action="ai-test">接続テスト</button>${st.ai_api_key ? '<button type="button" class="danger small" data-action="ai-clear">削除</button>' : ''}</div></form>
    <p class="muted small">モデル: ${AI_MODEL}。使った量は platform.claude.com の Usage で確認できます。</p></div>
  <div class="card"><h2 style="margin-top:0">バックアップ</h2>
    <p class="muted small">データはこの iPhone の中だけにあります (案件 ${counts.shipments} / 領収書 ${counts.receipts} / 明細 ${counts.items})。機種変更や紛失に備えて、定期的に書き出して iCloud Drive などに保存してください。</p>
    <div class="actions"><button class="secondary grow" data-action="backup-export">📤 バックアップを書き出す</button></div>
    <label>バックアップを読み込む (JSON)</label><input type="file" id="backup-file" accept="application/json,.json">
    <div class="actions"><button class="secondary small" data-action="backup-import" data-mode="merge">追加して取り込む</button><button class="danger small" data-action="backup-import" data-mode="replace" data-confirm="この iPhone のデータをすべて置き換えます。よろしいですか?">置き換えて取り込む</button></div>
    <label>設定ファイルを読み込む (輸入者情報のみ)</label><input type="file" id="settings-file" accept="application/json,.json"><div class="actions"><button class="secondary small" data-action="settings-import">設定を取り込む</button></div></div>
  <div class="card"><h2 style="margin-top:0">ショートカット「レシート読取」の作り方 (1 回だけ・2 分)</h2>
    <p class="muted small">iPhone 標準の文字認識 (精度が高い) を、撮影するだけで使えるようにします。「ショートカット」アプリで次のとおり作ります。</p>
    <ol class="small" style="padding-left:20px">
      <li><strong>ショートカット</strong> アプリ → 右上 <strong>＋</strong></li>
      <li>「アクションを追加」で <strong>「写真を撮る」</strong> を検索して追加 (プレビューを表示: オフ)</li>
      <li>続けて <strong>「画像からテキストを抽出」</strong> を追加 (入力は「写真」のまま)</li>
      <li>続けて <strong>「クリップボードにコピー」</strong> を追加</li>
      <li>続けて <strong>「通知を表示」</strong> を追加し、本文に「コピーしました。FOREST Inv で貼り付けてください」</li>
      <li>上の名前を <strong>レシート読取</strong> にして完了。ホーム画面に追加 (ⓘ → ホーム画面に追加) しておくと便利</li></ol>
    <p class="muted small">使い方: ホーム画面の「レシート読取」→ 撮影 → 自動で文字がコピーされる → FOREST Inv の「領収書を追加」→ <strong>「コピーした文字をここに貼り付ける」</strong> → 明細に変換。</p></div>
  <div class="card"><h2 style="margin-top:0">このアプリについて</h2>
    <dl class="kv"><dt>バージョン</dt><dd>${APP_VERSION}</dd><dt>保存の保護</dt><dd>${persisted === null ? '不明' : persisted ? '有効 (自動削除されにくい)' : '通常'}</dd>
    <dt>使用容量</dt><dd>${est ? `${Math.round((est.usage || 0) / 1024)} KB` : '不明'}</dd></dl>
    <p class="muted small">ホーム画面に追加して使うと、Safari の一時データ削除の対象になりにくくなります。</p>
    <details><summary class="small">すべてのデータを削除</summary><button class="danger small" data-action="wipe" data-confirm="この iPhone 上のすべての案件・領収書・設定を削除します。元に戻せません。よろしいですか?">削除する</button></details></div>`);
  wireRequired();
}

// ----------------------------------------------------------------------------- actions
function formRows(fd) {
  const rows = {};
  for (const [k, v] of fd.entries()) { const m = k.match(/^items\[(\d+)\]\[(\w+)\]$/); if (m) (rows[m[1]] ||= {})[m[2]] = v; }
  return Object.keys(rows).sort((a, b) => a - b).map((k) => { const r = rows[k]; return { ...r, include_in_invoice: r.include_in_invoice === 'on', confirmed: r.confirmed === 'on', delete: r.delete === 'on' }; });
}

async function generateDocument(shipmentId, docType, paper) {
  busy(true, '書類を作成中…');
  try {
    const version = await M.nextVersion(shipmentId, docType);
    const data = await M.buildInvoiceData(shipmentId, version);
    const safe = data.shipment_code.replace(/[^A-Za-z0-9_-]/g, '_');
    const draft = data.is_draft ? '_DRAFT' : '';
    let bytes, filename, mime;
    if (docType === 'excel') { bytes = buildWorkbook(data); filename = `${safe}_documents_v${version}${draft}.xlsx`; mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'; }
    else if (docType === 'commercial_invoice') { bytes = await renderCommercialInvoice(data, paper); filename = `${safe}_commercial_invoice_v${version}_${paper}${draft}.pdf`; mime = 'application/pdf'; }
    else if (docType === 'both') {
      const { PDFDocument } = globalThis.PDFLib;
      const inv = await PDFDocument.load(await renderCommercialInvoice(data, paper)); const pl = await PDFDocument.load(await renderPackingList(data, paper));
      const merged = await PDFDocument.create(); merged.setTitle(`Commercial Invoice & Packing List ${data.invoice_no}`);
      for (const src of [inv, pl]) { const pages = await merged.copyPages(src, src.getPageIndices()); pages.forEach((pg) => merged.addPage(pg)); }
      bytes = await merged.save(); filename = `${safe}_invoice_packing_list_v${version}_${paper}${draft}.pdf`; mime = 'application/pdf';
    }
    else { bytes = await renderPackingList(data, paper); filename = `${safe}_packing_list_v${version}_${paper}${draft}.pdf`; mime = 'application/pdf'; }
    const summary = data.totals.map((t) => `${t.currency} ${fmt(t.amount, t.currency)}`).join(', ') || 'no lines';
    const rec = { id: db.newId(), shipment_id: shipmentId, doc_type: docType, version, paper: docType === 'excel' ? '' : paper, filename, mime, bytes: bytes instanceof Uint8Array ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes, is_draft: data.is_draft, summary, created_at: db.now() };
    await db.put(db.FILE_STORE, rec);
    busy(false);
    const how = await shareOrDownload(rec.bytes, filename, mime);
    return { rec, how };
  } finally { busy(false); }
}

async function handleSubmit(e) {
  const form = e.target.closest('form[data-action]'); if (!form) return;
  e.preventDefault();
  if (form.dataset.confirm && !confirm(form.dataset.confirm)) return;
  const fd = new FormData(form); const action = form.dataset.action;
  const submitter = e.submitter; const btnAction = submitter && submitter.name === 'action' ? submitter.value : null;
  const hash = location.hash;
  const sid = (hash.match(/#\/shipments\/([^/]+)/) || [])[1];
  const rid = (hash.match(/#\/receipts\/([^/]+)/) || [])[1];
  try {
    switch (action) {
      case 'shipment-create': { const s = await M.createShipment({ code: fd.get('code').trim(), origin_country: fd.get('origin_country'), title: fd.get('title').trim(), notes: fd.get('notes').trim() }); go(`#/shipments/${s.id}`, '案件を作成しました。次に領収書を追加してください。'); break; }
      case 'shipment-save': { const patch = {}; for (const k of ['title', 'origin_country', 'destination_country', 'status', 'shipping_method', 'incoterm', 'exporter_name', 'exporter_address', 'exporter_contact', 'carrier', 'tracking_no', 'ship_date', 'invoice_no', 'invoice_date', 'notes']) patch[k] = (fd.get(k) || '').trim();
        patch.incoterm_confirmed = fd.get('incoterm_confirmed') === 'on' && !!patch.incoterm; await M.updateShipment(sid, patch); go(`#/shipments/${sid}`, '案件情報を保存しました'); break; }
      case 'shipment-delete': { if (fd.get('confirm') !== 'DELETE') { toast('削除するには DELETE と入力してください', 'error'); return; } await M.deleteShipment(sid); go('#/', '案件を削除しました'); break; }
      case 'package-save': { await M.savePackage(sid, Object.fromEntries(fd.entries())); go(`#/shipments/${sid}`, '梱包情報を保存しました'); break; }
      case 'doc-generate': { const { rec, how } = await generateDocument(sid, fd.get('doc_type'), fd.get('paper')); go(`#/shipments/${sid}`, `${M.DOC_TYPES[rec.doc_type]} Rev.${rec.version} を作成しました${rec.is_draft ? ' ※未確認事項があるため DRAFT 表示です' : ''}${how === 'downloaded' ? ' (ダウンロードしました)' : ''}`); break; }
      case 'receipt-paste': { const text = fd.get('text'); if (!text.trim()) { toast('貼り付けるテキストが空です', 'error'); return; }
        try { const r = await M.createReceiptFromText(sid, text); const n = (await db.byIndex('items', 'receipt_id', r.id)).filter((i) => i.include_in_invoice).length; go(`#/receipts/${r.id}`, n ? `テキストから ${n} 行の明細を作成しました。原本と照合してください。` : '金額付きの行が見つかりませんでした。明細を手入力してください。', n ? 'info' : 'error'); }
        catch (err) { if (err.duplicate) go(`#/receipts/${err.duplicate.id}`, '同じ内容のテキストは既に登録されています (重複登録を防ぎました)。', 'error'); else throw err; } break; }
      case 'paste-create': { const text = fd.get('text'); const target = fd.get('shipment_id'); if (!text.trim() || !target) { toast('案件と文字を入れてください', 'error'); return; }
        try { const r = await M.createReceiptFromText(target, text); go(`#/receipts/${r.id}`, '明細を作成しました。原本と照合してください。'); }
        catch (err) { if (err.duplicate) go(`#/receipts/${err.duplicate.id}`, '同じ内容のテキストは既に登録されています。', 'error'); else throw err; } break; }
      case 'receipt-reparse': { const text = fd.get('text'); if (!text.trim()) { toast('貼り付けるテキストが空です', 'error'); return; }
        const { parseReceiptText, fingerprint } = await import('./textparse.js'); const r = await db.get('receipts', rid);
        await db.put('receipts', { ...r, raw_text: text, fingerprint: await fingerprint(text), source: 'paste' }); await M.applyParsed(rid, parseReceiptText(text)); go(`#/receipts/${rid}`, '明細を作成しました。原本と照合してください。'); break; }
      case 'receipt-save': { const fields = {}; for (const k of ['store_name', 'store_country', 'purchase_date', 'currency', 'receipt_number', 'subtotal', 'tax', 'total', 'notes']) fields[k] = (fd.get(k) || '').trim();
        const r = await M.saveReceipt(rid, fields, formRows(fd), { confirm: btnAction === 'confirm' });
        if (btnAction === 'confirm') go(`#/shipments/${r.shipment_id}`, '領収書を確認済みにしました'); else go(`#/receipts/${rid}`, '保存しました'); break; }
      case 'receipt-move': { await M.moveReceipt(rid, fd.get('shipment_id')); go(`#/receipts/${rid}`, '別の案件に移動しました'); break; }
      case 'store-rename': { const old = form.dataset.old; const name = fd.get('name').trim(); const country = fd.get('country');
        const rs = (await db.all('receipts')).filter((r) => (r.store_name || '') === old); await db.putMany('receipts', rs.map((r) => ({ ...r, store_name: name, store_country: country }))); go('#/stores', `${rs.length} 件の領収書の店舗を更新しました`); break; }
      case 'pad-make': { const st = await M.getSettings(); st.pad_items = (fd.get('pad_items') || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean); await M.saveSettings(st);
        busy(true, '用紙を作成中…'); try { const n = Math.max(1, Math.min(30, Number(fd.get('copies') || 3))); const paper = fd.get('paper') || 'A4';
          const kind = fd.get('pad_size') || 'card1';
          const bytes = kind === 'full' ? await renderReceiptPad(st, { paper, copies: n }) : kind === 'quarter' ? await renderReceiptPadQuarter(st, { paper, sheets: n }) : await renderReceiptCards(st, { sheets: n, single: kind === 'card1' });
          busy(false); await shareOrDownload(bytes, `purchase_receipt_${kind === 'full' ? 'large_' + paper : kind === 'quarter' ? 'small_' + paper : kind === 'card1' ? 'business_card_91x55' : 'business_card_A4_10up'}.pdf`, 'application/pdf'); } finally { busy(false); } break; }
      case 'ai-save': { const st = await M.getSettings(); st.ai_api_key = (fd.get('ai_api_key') || '').trim(); await M.saveSettings(st); go('#/settings', st.ai_api_key ? 'API キーを保存しました。「接続テスト」で確認してください。' : 'API キーを削除しました'); break; }
      case 'settings-save': { const st = await M.getSettings(); st.importer = { ...st.importer, name: fd.get('name').trim(), name_ja: fd.get('name_ja').trim(), address_lines: fd.get('address_lines').split(/\r?\n/).map((x) => x.trim()).filter(Boolean), phone: fd.get('phone').trim(), mobile: fd.get('mobile').trim(), email: fd.get('email').trim(), contact_person: fd.get('contact_person').trim() };
        st.shipping_method = fd.get('shipping_method').trim(); st.duties_text = fd.get('duties_text').trim();
        st.default_incoterm = fd.get('default_incoterm') || 'DAP'; st.default_exporter_name = (fd.get('default_exporter_name') || '').trim(); st.default_exporter_address = (fd.get('default_exporter_address') || '').trim(); await M.saveSettings(st); go('#/settings', '設定を保存しました'); break; }
      default: break;
    }
  } catch (err) { console.error(err); toast(err.message || String(err), 'error', 6000); }
}

async function handleClick(e) {
  const el = e.target.closest('[data-action]'); if (!el || el.tagName === 'FORM') return;
  if (el.closest('form') && el.type === 'submit') return; // handled by submit
  e.preventDefault();
  if (el.dataset.confirm && !confirm(el.dataset.confirm)) return;
  const hash = location.hash; const sid = (hash.match(/#\/shipments\/([^/]+)/) || [])[1]; const rid = (hash.match(/#\/receipts\/([^/]+)/) || [])[1];
  try {
    switch (el.dataset.action) {
      case 'resolve-issue': await M.resolveIssue(el.dataset.id); route(); break;
      case 'package-delete': if (confirm('この梱包を削除しますか?')) { await M.deletePackage(el.dataset.id); route(); } break;
      case 'receipt-manual': { const r = await M.createReceipt(sid, { source: 'manual' }); go(`#/receipts/${r.id}`, '空の領収書を作りました。情報と明細を入力してください。'); break; }
      case 'consolidate': {
        const desc = prompt('インボイスに載せる英語の品名 (1 行にまとめます)', 'Natural quartz crystals, assorted (smoky, clear, golden, aura), rough');
        if (desc === null) return;
        const res = await M.consolidateReceipt(rid, { description: desc.trim() });
        go(`#/receipts/${rid}`, `${res.count} 行を 1 行にまとめました${res.lbs ? ` (重量合計 約 ${Math.round(res.lbs * 100) / 100} lb)` : ''}。数量・金額を確認して「これで OK」。`); break; }
      case 'photo-delete': { if (confirm('この写真を削除しますか?')) { await M.deletePhoto(el.dataset.id); route(); } break; }
      case 'check-export': { const scope = el.dataset.scope || 'all'; busy(true, 'チェック用ファイルを作成中…'); try { const pkg = await M.buildCheckPackage(sid, { scope }); if (!pkg.receipts.length) { busy(false); toast('未チェックの伝票はありません。', 'info'); break; } const sh = await db.get('shipments', sid); const name = `forest-check-${sh.code.replace(/[^A-Za-z0-9_-]/g, '_')}-${pkg.exported_at.slice(0, 10)}${scope === 'unreviewed' ? '-new' : ''}.json`; busy(false); await shareOrDownload(new TextEncoder().encode(JSON.stringify(pkg)), name, 'application/json'); toast('Claude とのチャットにこのファイルを添付して「チェックして」と送ってください。', 'info', 8000); } finally { busy(false); } break; }
      case 'fix-import': { const f = $('#fix-file').files[0]; if (!f) { toast('修正ファイルを選んでください', 'error'); return; } const n = await M.applyFixFile(JSON.parse(await f.text())); go(`#/shipments/${sid}`, `修正を取り込みました (${n} 件)。チェックリストを確認して書類を作成してください。`); break; }
      case 'prorate': { const res = await M.prorateToTotal(rid); go(`#/receipts/${rid}`, res.changed ? `${res.changed} 行を支払額 ${fmt(res.total)} に合わせて按分しました (定価合計 ${fmt(res.lineSum)})。` : 'すでに支払額と一致しています。'); break; }
      case 'merge-same': { const res = await M.mergeSameDescription(rid); go(`#/receipts/${rid}`, res.lines ? `同じ品名 ${res.merged} 行を ${res.lines} 行に合算しました。数量・金額を確認して「これで OK」。` : '合算できる同名の行はありません。'); break; }
      case 'unconsolidate': { const n = await M.unconsolidateReceipt(rid); go(`#/receipts/${rid}`, `まとめを解除しました (${n} 行)`); break; }
      case 'receipt-delete': { const r = await db.get('receipts', rid); await M.deleteReceipt(rid); go(`#/shipments/${r.shipment_id}`, '領収書を削除しました'); break; }
      case 'doc-open': { const d = await db.get(db.FILE_STORE, el.dataset.id); await shareOrDownload(d.bytes, d.filename, d.mime); break; }
      case 'backup-export': { const b = await exportBackup(); const name = `forest-invoice-backup-${b.exported_at.slice(0, 10)}.json`; await shareOrDownload(new TextEncoder().encode(JSON.stringify(b, null, 1)), name, 'application/json'); break; }
      case 'backup-import': { const f = $('#backup-file').files[0]; if (!f) { toast('ファイルを選んでください', 'error'); return; } const res = await importBackup(JSON.parse(await f.text()), { mode: el.dataset.mode }); go('#/', `バックアップを取り込みました (案件 ${res.counts.shipments} / 領収書 ${res.counts.receipts})`); break; }
      case 'settings-import': { const f = $('#settings-file').files[0]; if (!f) { toast('ファイルを選んでください', 'error'); return; } await importSettings(JSON.parse(await f.text())); go('#/settings', '設定を取り込みました'); break; }
      case 'ai-test': { const key = ($('input[name=ai_api_key]').value || '').trim(); if (!key) { toast('API キーを入れてください', 'error'); return; }
        busy(true, '接続テスト中…'); try { const r = await testKey(key); busy(false); toast(`接続できました (${r.model})。写真から読み取れます。`, 'info', 6000); } catch (err) { busy(false); toast(err.message || String(err), 'error', 8000); } break; }
      case 'ai-clear': { const st = await M.getSettings(); st.ai_api_key = ''; await M.saveSettings(st); go('#/settings', 'API キーを削除しました'); break; }
      case 'wipe': await db.clearAll(); go('#/', 'すべてのデータを削除しました'); break;
      default: break;
    }
  } catch (err) { console.error(err); toast(err.message || String(err), 'error', 6000); }
}

// ----------------------------------------------------------------------------- router
async function route() {
  const hash = location.hash || '#/';
  const [pathPart, queryPart] = hash.split('?');
  const query = new URLSearchParams(queryPart || '');
  const p = pathPart.slice(2).split('/').filter(Boolean);
  try {
    if (!p.length) return await viewHome();
    if (p[0] === 'paste') return await viewPaste(query);
    if (p[0] === 'key-qr') return await viewKeyQr();
    if (p[0] === 'setkey') return await viewSetKey(query);
    if (p[0] === 'shipments' && p[1] === 'new') return await viewShipmentNew();
    if (p[0] === 'shipments' && p[2] === 'edit') return await viewShipmentEdit(p[1]);
    if (p[0] === 'shipments' && p[2] === 'receipts' && p[3] === 'new') return await viewReceiptNew(p[1]);
    if (p[0] === 'shipments' && p[1]) return await viewShipment(p[1]);
    if (p[0] === 'receipts' && p[1]) return await viewReceipt(p[1]);
    if (p[0] === 'stores') return await viewStores();
    if (p[0] === 'settings') return await viewSettings();
    render('<div class="card">ページが見つかりません <a href="#/">案件一覧へ</a></div>');
  } catch (err) { console.error(err); render(`<div class="flash error">エラー: ${h(err.message || err)}</div>`); }
}

window.addEventListener('hashchange', route);
document.addEventListener('submit', handleSubmit);
document.addEventListener('click', handleClick);
window.addEventListener('load', async () => {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  await db.requestPersistence();
  route();
});
