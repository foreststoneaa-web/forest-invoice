// Domain logic: defaults, derived data, checklist and the document data model.
import * as db from './db.js';
import { parseDecimal, sum, fmt, fmtQty } from './money.js';
import { parseReceiptText, fingerprint } from './textparse.js';

export const COUNTRIES = {
  US: { name: 'United States', currency: 'USD' }, TH: { name: 'Thailand', currency: 'THB' }, CN: { name: 'China', currency: 'CNY' },
  HK: { name: 'Hong Kong', currency: 'HKD' }, KR: { name: 'Korea', currency: 'KRW' }, TW: { name: 'Taiwan', currency: 'TWD' },
  VN: { name: 'Vietnam', currency: 'VND' }, JP: { name: 'Japan', currency: 'JPY' },
};
export const INCOTERMS = ['DDP', 'DAP', 'DPU', 'EXW', 'FCA', 'CPT', 'CIP', 'FOB', 'CFR', 'CIF'];
export const CURRENCIES = ['USD', 'THB', 'CNY', 'HKD', 'KRW', 'TWD', 'VND', 'JPY', 'EUR', 'GBP'];
export const STATUS_LABEL = { open: '進行中', shipped: '発送済', closed: '完了' };
export const DOC_TYPES = { both: 'Invoice + Packing List (PDF)', commercial_invoice: 'Commercial Invoice', packing_list: 'Packing List', excel: 'Excel' };

export const DEFAULT_SETTINGS = {
  id: 'settings',
  importer: { name: 'FOREST.inc', name_ja: '株式会社FOREST', address_lines: [], country: 'Japan', phone: '', mobile: '', email: '', contact_person: 'SHINICHI IKUTA' },
  shipping_method: 'Door-to-Door',
  duties_text: 'Import duties and consumption tax paid by the importer (Japan side)',
  destination_country: 'JP',
  ai_api_key: '',
  default_incoterm: 'DAP',
  default_exporter_name: 'SHINICHI IKUTA (FOREST.inc)',
  default_exporter_address: '',
  pad_items: [
    'Crystal / mineral specimen (rough, natural)', 'Crystal point / cluster (polished)', 'Tumbled stones (bag)', 'Loose gemstones / beads',
    'Stone bead bracelet', 'Silver ring', 'Silver pendant / necklace', 'Silver earrings', 'Jewelry (other, state material)',
    'Pottery / ceramic', 'Textile / blanket / clothing', 'Leather goods / bag', 'Wood carving / handicraft', 'Fossil / shell / decorative item',
  ],
};

export const countryName = (c) => (COUNTRIES[c] ? COUNTRIES[c].name : c || '');

export async function getSettings() {
  const s = await db.get('settings', 'settings');
  return { ...DEFAULT_SETTINGS, ...(s || {}), importer: { ...DEFAULT_SETTINGS.importer, ...((s && s.importer) || {}) } };
}
export async function saveSettings(s) { return db.put('settings', { ...s, id: 'settings' }); }

// ------------------------------------------------------------------ shipments
export async function listShipments() {
  const [ships, receipts, items, issues] = await Promise.all([db.all('shipments'), db.all('receipts'), db.all('items'), db.all('issues')]);
  const byShip = {};
  for (const r of receipts) (byShip[r.shipment_id] ||= []).push(r);
  const receiptShip = Object.fromEntries(receipts.map((r) => [r.id, r.shipment_id]));
  const out = ships.map((s) => {
    const rs = byShip[s.id] || [];
    const its = items.filter((i) => receiptShip[i.receipt_id] === s.id && i.include_in_invoice);
    return { ...s, receipt_count: rs.length, unconfirmed_items: its.filter((i) => !i.confirmed).length,
      open_issues: issues.filter((i) => i.shipment_id === s.id && !i.resolved).length };
  });
  const order = { open: 0, shipped: 1, closed: 2 };
  return out.sort((a, b) => (order[a.status] - order[b.status]) || (b.created_at || '').localeCompare(a.created_at || ''));
}

export async function suggestCode(country) {
  const d = new Date();
  const prefix = `${country}-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}-`;
  const ships = await db.all('shipments');
  let n = 1;
  for (const s of ships) { if (s.code.startsWith(prefix)) { const m = s.code.match(/-(\d+)$/); if (m) n = Math.max(n, Number(m[1]) + 1); } }
  return `${prefix}${String(n).padStart(2, '0')}`;
}

export async function createShipment({ code, origin_country, title, notes }) {
  const settings = await getSettings();
  const existing = (await db.all('shipments')).find((s) => s.code === code);
  if (existing) throw new Error(`案件コード ${code} は既に使われています`);
  const s = { id: db.newId(), code, title: title || '', origin_country, destination_country: settings.destination_country || 'JP', status: 'open',
    shipping_method: settings.shipping_method || 'Door-to-Door', incoterm: settings.default_incoterm || 'DAP', incoterm_confirmed: !!(settings.default_incoterm || 'DAP'), carrier: '', tracking_no: '', ship_date: '',
    invoice_no: '', invoice_date: '', exporter_name: settings.default_exporter_name || '', exporter_address: settings.default_exporter_address || '', exporter_contact: '', notes: notes || '', created_at: db.now(), updated_at: db.now() };
  await db.put('shipments', s);
  return s;
}

export async function updateShipment(id, patch) {
  const s = await db.get('shipments', id);
  if (!s) throw new Error('案件が見つかりません');
  const upd = { ...s, ...patch, updated_at: db.now() };
  if (!upd.incoterm) upd.incoterm_confirmed = false;
  await db.put('shipments', upd);
  return upd;
}

