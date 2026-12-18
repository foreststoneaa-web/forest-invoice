// Commercial Invoice / Packing List PDF rendering with pdf-lib, entirely on the device.
// Fonts: DejaVu Sans (Latin), Noto Sans Thai, Noto Sans CJK subset (loaded only when needed).
import { money, qty, formatQtyByUnit } from './model.js';

const A4 = [595.28, 841.89];
const LETTER = [612, 792];
const mm = (v) => v * 2.8346;
const fontCache = {};

async function fetchFont(path) {
  if (!fontCache[path]) fontCache[path] = fetch(path).then((r) => { if (!r.ok) throw new Error('font ' + path); return r.arrayBuffer(); });
  return fontCache[path];
}

const scriptOf = (ch) => {
  const o = ch.codePointAt(0);
  if (o >= 0x0e00 && o <= 0x0e7f) return 'thai';
  if ((o >= 0x2e80 && o <= 0x9fff) || (o >= 0xac00 && o <= 0xd7af) || (o >= 0xf900 && o <= 0xfaff) || (o >= 0xff00 && o <= 0xffef) || (o >= 0x20000 && o <= 0x3134f)) return 'cjk';
  return 'latin';
};
export const textScripts = (s) => new Set(Array.from(s || '').filter((c) => !/\s/.test(c)).map(scriptOf).filter((x) => x !== 'latin'));

function collectScripts(data) {
  const set = new Set();
  const add = (s) => { for (const x of textScripts(s)) set.add(x); };
  for (const l of data.lines) { add(l.description); add(l.description_raw); add(l.store); add(l.purchase_date); add(l.receipt_number); }
  add(data.importer.name); data.importer.address_lines.forEach(add); add(data.notes);
  add(data.shipper.name); data.shipper.address_lines.forEach(add); add(data.shipper.contact);
  for (const p of data.packages) add(p.notes);
  return set;
}

export async function loadFonts(doc, data, base = './') {
  const PDFLib = globalThis.PDFLib;
  doc.registerFontkit(globalThis.fontkit);
  const fonts = {
    regular: await doc.embedFont(await fetchFont(base + 'fonts/DejaVuSans.ttf'), { subset: true }),
    bold: await doc.embedFont(await fetchFont(base + 'fonts/DejaVuSans-Bold.ttf'), { subset: true }),
    thai: null, cjk: null, missing: [],
  };
  const needed = collectScripts(data);
  if (needed.has('thai')) { try { fonts.thai = await doc.embedFont(await fetchFont(base + 'fonts/NotoSansThai-Regular.ttf'), { subset: true }); } catch { fonts.missing.push('thai'); } }
  if (needed.has('cjk')) { try { fonts.cjk = await doc.embedFont(await fetchFont(base + 'fonts/NotoSansCJK-Subset.ttf'), { subset: true }); } catch { fonts.missing.push('cjk'); } }
  void PDFLib;
  return fonts;
}

// Split a string into runs that one font can draw. Characters a font lacks are replaced by '?'.
function runs(text, fonts, bold = false) {
  const out = [];
  let cur = null;
  for (const ch of String(text ?? '')) {
    let sc = scriptOf(ch);
    if (/\s/.test(ch) && cur) sc = cur.script;
    let font = sc === 'thai' ? fonts.thai : sc === 'cjk' ? fonts.cjk : (bold ? fonts.bold : fonts.regular);
    let c = ch;
    if (!font) { font = bold ? fonts.bold : fonts.regular; c = '?'; sc = 'latin'; }
    if (sc === 'latin' && !/\s/.test(c)) { try { font.widthOfTextAtSize(c, 10); } catch { c = '?'; } }
    if (cur && cur.font === font) cur.text += c; else { cur = { font, text: c, script: sc }; out.push(cur); }
  }
  return out;
}
const widthOf = (rs, size) => rs.reduce((w, r) => w + r.font.widthOfTextAtSize(r.text, size), 0);

