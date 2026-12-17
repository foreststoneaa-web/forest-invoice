// Turn receipt text (copied with iPhone Live Text) into a receipt draft.
// Same rules as the server version (app/textparse.py): nothing is inferred.
// Amount-less lines stay without amount, quantities only when printed,
// currency only when stated, ambiguous dates kept as raw text.

const TOTAL_WORDS = {
  subtotal: ['subtotal', 'sub total', 'sub-total', 'merchandise', '小計', '小计', 'รวมย่อย'],
  total: ['total', 'amount due', 'balance due', '合計', '総計', 'お買上', 'รวม', 'ยอดรวม', '应付', '實付', '实付', '合计', '总计'],
  tax: ['tax', 'vat', 'gst', 'hst', '消費税', '税', 'ภาษี', '增值税'],
};
const NON_PRODUCT_LINE_WORDS = ['fee', 'deposit', 'tip', 'gratuity', 'discount', 'coupon', 'savings', 'you saved', 'promo', 'rounding', 'service charge',
  '袋', '手数料', '値引', '割引', 'ส่วนลด', 'ค่าถุง', '折扣', '优惠'];
const SKIP_WORDS = ['cash', 'change', 'visa', 'mastercard', 'master card', 'amex', 'credit', 'debit', 'card', 'tender', 'paid', 'payment',
  'approval', 'auth', 'balance', 'points', 'member', 'お釣り', '釣銭', '現金', 'クレジット', 'เงินสด', 'เงินทอน', 'บัตร',
  '现金', '找零', '支付', '微信', '支付宝', 'thank', 'ありがとう', 'ขอบคุณ', 'tel', 'phone', 'fax', 'www.', 'http'];