export async function deleteShipment(id) {
  const receipts = await db.byIndex('receipts', 'shipment_id', id);
  for (const r of receipts) await deleteReceipt(r.id);
  await db.delMany('packages', (await db.byIndex('packages', 'shipment_id', id)).map((p) => p.id));
  await db.delMany('issues', (await db.byIndex('issues', 'shipment_id', id)).map((p) => p.id));
  await db.del('shipments', id);
}

// ------------------------------------------------------------------ receipts
export async function listReceipts(shipmentId) {
  const [receipts, items, issues] = await Promise.all([db.byIndex('receipts', 'shipment_id', shipmentId), db.all('items'), db.byIndex('issues', 'shipment_id', shipmentId)]);
  return receipts.map((r) => {
    const its = items.filter((i) => i.receipt_id === r.id && i.include_in_invoice);
    return { ...r, item_count: its.length, unconfirmed_items: its.filter((i) => !i.confirmed).length, open_issues: issues.filter((i) => i.receipt_id === r.id && !i.resolved).length };
  }).sort((a, b) => (a.purchase_date || a.created_at).localeCompare(b.purchase_date || b.created_at) || a.created_at.localeCompare(b.created_at));
}

export async function createReceiptFromText(shipmentId, text) {
  const fp = await fingerprint(text);
  const dup = (await db.byIndex('receipts', 'fingerprint', fp))[0];
  if (dup) { const e = new Error('同じ内容のテキストは既に登録されています'); e.duplicate = dup; throw e; }
  const parsed = parseReceiptText(text);
  const r = await createReceipt(shipmentId, { source: 'paste', raw_text: text, fingerprint: fp });
  await applyParsed(r.id, parsed);
  return r;
}

export async function createReceipt(shipmentId, extra = {}) {
  const r = { id: db.newId(), shipment_id: shipmentId, store_name: '', store_country: '', purchase_date: '', purchase_date_raw: '', currency: '',
    receipt_number: '', subtotal: '', tax: '', total: '', notes: '', status: 'draft', source: 'manual', raw_text: '', fingerprint: '',
    created_at: db.now(), updated_at: db.now(), ...extra };
  await db.put('receipts', r);
  return r;
}