function wrap(text, fonts, size, maxWidth, bold = false) {
  const lines = [];
  for (const para of String(text ?? '').split(/\r?\n/)) {
    const words = para.split(/(\s+)/).filter((w) => w.length);
    let line = '';
    const push = () => { if (line.trim().length) lines.push(line.trimEnd()); line = ''; };
    for (const w of words) {
      const cand = line + w;
      if (widthOf(runs(cand, fonts, bold), size) <= maxWidth) { line = cand; continue; }
      if (line.trim()) push();
      if (widthOf(runs(w, fonts, bold), size) <= maxWidth || /^\s+$/.test(w)) { line = w.trimStart(); continue; }
      // very long token (CJK string without spaces): break by character
      let chunk = '';
      for (const ch of w) { if (widthOf(runs(chunk + ch, fonts, bold), size) > maxWidth && chunk) { lines.push(chunk); chunk = ''; } chunk += ch; }
      line = chunk;
    }
    push();
    if (!para.trim()) lines.push('');
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.length ? lines : [''];
}

function drawRuns(page, rs, x, y, size, color) {
  let cx = x;
  for (const r of rs) { page.drawText(r.text, { x: cx, y, size, font: r.font, color }); cx += r.font.widthOfTextAtSize(r.text, size); }
}

class Layout {
  constructor(doc, data, fonts, paper, title) {
    this.doc = doc; this.data = data; this.fonts = fonts; this.title = title;
    this.size = paper === 'Letter' ? LETTER : A4;
    this.margin = mm(14); this.bottom = mm(16); this.width = this.size[0] - 2 * this.margin;
    this.rgb = globalThis.PDFLib.rgb; this.black = this.rgb(0, 0, 0); this.grey = this.rgb(0.4, 0.4, 0.4); this.red = this.rgb(0.54, 0.11, 0.11);
    this.pageNo = 0; this.newPage();
  }
  newPage() {
    this.page = this.doc.addPage(this.size); this.pageNo += 1; this.y = this.size[1] - mm(12);
    const { page } = this;
    page.drawText(`${this.title}  ${this.data.invoice_no}  Rev.${this.data.version}  generated ${this.data.generated_at}`, { x: this.margin, y: mm(10), size: 7.5, font: this.fonts.regular, color: this.grey });
    const pn = `Page ${this.pageNo}`;
    page.drawText(pn, { x: this.size[0] - this.margin - this.fonts.regular.widthOfTextAtSize(pn, 7.5), y: mm(10), size: 7.5, font: this.fonts.regular, color: this.grey });
    if (this.data.is_draft) {
      const { degrees } = globalThis.PDFLib;
      page.drawText('DRAFT', { x: this.size[0] / 2 - 150, y: this.size[1] / 2 - 90, size: 72, font: this.fonts.bold, color: this.rgb(0.85, 0.1, 0.1), opacity: 0.12, rotate: degrees(35) });
    }
  }
  ensure(h) { if (this.y - h < this.bottom) this.newPage(); }
  text(str, { size = 8.5, bold = false, color = null, x = null, width = null, align = 'left', gap = 2 } = {}) {
    const w = width ?? this.width; const x0 = x ?? this.margin;
    const lines = wrap(str, this.fonts, size, w, bold);
    for (const ln of lines) {
      this.ensure(size + gap);
      const rs = runs(ln, this.fonts, bold);
      const lw = widthOf(rs, size);
      const lx = align === 'right' ? x0 + w - lw : align === 'center' ? x0 + (w - lw) / 2 : x0;
      this.y -= size;
      drawRuns(this.page, rs, lx, this.y, size, color || this.black);
      this.y -= gap;
    }
  }
  space(h) { this.y -= h; }
  // cells: [{text, bold, align, color, sub}] ; widths in fractions of this.width
  table(headers, rowsData, fracs, { size = 8, headerBg = true, align = [] } = {}) {
    const widths = fracs.map((f) => f * this.width);
    const pad = 3;
    const measure = (cells) => Math.max(...cells.map((c, i) => {
      const main = wrap(c.text, this.fonts, size, widths[i] - 2 * pad, c.bold).length * (size + 2);
      const sub = c.sub ? wrap(c.sub, this.fonts, size - 1.5, widths[i] - 2 * pad).length * (size + 0.5) : 0;
      return main + sub;
    })) + 2 * pad;
    const drawRow = (cells, h, isHeader) => {
      const top = this.y;
      let x = this.margin;
      if (isHeader && headerBg) this.page.drawRectangle({ x, y: top - h, width: this.width, height: h, color: this.rgb(0.91, 0.91, 0.91) });
      cells.forEach((c, i) => {
        const w = widths[i];
        this.page.drawRectangle({ x, y: top - h, width: w, height: h, borderColor: this.rgb(0.6, 0.6, 0.6), borderWidth: 0.4 });
        let cy = top - pad;
        const a = c.align || align[i] || 'left';
        for (const ln of wrap(c.text, this.fonts, size, w - 2 * pad, c.bold || isHeader)) {
          const rs = runs(ln, this.fonts, c.bold || isHeader); const lw = widthOf(rs, size);
          const lx = a === 'right' ? x + w - pad - lw : x + pad;
          cy -= size; drawRuns(this.page, rs, lx, cy, size, c.color || this.black); cy -= 2;
        }
        if (c.sub) for (const ln of wrap(c.sub, this.fonts, size - 1.5, w - 2 * pad)) { const rs = runs(ln, this.fonts); cy -= size - 1.5; drawRuns(this.page, rs, x + pad, cy, size - 1.5, this.grey); cy -= 0.5; }
        x += w;
      });
      this.y = top - h;
    };
    const headCells = headers.map((h) => ({ text: h }));
    const hh = measure(headCells);
    this.ensure(hh + size * 3);
    drawRow(headCells, hh, true);
    const maxRow = this.size[1] - mm(12) - this.bottom - hh - 4;
    const splitRow = (cells) => {
      // a row taller than a page (long package contents): split each cell's wrapped lines into chunks
      const wrapped = cells.map((c, i) => wrap(c.text, this.fonts, size, widths[i] - 2 * pad, c.bold));
      const perChunk = Math.max(1, Math.floor((maxRow - 2 * pad) / (size + 2)) - 1);
      const n = Math.ceil(Math.max(...wrapped.map((w) => w.length)) / perChunk);
      const out = [];
      for (let k = 0; k < n; k++) out.push(cells.map((c, i) => ({ ...c, sub: k === 0 ? c.sub : '', text: wrapped[i].slice(k * perChunk, (k + 1) * perChunk).join('\n') })));
      return out;
    };
    for (const cells of rowsData) {
      let h = measure(cells);
      const parts = h > maxRow ? splitRow(cells) : [cells];
      for (const part of parts) {
        h = measure(part);
        if (this.y - h < this.bottom) { this.newPage(); drawRow(headCells, hh, true); }
        drawRow(part, h, false);
      }
    }
  }
  box(leftLines, rightLines, size = 8) {
    // two-column bordered box (parties)
    const half = this.width / 2, pad = 5;
    const h = Math.max(leftLines.length, rightLines.length) * (size + 2.5) + 2 * pad;
    this.ensure(h);
    const top = this.y;
    this.page.drawRectangle({ x: this.margin, y: top - h, width: this.width, height: h, borderColor: this.black, borderWidth: 0.6 });
    this.page.drawLine({ start: { x: this.margin + half, y: top }, end: { x: this.margin + half, y: top - h }, thickness: 0.6, color: this.black });
    [[leftLines, this.margin], [rightLines, this.margin + half]].forEach(([lines, x]) => {
      let cy = top - pad;
      for (const l of lines) { cy -= size; drawRuns(this.page, runs(l.text, this.fonts, l.bold), x + pad, cy, size, l.color || this.black); cy -= 2.5; }
    });
    this.y = top - h;
  }
  kv(pairs, size = 8) {
    // 2 x N grid of label/value, like the terms table
    const cols = [0.17, 0.33, 0.17, 0.33].map((f) => f * this.width);
    const pad = 3;
    for (let i = 0; i < pairs.length; i += 2) {
      const row = pairs.slice(i, i + 2);
      const cells = []; row.forEach(([k, v]) => cells.push({ text: k, bold: true }, { text: v || '—' })); while (cells.length < 4) cells.push({ text: '' }, { text: '' });
      const h = Math.max(...cells.map((c, j) => wrap(c.text, this.fonts, size, cols[j] - 2 * pad, c.bold).length)) * (size + 2) + 2 * pad;
      this.ensure(h);
      const top = this.y; let x = this.margin;
      cells.forEach((c, j) => {
        this.page.drawRectangle({ x, y: top - h, width: cols[j], height: h, borderColor: this.rgb(0.6, 0.6, 0.6), borderWidth: 0.4 });
        let cy = top - pad;
        for (const ln of wrap(c.text, this.fonts, size, cols[j] - 2 * pad, c.bold)) { cy -= size; drawRuns(this.page, runs(ln, this.fonts, c.bold), x + pad, cy, size, this.black); cy -= 2; }
        x += cols[j];
      });
      this.y = top - h;
    }
  }
}

function partyLines(title, p, L) {
  const lines = [{ text: title, bold: true }];
  lines.push(p.name ? { text: p.name } : { text: '— not set —', color: L.red });
  for (const a of p.address_lines) lines.push({ text: a });
  if (p.contact) lines.push({ text: `Attn: ${p.contact}` });
  if (p.phone) lines.push({ text: `Tel: ${p.phone}` });
  if (p.mobile) lines.push({ text: `Mobile: ${p.mobile}` });
  if (p.email) lines.push({ text: p.email });
  return lines;
}

function header(L, title) {
  const d = L.data;
  L.text(title, { size: 18, bold: true, align: 'center', gap: 6 });
  const metaX = L.margin + L.width * 0.3;
  for (const [k, v] of [['Invoice No.', d.invoice_no], ['Invoice Date', d.invoice_date], ['Shipment Ref.', d.shipment_code], ['Revision', `Rev.${d.version}` + (d.is_draft ? '  (DRAFT)' : '')]]) {
    const y = L.y;
    L.text(k, { size: 8.5, bold: true, x: metaX, width: L.width * 0.18, gap: 1.5 });
    const after = L.y; L.y = y;
    L.text(v, { size: 8.5, x: metaX + L.width * 0.18, width: L.width * 0.4, gap: 1.5 });
    L.y = Math.min(after, L.y);
  }
  L.space(4);
  L.box(partyLines('SHIPPER / EXPORTER', d.shipper, L), partyLines('CONSIGNEE / IMPORTER', d.importer, L));
  L.space(4);
  L.kv([
    ['Country of Purchase / Export', d.origin_country], ['Country of Destination', d.destination_country],
    ['Shipping Method', d.shipping_method], ['Trade Terms (Incoterms)', d.incoterm],
    ['Duties & Taxes', d.duties_text], ['Carrier / Tracking', [d.carrier, d.tracking_no].filter(Boolean).join(' / ')],
    ['Ship Date', d.ship_date],
  ]);
  L.space(6);
}

function footer(L) {
  const d = L.data;
  if (d.is_draft && d.warnings.length) {
    L.space(6);
    L.text('Open points (document is a DRAFT until resolved):', { size: 7.5, bold: true, color: L.red });
    for (const w of d.warnings) L.text('• ' + w, { size: 7.5, color: L.red, gap: 1.5 });
  }
  if (L.fonts.missing.length) L.text('• Some original-language text could not be rendered (font missing) and is shown as "?".', { size: 7.5, color: L.red, gap: 1.5 });
  L.space(10);
  L.text('I hereby certify that the information on this document is true and correct and that the goods are as described. Values are the purchase prices shown on the original receipts, in the currency of purchase.', { size: 7.5, color: L.grey });
  L.space(16);
  L.ensure(40);
  const y = L.y;
  L.text('Signature: ________________________________', { size: 8, width: L.width * 0.55 });
  const after = L.y; L.y = y;
  L.text(`Name: ${d.prepared_by}\n${d.importer.name}\nDate: ${d.invoice_date}`, { size: 8, x: L.margin + L.width * 0.55, width: L.width * 0.45 });
  L.y = Math.min(after, L.y);
}

export async function renderCommercialInvoice(data, paper = 'A4', base = './') {
  const { PDFDocument } = globalThis.PDFLib;
  const doc = await PDFDocument.create();
  doc.setTitle(`Commercial Invoice ${data.invoice_no}`); doc.setAuthor(data.importer.name);
  const fonts = await loadFonts(doc, data, base);
  const L = new Layout(doc, data, fonts, paper, 'Commercial Invoice');
  header(L, 'COMMERCIAL INVOICE');
  const rows = data.lines.map((l) => [
    { text: String(l.no), align: 'right' },
    { text: l.description, sub: [l.description_raw !== l.description ? l.description_raw : '', l.hs_code ? `HS ${l.hs_code}` : ''].filter(Boolean).join('  ') },
    { text: l.store, sub: [l.purchase_date, l.receipt_number ? `#${l.receipt_number}` : ''].filter(Boolean).join('  ') },
    { text: qty(l.qty) + (l.unit ? ` ${l.unit}` : ''), align: 'right' },
    { text: money(l.unit_price, l.currency), align: 'right' },
    { text: money(l.amount, l.currency), align: 'right' },
    { text: l.currency },
  ]);
  if (!rows.length) rows.push([{ text: '' }, { text: 'No product lines.' }, { text: '' }, { text: '' }, { text: '' }, { text: '' }, { text: '' }]);
  L.table(['No.', 'Description of Goods', 'Store / Receipt', 'Qty', 'Unit Price', 'Amount', 'Cur.'], rows, [0.065, 0.355, 0.2, 0.08, 0.12, 0.12, 0.06]);
  L.space(4);
  const tot = data.totals.map((t) => [{ text: t.currency, bold: true }, { text: String(t.lines), align: 'right' }, { text: formatQtyByUnit(t.qty_by_unit) || '—', align: 'right' },
    { text: money(t.amount, t.currency) + (t.missing_amount ? ` (+${t.missing_amount} line(s) without amount)` : ''), align: 'right' }]);
  L.ensure(20 * (tot.length + 1));
  const saveMargin = L.margin, saveWidth = L.width;
  L.margin = saveMargin + saveWidth * 0.3; L.width = saveWidth * 0.7;
  L.table(['Currency', 'Lines', 'Total Qty (per unit)', 'Total Amount'], tot, [0.14, 0.1, 0.46, 0.3], { align: ['left', 'right', 'right', 'right'] });
  L.margin = saveMargin; L.width = saveWidth;
  footer(L);
  return doc.save();
}

export async function renderPackingList(data, paper = 'A4', base = './') {
  const { PDFDocument } = globalThis.PDFLib;
  const doc = await PDFDocument.create();
  doc.setTitle(`Packing List ${data.invoice_no}`); doc.setAuthor(data.importer.name);
  const fonts = await loadFonts(doc, data, base);
  const L = new Layout(doc, data, fonts, paper, 'Packing List');
  header(L, 'PACKING LIST');
  const rows = data.packages.map((p) => [
    { text: String(p.package_no), align: 'right' }, { text: p.kind }, { text: p.dimensions || '—' },
    { text: qty(p.gross_weight_kg), align: 'right' }, { text: qty(p.net_weight_kg), align: 'right' },
    { text: p.lines.length ? p.lines.map((l) => `${l.description} × ${qty(l.qty)}`).join('\n') : '— no items assigned —', color: p.lines.length ? null : L.red },
  ]);
  if (data.packages.length && data.unassigned_lines.length) rows.push([{ text: '—', align: 'right' }, { text: 'Not assigned', color: L.red }, { text: '' }, { text: '' }, { text: '' }, { text: data.unassigned_lines.map((l) => `${l.description} × ${qty(l.qty)}`).join('\n') }]);
  if (!rows.length) rows.push([{ text: '' }, { text: '' }, { text: '' }, { text: '' }, { text: '' }, { text: 'Package count, dimensions and weights to be completed by the carrier at pick-up. All goods listed below (itemised contents).' }]);
  L.table(['Pkg No.', 'Type', 'Dimensions', 'Gross Wt (kg)', 'Net Wt (kg)', 'Contents'], rows, [0.08, 0.13, 0.16, 0.1, 0.1, 0.43]);
  L.space(4);
  const summary = [[{ text: 'Total Packages', bold: true }, { text: String(data.packages.length), align: 'right' }],
    [{ text: 'Total Gross Weight', bold: true }, { text: data.total_gross_weight !== null ? `${data.total_gross_weight} kg` : '—', align: 'right' }],
    [{ text: 'Total Quantity', bold: true }, { text: data.total_qty_by_unit || '—', align: 'right' }]];
  const saveMargin = L.margin, saveWidth = L.width;
  L.margin = saveMargin + saveWidth * 0.35; L.width = saveWidth * 0.65;
  L.table(['', ''], summary, [0.32, 0.68], { headerBg: false });
  L.margin = saveMargin; L.width = saveWidth;
  L.space(8);
  L.text('Itemised contents', { size: 10, bold: true, gap: 4 });
  const rows2 = data.goods_lines.map((l) => [{ text: String(l.no), align: 'right' }, { text: l.description }, { text: qty(l.qty) + (l.unit ? ` ${l.unit}` : ''), align: 'right' },
    { text: l.package_no ? String(l.package_no) : '—', align: 'right' }, { text: l.store }, { text: l.purchase_date || '' }]);
  L.table(['No.', 'Description of Goods', 'Qty', 'Pkg', 'Store', 'Date'], rows2, [0.06, 0.44, 0.1, 0.07, 0.2, 0.13]);
  footer(L);
  return doc.save();
}


// Printable "fill-in" receipt for sellers who give no receipt (street markets, artists).
// Product names are pre-printed in English; the seller only writes qty, price and signs.
export async function renderReceiptPad(settings, { paper = 'A4', copies = 4, items = null } = {}, base = './') {
  const { PDFDocument, rgb } = globalThis.PDFLib;
  const doc = await PDFDocument.create();
  doc.setTitle('Purchase Receipt (blank)'); doc.setAuthor(settings.importer.name || '');
  doc.registerFontkit(globalThis.fontkit);
  const reg = await doc.embedFont(await fetchFont(base + 'fonts/DejaVuSans.ttf'), { subset: true });
  const bold = await doc.embedFont(await fetchFont(base + 'fonts/DejaVuSans-Bold.ttf'), { subset: true });
  const size = paper === 'Letter' ? LETTER : A4;
  const list = (items || settings.pad_items || []).filter(Boolean);
  const black = rgb(0, 0, 0), grey = rgb(0.45, 0.45, 0.45), line = rgb(0.55, 0.55, 0.55);
  for (let c = 0; c < copies; c++) {
    const page = doc.addPage(size);
    const M = mm(14); const W = size[0] - 2 * M; let y = size[1] - mm(16);
    const txt = (t, x, yy, s = 9, f = reg, color = black) => page.drawText(t, { x, y: yy, size: s, font: f, color });
    txt('PURCHASE RECEIPT', M, y, 16, bold); txt('(buyer-prepared receipt — please fill in quantity, price and sign)', M + bold.widthOfTextAtSize('PURCHASE RECEIPT', 16) + 10, y + 2, 7.5, reg, grey); y -= 16;
    txt(`Buyer: ${settings.importer.name || ''}  ${(settings.importer.address_lines || []).join(', ')}`, M, y, 7.5, reg, grey); y -= 10;
    txt(`Attn: ${settings.importer.contact_person || ''}   Tel: ${settings.importer.phone || ''}   ${settings.importer.email || ''}`, M, y, 7.5, reg, grey); y -= 14;
    // header fields
    const field = (label, x, w, yy) => { txt(label, x, yy + 3, 7.5, bold); page.drawLine({ start: { x: x + reg.widthOfTextAtSize(label, 7.5) + 20, y: yy }, end: { x: x + w, y: yy }, thickness: 0.6, color: line }); };
    field('Date (YYYY-MM-DD):', M, W * 0.48, y); field('Place / City, State:', M + W * 0.52, W * 0.48, y); y -= 18;
    field('Seller name / shop / artist:', M, W, y); y -= 18;
    field('Seller phone or email:', M, W * 0.48, y); field('Currency:', M + W * 0.52, W * 0.48, y); txt('USD / THB / CNY', M + W * 0.52 + 60, y + 3, 7, reg, grey); y -= 20;
    // table
    const cols = [0.47, 0.11, 0.17, 0.25].map((f) => f * W); const heads = ['Description of goods', 'Qty', 'Unit price', 'Amount'];
    const rowH = 24;
    const drawRow = (cells, yy, isHead = false, pre = true) => {
      let x = M;
      cells.forEach((t, i) => {
        page.drawRectangle({ x, y: yy - rowH, width: cols[i], height: rowH, borderColor: line, borderWidth: 0.5, color: isHead ? rgb(0.92, 0.92, 0.92) : undefined });
        if (t) txt(t, x + 4, yy - 15, 9, isHead ? bold : reg, isHead ? black : (pre ? black : grey));
        x += cols[i];
      });
    };
    drawRow(heads, y, true); y -= rowH;
    for (const it of list) { drawRow([it, '', '', ''], y); y -= rowH; }
    for (let i = 0; i < 4; i++) { drawRow(['', '', '', ''], y); y -= rowH; }
    // totals
    drawRow(['', '', 'SUBTOTAL', ''], y); y -= rowH; drawRow(['', '', 'TAX', ''], y); y -= rowH;
    let x = M; page.drawRectangle({ x: M + cols[0] + cols[1], y: y - rowH, width: cols[2] + cols[3], height: rowH, borderColor: black, borderWidth: 1 });
    txt('TOTAL', M + cols[0] + cols[1] + 4, y - 15, 10, bold); y -= rowH + 10; void x;
    txt('Paid by:   [ ] Cash    [ ] Card    [ ] Other', M, y, 9); y -= 22;
    field('Seller signature:', M, W * 0.48, y); field('Buyer signature:', M + W * 0.52, W * 0.48, y); y -= 16;
    txt('Keep with the goods. This receipt is used for the Commercial Invoice and Japanese import declaration (FOREST.inc).', M, y, 7, reg, grey);
    txt('Tick or write the quantity next to the goods bought. Unlisted goods: write the name and material in a blank row.', M, y - 9, 7, reg, grey);
    txt(`${c + 1} / ${copies}`, size[0] - M - 20, mm(8), 7, reg, grey);
  }
  return doc.save();
}


function fitText(text, font, size, maxW) {
  let t = String(text || '');
  if (font.widthOfTextAtSize(t, size) <= maxW) return t;
  while (t.length > 1 && font.widthOfTextAtSize(t + '…', size) > maxW) t = t.slice(0, -1);
  return t + '…';
}

// Quarter-page version: 4 small receipts per sheet (cut along the dotted lines).
// For street stalls and small sellers where only a few items are bought.
export async function renderReceiptPadQuarter(settings, { paper = 'A4', sheets = 2, items = null, rows = 7 } = {}, base = './') {
  const { PDFDocument, rgb } = globalThis.PDFLib;
  const doc = await PDFDocument.create();
  doc.setTitle('Purchase Receipt (small, 4 per sheet)'); doc.setAuthor(settings.importer.name || '');
  doc.registerFontkit(globalThis.fontkit);
  const reg = await doc.embedFont(await fetchFont(base + 'fonts/DejaVuSans.ttf'), { subset: true });
  const bold = await doc.embedFont(await fetchFont(base + 'fonts/DejaVuSans-Bold.ttf'), { subset: true });
  const size = paper === 'Letter' ? LETTER : A4;
  const list = (items || settings.pad_items || []).filter(Boolean).slice(0, rows);
  const black = rgb(0, 0, 0), grey = rgb(0.45, 0.45, 0.45), line = rgb(0.6, 0.6, 0.6);
  const cutLine = (page, x1, y1, x2, y2) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.4, color: grey, dashArray: [3, 3] });
  for (let sIdx = 0; sIdx < sheets; sIdx++) {
    const page = doc.addPage(size);
    const halfW = size[0] / 2, halfH = size[1] / 2;
    cutLine(page, halfW, 0, halfW, size[1]); cutLine(page, 0, halfH, size[0], halfH);
    for (const [ox, oy] of [[0, halfH], [halfW, halfH], [0, 0], [halfW, 0]]) {
      const M = mm(7); const x0 = ox + M, W = halfW - 2 * M; let y = oy + halfH - mm(8);
      const txt = (t, x, yy, sz = 7.5, f = reg, color = black) => page.drawText(t, { x, y: yy, size: sz, font: f, color });
      const fieldLine = (label, x, w, yy) => { txt(label, x, yy + 2.5, 6.5, bold); page.drawLine({ start: { x: x + bold.widthOfTextAtSize(label, 6.5) + 4, y: yy }, end: { x: x + w, y: yy }, thickness: 0.5, color: line }); };
      txt('PURCHASE RECEIPT', x0, y, 11, bold); txt('fill in qty, price, sign', x0 + bold.widthOfTextAtSize('PURCHASE RECEIPT', 11) + 6, y + 1, 6, reg, grey); y -= 9;
      txt(`Buyer: ${settings.importer.name || ''} (${settings.importer.contact_person || ''})  ${settings.importer.email || ''}`, x0, y, 6, reg, grey); y -= 7;
      txt((settings.importer.address_lines || []).join(', '), x0, y, 6, reg, grey); y -= 11;
      fieldLine('Date:', x0, W * 0.46, y); fieldLine('Place:', x0 + W * 0.52, W * 0.48, y); y -= 13;
      fieldLine('Seller / shop:', x0, W, y); y -= 13;
      fieldLine('Phone / email:', x0, W * 0.62, y); txt('Currency:', x0 + W * 0.66, y + 2.5, 6.5, bold); txt('USD THB CNY', x0 + W * 0.66 + 34, y + 2.5, 6, reg, grey); y -= 12;
      const cols = [0.5, 0.12, 0.18, 0.2].map((f) => f * W); const rowH = 17;
      const drawRow = (cells, yy, isHead = false, boldText = false) => {
        let x = x0;
        cells.forEach((t, i) => {
          page.drawRectangle({ x, y: yy - rowH, width: cols[i], height: rowH, borderColor: line, borderWidth: 0.45, color: isHead ? rgb(0.92, 0.92, 0.92) : undefined });
          if (t) txt(fitText(t, isHead || boldText ? bold : reg, 6.5, cols[i] - 5), x + 2.5, yy - 11.5, 6.5, isHead || boldText ? bold : reg);
          x += cols[i];
        });
      };
      drawRow(['Description of goods', 'Qty', 'Unit price', 'Amount'], y, true); y -= rowH;
      for (const it of list) { drawRow([it, '', '', ''], y); y -= rowH; }
      for (let i = 0; i < 2; i++) { drawRow(['', '', '', ''], y); y -= rowH; }
      drawRow(['', '', 'TOTAL', ''], y, false, true); y -= rowH + 7;
      txt('Paid by:  [ ] Cash   [ ] Card', x0, y, 7); y -= 15;
      fieldLine('Seller signature:', x0, W * 0.6, y); y -= 10;
      txt('Unlisted goods: write name + material in a blank row. Keep with the goods (FOREST.inc import record).', x0, y, 5.2, reg, grey);
    }
    page.drawText(`${sIdx + 1} / ${sheets}`, { x: size[0] - mm(12), y: mm(4), size: 6, font: reg, color: grey });
  }
  return doc.save();
}