const CURRENCY_HINTS = [
  [/\bUSD\b|US\$/i, 'USD'], [/\bTHB\b|฿|บาท/, 'THB'], [/\bCNY\b|\bRMB\b|人民币|元(?!気)/, 'CNY'], [/\bHKD\b|HK\$/, 'HKD'],
  [/\bJPY\b|円/, 'JPY'], [/\bKRW\b|원/, 'KRW'], [/\bTWD\b|NT\$/, 'TWD'], [/\bVND\b|₫/, 'VND'], [/\bEUR\b|€/, 'EUR'], [/\bGBP\b|£/, 'GBP'],
];
const MONEY_DEC_RE = /-?\d{1,3}(?:,\d{3})*\.\d{2}\b|-?\d+\.\d{2}\b/g;
const INT_TAIL_RE = /(?:^|\s)[$฿¥€£]?\s?(-?\d{1,3}(?:,\d{3})+|-?\d+)\s*(?:บาท|円|元|[A-Z]{3})?\s*$/;
const QTY_AT_RE = /(\d+(?:\.\d+)?)\s*(?:x|×|@|\*)\s*(\d[\d,]*(?:\.\d{1,2})?)/i;
const QTY_WORD_RE = /(?:qty|quantity|数量|จำนวน)\s*[:：]?\s*(\d+)/i;
const QTY_TRAIL_RE = /(?:^|\s)[x×]\s?(\d+)(?=\s|$)/i;
const QTY_LEAD_RE = /^(\d{1,3})\s+(?=[^\d])/;
const QTY_UNIT_RE = /(?:^|\s)(\d+(?:\.\d+)?)(?:\s*(pcs?|pieces?|lbs?|pounds?|kgs?|bags?|box(?:es)?|flats?|sets?|pairs?|lots?)|\s+(g|oz))\b\.?/i;
const DATE_ISO_RE = /\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/;
const DATE_ANY_RE = /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{4}[/.-]\d{1,2}[/.-]\d{1,2}\b|\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{2,4}\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b|\d{4}年\d{1,2}月\d{1,2}日/i;
const RECEIPT_NO_RE = /(?:\b(?:receipt|invoice|order|trans(?:action)?|ticket|ref|rec|no)\b|#|伝票|レシート|注文|单号|票号|เลขที่)\.?\s*(?:no\.?|number|#|№)?\s*[:：#]?\s*([A-Z0-9][A-Z0-9\-/]{3,})/i;
const TEXT_RE = /[A-Za-z฀-๿぀-ヿ一-鿿가-힯]/;

const norm = (s) => s.normalize('NFKC').replace(/　/g, ' ').replace(/[ \t]+/g, ' ').trim();
const matches = (words, low) => words.some((w) => low.includes(w));
function cleanAmount(tok) {
  tok = tok.trim();
  const neg = tok.endsWith('-') || tok.startsWith('-');
  return (neg ? '-' : '') + tok.replace(/[^\d.,]/g, '');
}
function trailingAmount(line, allowIntegers) {
  let m = null;
  for (const x of line.matchAll(MONEY_DEC_RE)) m = x;
  if (!m) {
    if (!allowIntegers) return [null, line];
    const mi = line.match(INT_TAIL_RE);
    if (mi && /[^\d\s.,$฿¥€£-]/.test(line.slice(0, mi.index))) return [cleanAmount(mi[1]), line.slice(0, mi.index).trim()];
    return [null, line];
  }
  return [cleanAmount(m[0]), (line.slice(0, m.index) + line.slice(m.index + m[0].length)).replace(/^[\s\-:]+|[\s\-:]+$/g, '')];
}

export function parseReceiptText(text) {
  const lines = text.split(/\r?\n/).map(norm).filter(Boolean);
  const items = [];
  const unclear = [];
  let store = null, dateIso = null, dateRaw = null, currency = null, receiptNo = null, subtotal = null, tax = null, total = null;
  const full = lines.join('\n');
  for (const [rx, code] of CURRENCY_HINTS) {
    if (rx.test(full)) {
      if (currency && currency !== code) { unclear.push('Several currency hints found; currency left blank.'); currency = null; break; }
      currency = code;
    }
  }
  if (full.includes('$') && !currency) unclear.push("'$' found but no country/currency code: currency left blank (could be USD, HKD, TWD ...).");
  for (const l of lines.slice(0, 6)) {
    if (TEXT_RE.test(l) && !DATE_ANY_RE.test(l) && l.replace(/\D/g, '').length < l.length / 2) { store = l; break; }
  }
  for (const l of lines) {
    if (!dateRaw) {
      const m = l.match(DATE_ANY_RE);
      if (m) {
        dateRaw = m[0];
        const mi = l.match(DATE_ISO_RE);
        if (mi) dateIso = `${mi[1]}-${String(Number(mi[2])).padStart(2, '0')}-${String(Number(mi[3])).padStart(2, '0')}`;
        else unclear.push(`Date '${dateRaw}' is ambiguous (day/month order or Buddhist year); enter it manually.`);
      }
    }
    if (!receiptNo) {
      const m = l.match(RECEIPT_NO_RE);
      if (m && !new RegExp('^(?:' + DATE_ANY_RE.source + ')$', 'i').test(m[1])) receiptNo = m[1];
    }
  }
  const allowIntegers = !MONEY_DEC_RE.test(full);
  MONEY_DEC_RE.lastIndex = 0;
  let pending = null;
  for (const l of lines) {
    let [amount, rest] = trailingAmount(l, allowIntegers);
    const low = l.toLowerCase();
    let kind = null;
    for (const k of ['subtotal', 'total', 'tax']) if (matches(TOTAL_WORDS[k], low)) { kind = k; break; }
    if (kind && amount !== null) {
      if (kind === 'total') total = amount; else if (kind === 'subtotal' && subtotal === null) subtotal = amount; else if (kind === 'tax') tax = amount;
      items.push({ description: l, description_en: null, quantity: null, unit: null, unit_price: null, amount, is_product: false, notes: null });
      continue;
    }
    if (matches(SKIP_WORDS, low)) { pending = null; continue; }
    const hasText = TEXT_RE.test(rest);
    if (amount === null) { if (hasText && !DATE_ANY_RE.test(l) && l !== store) pending = l; continue; }
    if (!hasText) { if (pending === null) continue; rest = pending + ' ' + rest; }
    pending = null;
    let qty = null, unitPrice = null, unit = null;
    let mq = rest.match(QTY_AT_RE);
    if (mq) { qty = mq[1]; unitPrice = cleanAmount(mq[2]); rest = (rest.slice(0, mq.index) + rest.slice(mq.index + mq[0].length)).trim(); }
    else if ((mq = rest.match(QTY_UNIT_RE))) { qty = mq[1]; unit = (mq[2] || mq[3]).toLowerCase(); rest = (rest.slice(0, mq.index) + rest.slice(mq.index + mq[0].length)).trim(); }
    else if ((mq = rest.match(QTY_WORD_RE))) { qty = mq[1]; rest = (rest.slice(0, mq.index) + rest.slice(mq.index + mq[0].length)).trim(); }
    else {
      const mt = rest.match(QTY_TRAIL_RE), ml = rest.match(QTY_LEAD_RE);
      if (mt) { qty = mt[1]; rest = (rest.slice(0, mt.index) + rest.slice(mt.index + mt[0].length)).trim(); }
      else if (ml) { qty = ml[1]; rest = rest.slice(ml[0].length).trim(); }
    }
    const desc = rest.replace(/^[\s\-:*]+|[\s\-:*]+$/g, '') || l;
    const descEn = /^[\x20-\x7E]+$/.test(desc) ? desc : null;
    items.push({ description: desc, description_en: descEn, quantity: qty, unit, unit_price: unitPrice, amount, is_product: !matches(NON_PRODUCT_LINE_WORDS, low), notes: null });
  }
  if (!items.length) unclear.push('No lines with amounts were found in the pasted text.');
  return { is_receipt: items.length > 0, store_name: store, purchase_date: dateIso, purchase_date_raw: dateRaw, currency, receipt_number: receiptNo,
    subtotal, tax, total, items, unclear_points: unclear };
}

// Fingerprint of the pasted text, used to refuse the exact same paste twice.
export async function fingerprint(text) {
  const data = new TextEncoder().encode(text.split(/\r?\n/).map(norm).filter(Boolean).join('\n'));
  if (globalThis.crypto?.subtle) {
    const h = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(h)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 0; for (const b of data) h = (h * 31 + b) >>> 0; return 'x' + h.toString(16);
}