export async function applyParsed(receiptId, parsed) {
  const r = await db.get('receipts', receiptId);
  const oldItems = await db.byIndex('items', 'receipt_id', receiptId);
  await db.delMany('items', oldItems.map((i) => i.id));
  const oldIssues = (await db.byIndex('issues', 'receipt_id', receiptId)).filter((i) => !i.resolved);
  await db.delMany('issues', oldIssues.map((i) => i.id));
  // Currency / country: use what the receipt states; otherwise propose the shipment country's
  // currency, marked as automatic so the operator sees it in the quick check.
  const ship = await db.get('shipments', r.shipment_id);
  // the store's own country (from its printed address) beats the shipment's country
  const country = parsed.country || r.store_country || (ship ? ship.origin_country : '');
  const autoCur = !parsed.currency && COUNTRIES[country] ? COUNTRIES[country].currency : '';
  const upd = { ...r, store_name: parsed.store_name || r.store_name || '', purchase_date: parsed.purchase_date || '', purchase_date_raw: parsed.purchase_date_raw || '',
    currency: parsed.currency || autoCur || '', currency_auto: !parsed.currency && !!autoCur, currency_auto_from: parsed.country ? 'store' : 'shipment', store_country: country,
    receipt_number: parsed.receipt_number || '', subtotal: parsed.subtotal || '', tax: parsed.tax || '', total: parsed.total || '',
    status: 'draft', updated_at: db.now() };
  await db.put('receipts', upd);
  const issues = [];
  const issue = (kind, message, message_ja, item_id = null) => issues.push({ id: db.newId(), shipment_id: r.shipment_id, receipt_id: receiptId, item_id, kind, message, message_ja, resolved: false, created_at: db.now() });
  if (!parsed.store_name) issue('store_unknown', 'Store name could not be read.', '店舗名が読み取れませんでした。');
  if (!parsed.purchase_date) issue('date_unknown', 'Purchase date is missing or ambiguous' + (parsed.purchase_date_raw ? ` (printed: ${parsed.purchase_date_raw})` : '') + '.', '購入日が無いか曖昧です' + (parsed.purchase_date_raw ? ` (印字: ${parsed.purchase_date_raw})` : '') + '。日付欄で確定してください。');
  if (!parsed.currency && !autoCur) issue('currency_unknown', 'Currency is not stated on the receipt. Select it manually.', '通貨の表記がありません。通貨欄で選んでください。');
  if (parsed.total === null || parsed.total === undefined) issue('total_unknown', 'Grand total could not be read.', '合計金額が読み取れませんでした。');
  for (const p of parsed.unclear_points) issue('unclear', p, jaUnclear(p));
  const items = [];
  let n = 0, productSum = 0, sumOk = true;
  for (const it of parsed.items) {
    n += 1;
    const qty = parseDecimal(it.quantity), up = parseDecimal(it.unit_price);
    let amount = parseDecimal(it.amount), note = it.notes || '';
    if (amount === null && qty !== null && up !== null) { amount = Math.round(qty * up * 1000) / 1000; note = (note ? note + ' / ' : '') + 'amount calculated from printed qty x unit price'; }
    const item = { id: db.newId(), receipt_id: receiptId, line_no: n, description_raw: it.description, description_en: it.description_en || '',
      qty: qty === null ? '' : String(qty), unit: it.unit || '', unit_price: up === null ? '' : String(up), amount: amount === null ? '' : String(amount),
      hs_code: '', package_no: '', include_in_invoice: !!it.is_product, confirmed: false, notes: note, created_at: db.now() };
    items.push(item);
    if (it.is_product) {
      if (amount === null) { sumOk = false; issue('missing_amount', `Line ${n} '${it.description}': amount not printed.`, `明細 ${n}「${it.description}」: 金額が印字されていません。`, item.id); } else productSum += amount;
      if (qty === null) issue('missing_qty', `Line ${n} '${it.description}': quantity not printed. Enter it manually.`, `明細 ${n}「${it.description}」: 数量が印字されていません。原本を見て入力してください。`, item.id);
      if (!it.description_en) issue('missing_english', `Line ${n} '${it.description}': English description missing for the invoice.`, `明細 ${n}「${it.description}」: インボイス用の英語品名が未入力です。`, item.id);
    }
  }
  const ref = parseDecimal(parsed.subtotal) ?? parseDecimal(parsed.total);
  if (sumOk && ref !== null && parsed.items.length && Math.abs(productSum - ref) > 0.011) {
    issue('total_mismatch', `Sum of product lines (${productSum.toFixed(2)}) differs from printed ${parseDecimal(parsed.subtotal) !== null ? 'subtotal' : 'total'} (${ref}). Check for missed lines, discounts or tax.`,
      `商品行の合計 (${productSum.toFixed(2)}) が印字の${parseDecimal(parsed.subtotal) !== null ? '小計' : '合計'} (${ref}) と一致しません。読み落とし・値引き・税を確認してください。`);
  }
  await db.putMany('items', items);
  // duplicate receipt suspicion across all shipments
  if (parsed.store_name) {
    const norm = (s) => (s || '').normalize('NFKC').toLowerCase().replace(/[^0-9a-z฀-๿一-鿿぀-ヿ]+/g, ' ').trim();
    const all = await db.all('receipts');
    const ships = Object.fromEntries((await db.all('shipments')).map((s) => [s.id, s]));
    for (const o of all) {
      if (o.id === receiptId || norm(o.store_name) !== norm(parsed.store_name)) continue;
      const sameNo = parsed.receipt_number && o.receipt_number && parsed.receipt_number.trim() === o.receipt_number.trim();
      const sameTotal = parseDecimal(parsed.total) !== null && parseDecimal(o.total) === parseDecimal(parsed.total);
      const sameDate = parsed.purchase_date && o.purchase_date === parsed.purchase_date;
      if (sameNo || (sameTotal && sameDate)) {
        const where = o.shipment_id === r.shipment_id ? 'this shipment' : `shipment ${ships[o.shipment_id]?.code || '?'}`;
        const whereJa = o.shipment_id === r.shipment_id ? 'この案件' : `案件 ${ships[o.shipment_id]?.code || '?'}`;
        issue('duplicate_suspect', `Possible duplicate of another receipt (${where}): same store` + (sameNo ? ', same receipt number' : '') + (sameTotal && sameDate ? ', same date and total' : '') + '.',
          `重複の疑い (${whereJa} の別の領収書と同じ店舗` + (sameNo ? '・同じ領収書番号' : '') + (sameTotal && sameDate ? '・同じ日付と合計' : '') + ')。二重登録でないか確認してください。');
        break;
      }
    }
  }
  await db.putMany('issues', issues);
  return upd;
}

function jaUnclear(p) {
  if (p.startsWith("'$' found")) return "「$」はありますが通貨コードがありません。通貨は未設定のままです (USD / HKD / TWD など)。";
  if (p.startsWith('Several currency')) return '複数の通貨表記が見つかったため、通貨は未設定のままです。';
  const m = p.match(/^Date '(.+)' is ambiguous/); if (m) return `日付「${m[1]}」は日/月の順や仏暦が曖昧なため変換していません。購入日欄で入力してください。`;
  if (p.startsWith('No lines with amounts')) return '貼り付けたテキストに金額付きの行がありませんでした。';
  return p;
}