// Business-card sheets: 10 cards per A4 (2 x 5, 91 x 55 mm, A-one 51002 layout: 14 mm left, 11 mm top margin).
// Minimal fields only; the item names are written by hand.
export async function renderReceiptCards(settings, { sheets = 1, single = false } = {}, base = './') {
  const { PDFDocument, rgb } = globalThis.PDFLib;
  const doc = await PDFDocument.create();
  doc.setTitle('Purchase Receipt (business-card size)'); doc.setAuthor(settings.importer.name || '');
  doc.registerFontkit(globalThis.fontkit);
  const reg = await doc.embedFont(await fetchFont(base + 'fonts/DejaVuSans.ttf'), { subset: true });
  const bold = await doc.embedFont(await fetchFont(base + 'fonts/DejaVuSans-Bold.ttf'), { subset: true });
  const size = A4; const cardW = mm(91), cardH = mm(55), left = mm(14), top = mm(11);
  const black = rgb(0, 0, 0), grey = rgb(0.45, 0.45, 0.45), line = rgb(0.55, 0.55, 0.55);
  const drawCard = (page, ox, oyTop, outline) => {
      const M = mm(3); const x0 = ox + M, W = cardW - 2 * M; let y = oyTop - M - 7;
      const txt = (t, x, yy, sz = 6.5, f = reg, color = black) => page.drawText(t, { x, y: yy, size: sz, font: f, color });
      const fl = (label, x, w, yy, lsz = 6) => { txt(label, x, yy + 2, lsz, bold); page.drawLine({ start: { x: x + bold.widthOfTextAtSize(label, lsz) + 3, y: yy }, end: { x: x + w, y: yy }, thickness: 0.45, color: line }); };
      if (outline) page.drawRectangle({ x: ox, y: oyTop - cardH, width: cardW, height: cardH, borderColor: rgb(0.85, 0.85, 0.85), borderWidth: 0.3 });
      txt('PURCHASE RECEIPT', x0, y, 8, bold); txt(`${settings.importer.name || ''} · ${settings.importer.contact_person || ''}`, x0 + bold.widthOfTextAtSize('PURCHASE RECEIPT', 8) + 5, y + 0.5, 5.5, reg, grey); y -= 10;
      fl('Date:', x0, W * 0.44, y); fl('Place:', x0 + W * 0.48, W * 0.52, y); y -= 11;
      fl('Seller / tel:', x0, W, y); y -= 10;
      const cols = [0.52, 0.14, 0.34].map((f) => f * W); const rowH = 12.5;
      const row = (cells, yy, head = false) => { let x = x0; cells.forEach((t, i) => { page.drawRectangle({ x, y: yy - rowH, width: cols[i], height: rowH, borderColor: line, borderWidth: 0.4, color: head ? rgb(0.93, 0.93, 0.93) : undefined }); if (t) txt(t, x + 2, yy - 8.5, 5.8, head ? bold : reg); x += cols[i]; }); };
      row(['Item (name, material)', 'Qty', 'Price / Amount'], y, true); y -= rowH;
      for (let i = 0; i < 3; i++) { row(['', '', ''], y); y -= rowH; }
      row(['', 'TOTAL', ''], y); y -= rowH + 6;
      txt('Paid: [ ] Cash [ ] Card    Currency: USD / THB / CNY', x0, y, 5.5); y -= 11;
      fl('Seller signature:', x0, W * 0.62, y);
      txt('FOREST.inc import record', x0 + W * 0.66, y + 2, 4.8, reg, grey);
  };
  if (single) {
    // one pre-cut business card per page: the page IS the card (91 x 55 mm, landscape)
    for (let i = 0; i < sheets; i++) { const page = doc.addPage([cardW, cardH]); drawCard(page, 0, cardH, false); }
    return doc.save();
  }
  for (let sIdx = 0; sIdx < sheets; sIdx++) {
    const page = doc.addPage(size);
    for (let r = 0; r < 5; r++) for (let c = 0; c < 2; c++) drawCard(page, left + c * cardW, size[1] - top - r * cardH, true);
  }
  return doc.save();
}