export async function saveReceipt(receiptId, fields, itemRows, { confirm = false } = {}) {
  const r = await db.get('receipts', receiptId);
  const upd = { ...r, ...fields, updated_at: db.now() };
  const existing = await db.byIndex('items', 'receipt_id', receiptId);
  const byId = Object.fromEntries(existing.map((i) => [i.id, i]));
  const keep = [];
  let n = 0;
  for (const row of itemRows) {
    if (row.delete) continue;
    const desc = (row.description_raw || '').trim();
    if (!desc) continue;
    n += 1;
    const base = byId[row.id] || { id: db.newId(), receipt_id: receiptId, created_at: db.now() };
    keep.push({ ...base, line_no: n, description_raw: desc, description_en: (row.description_en || '').trim(), qty: (row.qty || '').trim(), unit: (row.unit || '').trim(),
      unit_price: (row.unit_price || '').trim(), amount: (row.amount || '').trim(), hs_code: (row.hs_code || '').trim(), package_no: (row.package_no || '').trim(),
      include_in_invoice: !!row.include_in_invoice, confirmed: confirm ? !!row.include_in_invoice || !!row.confirmed : !!row.confirmed, notes: row.notes || '', hs_note: row.hs_note !== undefined ? row.hs_note : (base.hs_note || ''),
      is_consolidated: !!base.is_consolidated, consolidated_into: base.consolidated_into || '' });
  }
  const keepIds = new Set(keep.map((i) => i.id));
  await db.delMany('items', existing.filter((i) => !keepIds.has(i.id)).map((i) => i.id));
  await db.putMany('items', keep);
  // auto-resolve issues whose data is now complete
  const issues = await db.byIndex('issues', 'receipt_id', receiptId);
  const itemsById = Object.fromEntries(keep.map((i) => [i.id, i]));
  const changed = [];
  for (const is of issues) {
    if (is.resolved) continue;
    const it = is.item_id ? itemsById[is.item_id] : null;
    let ok = false;
    if (is.item_id && !it) ok = true; // item deleted
    else if (is.kind === 'missing_qty') ok = !!it.qty; else if (is.kind === 'missing_amount') ok = !!it.amount; else if (is.kind === 'missing_english') ok = !!it.description_en;
    else if (is.kind === 'currency_unknown') ok = !!upd.currency; else if (is.kind === 'date_unknown') ok = !!upd.purchase_date;
    else if (is.kind === 'store_unknown') ok = !!upd.store_name; else if (is.kind === 'total_unknown') ok = !!upd.total;
    if (ok) changed.push({ ...is, resolved: true, resolved_at: db.now() });
  }
  if (confirm) {
    // the operator has checked the receipt: every remaining note for it is closed
    for (const is of issues) if (!is.resolved && !changed.find((c) => c.id === is.id)) changed.push({ ...is, resolved: true, resolved_at: db.now() });
  }
  if (changed.length) await db.putMany('issues', changed);
  if (confirm) upd.currency_auto = false;
  upd.status = confirm ? 'confirmed' : (r.status === 'confirmed' ? 'draft' : r.status);
  await db.put('receipts', upd);
  return upd;
}

export async function deleteReceipt(id) {
  await db.delMany('items', (await db.byIndex('items', 'receipt_id', id)).map((i) => i.id));
  await db.delMany('issues', (await db.byIndex('issues', 'receipt_id', id)).map((i) => i.id));
  await db.del('receipts', id);
}

export async function moveReceipt(id, shipmentId) {
  const r = await db.get('receipts', id);
  await db.put('receipts', { ...r, shipment_id: shipmentId, updated_at: db.now() });
  const issues = await db.byIndex('issues', 'receipt_id', id);
  await db.putMany('issues', issues.map((i) => ({ ...i, shipment_id: shipmentId })));
  const items = await db.byIndex('items', 'receipt_id', id);
  await db.putMany('items', items.map((i) => ({ ...i, package_no: '' })));
}

export async function resolveIssue(id, resolved = true) {
  const i = await db.get('issues', id);
  if (i) await db.put('issues', { ...i, resolved, resolved_at: resolved ? db.now() : null });
}

// ------------------------------------------------------------------ packages
export async function listPackages(shipmentId) {
  return (await db.byIndex('packages', 'shipment_id', shipmentId)).sort((a, b) => Number(a.package_no) - Number(b.package_no));
}
export async function savePackage(shipmentId, data) {
  const no = Number(data.package_no);
  if (!no) throw new Error('箱番号を入力してください');
  const existing = (await listPackages(shipmentId)).find((p) => Number(p.package_no) === no);
  const p = { ...(existing || { id: db.newId(), shipment_id: shipmentId }), package_no: no, kind: (data.kind || 'Carton').trim(),
    length_cm: data.length_cm || '', width_cm: data.width_cm || '', height_cm: data.height_cm || '', gross_weight_kg: data.gross_weight_kg || '', net_weight_kg: data.net_weight_kg || '', notes: data.notes || '' };
  await db.put('packages', p);
  return p;
}
export const deletePackage = (id) => db.del('packages', id);

// ------------------------------------------------------------------ items / totals / checklist
export async function shipmentItems(shipmentId, onlyIncluded = true) {
  const receipts = await db.byIndex('receipts', 'shipment_id', shipmentId);
  const items = await db.all('items');
  const rmap = Object.fromEntries(receipts.map((r) => [r.id, r]));
  const sorted = receipts.slice().sort((a, b) => (a.purchase_date || a.created_at).localeCompare(b.purchase_date || b.created_at) || a.created_at.localeCompare(b.created_at));
  const order = Object.fromEntries(sorted.map((r, i) => [r.id, i]));
  return items.filter((i) => rmap[i.receipt_id] && (!onlyIncluded || i.include_in_invoice))
    .map((i) => ({ ...i, receipt: rmap[i.receipt_id], currency: rmap[i.receipt_id].currency }))
    .sort((a, b) => order[a.receipt_id] - order[b.receipt_id] || a.line_no - b.line_no);
}

export function totalsByCurrency(items) {
  const out = {};
  for (const it of items) {
    const cur = it.currency || '?';
    const b = (out[cur] ||= { amount: 0, qty: 0, lines: 0, missing_amount: 0 });
    b.lines += 1;
    const a = parseDecimal(it.amount), q = parseDecimal(it.qty);
    if (a === null) b.missing_amount += 1; else b.amount = sum([b.amount, a]);
    if (q !== null) b.qty = sum([b.qty, q]);
    if (q !== null && !((a ?? 0) < 0)) { const u = normalizeUnit(it.unit); b.qty_by_unit ||= {}; b.qty_by_unit[u] = sum([b.qty_by_unit[u] || 0, q]); }
  }
  return out;
}

export async function checklist(shipment) {
  const checks = [];
  const settings = await getSettings();
  const add = (level, code, message, ja) => checks.push({ level, code, message, ja });
  if (!settings.importer.address_lines.length) add('error', 'importer_address', 'Importer address is not set.', '輸入者の住所が未設定です (設定画面で入力)。');
  if (!shipment.incoterm || !shipment.incoterm_confirmed) add('error', 'incoterm', 'Trade terms (Incoterms) for this shipment have not been confirmed.', 'この発送の貿易条件 (Incoterms) が未確認です (編集画面)。');
  if (!shipment.exporter_name) add('error', 'exporter', 'Shipper / exporter name is not entered.', '発送者 (Shipper) の名称が未入力です (編集画面)。');
  else if (!shipment.exporter_address) add('warning', 'exporter_address', 'Shipper address is blank (the carrier usually completes it).', '発送者の住所が空欄です (発送会社が記入する場合は空欄のままで可)。');
  const receipts = await listReceipts(shipment.id);
  if (!receipts.length) add('error', 'no_receipts', 'No receipts have been added.', '領収書がまだありません。');
  const items = await shipmentItems(shipment.id);
  if (receipts.length && !items.length) add('error', 'no_items', 'No product lines are marked for the invoice.', 'インボイスに含める商品明細がありません。');
  const cnt = (pred, code, en, ja) => { const n = items.filter(pred).length; if (n) add('error', code, en(n), ja(n)); };
  cnt((i) => !i.confirmed, 'unconfirmed_items', (n) => `${n} product line(s) have not been confirmed.`, (n) => `原本と照合していない明細が ${n} 行あります。`);
  cnt((i) => !i.description_en, 'missing_english', (n) => `${n} product line(s) have no English description.`, (n) => `英語品名が未入力の明細が ${n} 行あります。`);
  cnt((i) => parseDecimal(i.amount) === null, 'missing_amount', (n) => `${n} product line(s) have no amount.`, (n) => `金額が未入力の明細が ${n} 行あります。`);
  // discount / rounding lines (negative amount) are not goods: no quantity needed
  cnt((i) => parseDecimal(i.qty) === null && !((parseDecimal(i.amount) ?? 0) < 0), 'missing_qty', (n) => `${n} product line(s) have no quantity.`, (n) => `数量が未入力の明細が ${n} 行あります。`);
  const noCur = receipts.filter((r) => !r.currency).length;
  if (noCur) add('error', 'currency', `${noCur} receipt(s) have no currency.`, `通貨が未設定の領収書が ${noCur} 件あります。`);
  const open = (await db.byIndex('issues', 'shipment_id', shipment.id)).filter((i) => !i.resolved).length;
  if (open) add('warning', 'open_issues', `${open} open issue(s) from receipt reading.`, `未確認事項が ${open} 件残っています。`);
  const packages = await listPackages(shipment.id);
  if (!packages.length) add('warning', 'packages', 'No packages entered: the packing list will have no weights/dimensions.', '梱包が未登録です (Packing List に寸法・重量が入りません)。');
  else {
    const un = items.filter((i) => !i.package_no).length;
    if (un) add('warning', 'unassigned_items', `${un} product line(s) are not assigned to a package.`, `箱番号が未設定の明細が ${un} 行あります。`);
    const nw = packages.filter((p) => parseDecimal(p.gross_weight_kg) === null).length;
    if (nw) add('warning', 'package_weight', `${nw} package(s) have no gross weight.`, `総重量が未入力の梱包が ${nw} 箱あります。`);
  }
  if (!shipment.invoice_no) add('warning', 'invoice_no', 'Invoice number not set; the shipment code will be used.', 'インボイス番号が未設定のため案件コードを使います。');
  return checks;
}

// ------------------------------------------------------------------ document data
export async function nextVersion(shipmentId, docType) {
  const key = `${shipmentId}:${docType}`;
  const cur = await db.get('docversions', key);
  const v = (cur ? cur.version : 0) + 1;
  await db.put('docversions', { id: key, shipment_id: shipmentId, doc_type: docType, version: v, created_at: db.now() });
  return v;
}

export async function buildInvoiceData(shipmentId, version) {
  const sh = await db.get('shipments', shipmentId);
  const settings = await getSettings();
  const checks = await checklist(sh);
  const warnings = checks.map((c) => c.message);
  const isDraft = checks.some((c) => c.level === 'error');
  const rows = await shipmentItems(shipmentId);
  // the buyer's own Japanese memos written on foreign receipts are not shown on the documents
  const CJK_COUNTRIES = new Set(['JP', 'CN', 'TW', 'HK', 'MO']);
  const printable = (raw, country) => CJK_COUNTRIES.has((country || '').toUpperCase()) ? raw : (raw || '').replace(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9f]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  const lines = rows.map((r, i) => ({ no: i + 1, description: r.description_en || r.description_raw, description_raw: printable(r.description_raw, r.receipt.store_country),
    qty: parseDecimal(r.qty), unit: r.unit, unit_price: parseDecimal(r.unit_price), amount: parseDecimal(r.amount), currency: r.currency || '?',
    store: r.receipt.store_name || '', purchase_date: r.receipt.purchase_date || r.receipt.purchase_date_raw || '', receipt_number: r.receipt.receipt_number || '',
    package_no: r.package_no ? Number(r.package_no) : null, hs_code: r.hs_code, confirmed: r.confirmed, is_adjustment: (parseDecimal(r.amount) ?? 0) < 0 }));
  const goodsLines = lines.filter((l) => !l.is_adjustment);
  const tmap = totalsByCurrency(rows);
  const totals = Object.keys(tmap).sort().map((c) => ({ currency: c, ...tmap[c] }));
  const packages = (await listPackages(shipmentId)).map((p) => ({ package_no: Number(p.package_no), kind: p.kind, length_cm: p.length_cm, width_cm: p.width_cm, height_cm: p.height_cm,
    gross_weight_kg: parseDecimal(p.gross_weight_kg), net_weight_kg: parseDecimal(p.net_weight_kg), notes: p.notes, lines: [],
    dimensions: [p.length_cm, p.width_cm, p.height_cm].every((x) => parseDecimal(x) !== null) ? `${p.length_cm} x ${p.width_cm} x ${p.height_cm} cm` : '' }));
  const byNo = Object.fromEntries(packages.map((p) => [p.package_no, p]));
  const unassigned = [];
  for (const l of goodsLines) {
    if (l.package_no && byNo[l.package_no]) byNo[l.package_no].lines.push(l);
    else if (l.package_no) { const shell = { package_no: l.package_no, kind: 'Carton', dimensions: '', gross_weight_kg: null, net_weight_kg: null, notes: '', lines: [l] }; byNo[l.package_no] = shell; packages.push(shell); packages.sort((a, b) => a.package_no - b.package_no); }
    else unassigned.push(l);
  }
  const ws = packages.map((p) => p.gross_weight_kg);
  const totalGross = ws.length && ws.every((w) => w !== null) ? sum(ws) : null;
  const imp = settings.importer;
  const today = new Date().toISOString().slice(0, 10);
  return {
    shipment_code: sh.code, invoice_no: sh.invoice_no || sh.code, invoice_date: sh.invoice_date || today, version, is_draft: isDraft, warnings,
    shipper: { name: sh.exporter_name || '', address_lines: (sh.exporter_address || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean), contact: sh.exporter_contact || '', phone: '', mobile: '', email: '' },
    importer: { name: imp.name, address_lines: imp.address_lines, contact: imp.contact_person, phone: imp.phone, mobile: imp.mobile, email: imp.email },
    origin_country: countryName(sh.origin_country), destination_country: countryName(sh.destination_country), shipping_method: sh.shipping_method || '',
    incoterm: sh.incoterm && sh.incoterm_confirmed ? sh.incoterm : 'TO BE CONFIRMED', duties_text: settings.duties_text, carrier: sh.carrier || '', tracking_no: sh.tracking_no || '',
    ship_date: sh.ship_date || '', lines, totals, packages, unassigned_lines: unassigned, total_gross_weight: totalGross,
    total_qty: sum(lines.map((l) => l.qty)), total_qty_by_unit: qtyByUnit(goodsLines), goods_lines: goodsLines, receipts: await listReceipts(shipmentId), issues: await db.byIndex('issues', 'shipment_id', shipmentId),
    notes: sh.notes || '', prepared_by: imp.contact_person, generated_at: today,
  };
}

// unit spellings that mean the same thing are summed together
const UNIT_ALIAS = { gram: 'g', grams: 'g', gm: 'g', gms: 'g', kilogram: 'kg', kilograms: 'kg', kgs: 'kg', lbs: 'lb', pound: 'lb', pounds: 'lb', pc: 'pcs', piece: 'pcs', pieces: 'pcs', pcs: 'pcs', ea: 'pcs', each: 'pcs', box: 'boxes', bag: 'bags', flats: 'flat', pairs: 'pair', lots: 'lot', carat: 'ct', carats: 'ct', cts: 'ct' };
export const normalizeUnit = (u) => { const k = (u || 'pcs').trim().toLowerCase().replace(/\.$/, ''); return UNIT_ALIAS[k] || k; };
// "133.17 lb · 33.6 kg · 475 pcs": quantities summed per unit (never across units)
export function qtyByUnit(lines) {
  const by = {};
  for (const l of lines) { if (l.qty === null || l.qty === undefined) continue; const u = normalizeUnit(l.unit); by[u] = sum([by[u] || 0, l.qty]); }
  return Object.entries(by).map(([u, q]) => `${fmtQty(q, '—')} ${u}`).join(' · ');
}
export const formatQtyByUnit = (map) => Object.entries(map || {}).map(([u, q]) => `${fmtQty(q, '—')} ${u}`).join(' · ');
export const money = (v, cur) => fmt(v, cur, '—');
export const qty = (v) => fmtQty(v, '—');


// Replace all included lines of a receipt by ONE invoice line (same kind of goods, e.g. all natural
// quartz). The original lines stay as purchase detail (excluded from the invoice). Amount = the
// receipt's final total when printed (discounts included), otherwise the sum of the included lines.
export async function consolidateReceipt(receiptId, { description, qty = '1', unit = 'lot' } = {}) {
  const r = await db.get('receipts', receiptId);
  const items = (await db.byIndex('items', 'receipt_id', receiptId)).sort((a, b) => a.line_no - b.line_no);
  const inc = items.filter((i) => i.include_in_invoice && !i.consolidated_into);
  if (!inc.length) throw new Error('まとめる明細がありません');
  const total = parseDecimal(r.total);
  const amount = total !== null ? total : sum(inc.map((i) => i.amount));
  const lbs = inc.filter((i) => /^(lb|lbs|pound|pounds)$/i.test(i.unit || '')).reduce((a, i) => a + (parseDecimal(i.qty) || 0), 0);
  const line = { id: db.newId(), receipt_id: receiptId, line_no: 0, description_raw: inc.map((i) => i.description_raw).join(' / '),
    description_en: description || '', qty: String(qty), unit, unit_price: '', amount: String(amount), hs_code: inc.find((i) => i.hs_code)?.hs_code || '',
    hs_note: '', package_no: inc.find((i) => i.package_no)?.package_no || '', include_in_invoice: true, confirmed: false, is_consolidated: true,
    notes: `${inc.length} 行をまとめた行` + (lbs ? `。重量のある行の合計 約 ${Math.round(lbs * 100) / 100} lb` : '') + (total !== null ? '。金額は伝票の最終支払額' : '。金額は行の合計'), created_at: db.now() };
  await db.put('items', line);
  await db.putMany('items', inc.map((i) => ({ ...i, include_in_invoice: false, consolidated_into: line.id })));
  return { line, count: inc.length, lbs };
}

export async function unconsolidateReceipt(receiptId) {
  const items = await db.byIndex('items', 'receipt_id', receiptId);
  const cons = items.filter((i) => i.is_consolidated);
  if (!cons.length) return 0;
  const ids = new Set(cons.map((c) => c.id));
  await db.putMany('items', items.filter((i) => ids.has(i.consolidated_into)).map((i) => ({ ...i, include_in_invoice: true, consolidated_into: '' })));
  await db.delMany('items', cons.map((c) => c.id));
  return cons.length;
}


// Scale the included product lines so that they add up to the receipt's final total (the amount
// actually paid). Used when a wholesaler gives a percentage / lump-sum discount after the lines.
export async function prorateToTotal(receiptId) {
  const r = await db.get('receipts', receiptId);
  const total = parseDecimal(r.total);
  if (total === null) throw new Error('伝票の最終合計が入っていません (合計欄に入力してください)');
  const items = (await db.byIndex('items', 'receipt_id', receiptId)).sort((a, b) => a.line_no - b.line_no);
  const inc = items.filter((i) => i.include_in_invoice && parseDecimal(i.amount) !== null);
  const lineSum = sum(inc.map((i) => i.amount));
  if (!inc.length || lineSum === 0) throw new Error('金額の入った明細がありません');
  if (Math.abs(lineSum - total) < 0.011) return { changed: 0, lineSum, total };
  const factor = total / lineSum;
  let acc = 0;
  const updated = inc.map((i, idx) => {
    const orig = parseDecimal(i.amount);
    let amt = idx === inc.length - 1 ? Math.round((total - acc) * 100) / 100 : Math.round(orig * factor * 100) / 100;
    acc = Math.round((acc + amt) * 100) / 100;
    const q = parseDecimal(i.qty);
    const unit = q ? String(Math.round((amt / q) * 100) / 100) : i.unit_price;
    return { ...i, amount: String(amt), unit_price: unit, list_amount: i.list_amount || i.amount, notes: (i.notes ? i.notes + ' / ' : '') + `定価 ${i.amount} を支払額ベースに按分 (×${Math.round(factor * 10000) / 10000})` };
  });
  await db.putMany('items', updated);
  return { changed: updated.length, lineSum, total, factor };
}


// Merge included lines that have the same description (e.g. 7 rows of "Topaz") into one line
// per description: quantities and amounts are summed. Merged rows stay as purchase detail.
export async function mergeSameDescription(receiptId) {
  const items = (await db.byIndex('items', 'receipt_id', receiptId)).sort((a, b) => a.line_no - b.line_no);
  const inc = items.filter((i) => i.include_in_invoice && !i.consolidated_into);
  const key = (i) => (i.description_en || i.description_raw || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const groups = new Map();
  for (const i of inc) { const k = key(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
  let merged = 0, lines = 0;
  const toPut = [];
  for (const [, g] of groups) {
    if (g.length < 2) continue;
    const qtys = g.map((i) => parseDecimal(i.qty));
    const allQty = qtys.every((q) => q !== null);
    const amount = sum(g.map((i) => i.amount));
    const units = new Set(g.map((i) => (i.unit || '').toLowerCase()).filter(Boolean));
    const line = { id: db.newId(), receipt_id: receiptId, line_no: g[0].line_no, description_raw: g[0].description_raw, description_en: g[0].description_en,
      qty: allQty ? String(Math.round(sum(qtys) * 1000) / 1000) : '', unit: units.size === 1 ? [...units][0] : (g[0].unit || ''), unit_price: '', amount: String(amount),
      hs_code: g.find((i) => i.hs_code)?.hs_code || '', hs_note: g.find((i) => i.hs_note)?.hs_note || '', package_no: g.find((i) => i.package_no)?.package_no || '',
      include_in_invoice: true, confirmed: false, is_consolidated: true, notes: `${g.length} 行を合算 (${g.map((i) => i.amount || '?').join(' + ')})` + (allQty ? '' : '。数量が無い行があったため数量は未入力'), created_at: db.now() };
    toPut.push(line);
    for (const i of g) toPut.push({ ...i, include_in_invoice: false, consolidated_into: line.id });
    merged += g.length; lines += 1;
  }
  if (toPut.length) await db.putMany('items', toPut);
  return { merged, lines };
}


// ------------------------------------------------------------------ photos (downscaled JPEG blobs)
export async function downscale(file, maxEdge = 1400, quality = 0.8) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale)); canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height); bmp.close && bmp.close();
  return new Promise((res) => canvas.toBlob((b) => res(b), 'image/jpeg', quality));
}
export async function savePhoto(receiptId, shipmentId, file, kind = 'receipt') {
  const blob = await downscale(file, kind === 'receipt' ? 1600 : 1000, 0.8);
  const ph = { id: db.newId(), receipt_id: receiptId, shipment_id: shipmentId, kind, blob, size: blob.size, created_at: db.now() };
  await db.put(db.PHOTO_STORE, ph);
  return ph;
}
export const listPhotos = (receiptId) => db.byIndex(db.PHOTO_STORE, 'receipt_id', receiptId);
export const deletePhoto = (id) => db.del(db.PHOTO_STORE, id);

async function blobToBase64(blob) {
  const buf = await blob.arrayBuffer(); let bin = ''; const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ------------------------------------------------------------------ check package (sent to Claude for the final review)
export async function buildCheckPackage(shipmentId, { scope = 'all' } = {}) {
  const sh = await db.get('shipments', shipmentId);
  const settings = await getSettings();
  let receipts = await listReceipts(shipmentId);
  if (scope === 'unreviewed') receipts = receipts.filter((r) => !r.reviewed_at);
  const items = await db.all('items');
  const photos = await db.byIndex(db.PHOTO_STORE, 'shipment_id', shipmentId);
  const out = { app: 'forest-invoice-check', version: 1, exported_at: db.now(), scope, importer: settings.importer,
    shipment: sh, packages: await listPackages(shipmentId), issues: (await db.byIndex('issues', 'shipment_id', shipmentId)), receipts: [] };
  for (const r of receipts) {
    const its = items.filter((i) => i.receipt_id === r.id).sort((a, b) => a.line_no - b.line_no);
    const phs = photos.filter((p) => p.receipt_id === r.id);
    const rp = { ...r, items: its, photos: [] };
    for (const ph of phs) rp.photos.push({ id: ph.id, kind: ph.kind, jpeg_base64: await blobToBase64(ph.blob) });
    out.receipts.push(rp);
  }
  return out;
}

// ------------------------------------------------------------------ fix file (from Claude): apply field changes by id
// { app: "forest-invoice-fix", shipment: {...fields}, receipts: [{id, ...fields}], items: [{id, ...fields}],
//   new_items: [{receipt_id, ...fields}], delete_items: [id], packages: [{package_no, ...}] }
export async function applyFixFile(fix) {
  if (!fix || fix.app !== 'forest-invoice-fix') throw new Error('修正ファイルの形式が違います');
  const ITEM_FIELDS = ['description_raw', 'description_en', 'qty', 'unit', 'unit_price', 'amount', 'hs_code', 'hs_note', 'package_no', 'include_in_invoice', 'confirmed', 'notes'];
  const REC_FIELDS = ['store_name', 'store_country', 'purchase_date', 'currency', 'receipt_number', 'subtotal', 'tax', 'total', 'notes', 'status'];
  const SHIP_FIELDS = ['title', 'incoterm', 'incoterm_confirmed', 'exporter_name', 'exporter_address', 'exporter_contact', 'carrier', 'tracking_no', 'ship_date', 'invoice_no', 'invoice_date', 'notes'];
  const pick = (obj, fields) => Object.fromEntries(Object.entries(obj).filter(([k]) => fields.includes(k)));
  let n = 0;
  if (fix.shipment && fix.shipment.id) { const s = await db.get('shipments', fix.shipment.id); if (s) { await db.put('shipments', { ...s, ...pick(fix.shipment, SHIP_FIELDS), updated_at: db.now() }); n++; } }
  for (const r of fix.receipts || []) { const cur = await db.get('receipts', r.id); if (cur) { await db.put('receipts', { ...cur, ...pick(r, REC_FIELDS), updated_at: db.now() }); n++; } }
  for (const it of fix.items || []) { const cur = await db.get('items', it.id); if (cur) { await db.put('items', { ...cur, ...pick(it, ITEM_FIELDS) }); n++; } }
  for (const it of fix.new_items || []) {
    const cur = await db.get('receipts', it.receipt_id); if (!cur) continue;
    const siblings = await db.byIndex('items', 'receipt_id', it.receipt_id);
    await db.put('items', { id: db.newId(), receipt_id: it.receipt_id, line_no: siblings.length + 1, description_raw: '', description_en: '', qty: '', unit: '', unit_price: '', amount: '', hs_code: '', hs_note: '', package_no: '', include_in_invoice: true, confirmed: false, notes: '', created_at: db.now(), ...pick(it, ITEM_FIELDS) }); n++;
  }
  for (const id of fix.delete_items || []) { await db.del('items', id); n++; }
  // every receipt the fix touched counts as reviewed (so the next check export can send only the new ones)
  const touched = new Set((fix.receipts || []).map((r) => r.id).concat((fix.new_items || []).map((i) => i.receipt_id)));
  for (const it of fix.items || []) { const cur = await db.get('items', it.id); if (cur) touched.add(cur.receipt_id); }
  for (const rid of touched) { const cur = await db.get('receipts', rid); if (cur && !cur.reviewed_at) await db.put('receipts', { ...cur, reviewed_at: db.now() }); }
  for (const pk of fix.packages || []) { if (fix.shipment && fix.shipment.id) { await savePackage(fix.shipment.id, pk); n++; } }
  // resolve all open issues of touched receipts when the fix says so
  if (fix.resolve_issues && fix.shipment && fix.shipment.id) {
    const issues = (await db.byIndex('issues', 'shipment_id', fix.shipment.id)).filter((i) => !i.resolved);
    await db.putMany('issues', issues.map((i) => ({ ...i, resolved: true, resolved_at: db.now() })));
  }
  return n;
}
