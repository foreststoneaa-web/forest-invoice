// Money helpers. Amounts are kept as strings exactly as entered; arithmetic is
// done on integer "cents" (3 decimals of precision) to avoid float drift.
const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND']);
const SCALE = 1000;

export function parseDecimal(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  let s = String(value).trim();
  if (!s) return null;
  s = s.replace(/[^0-9.,\-]/g, '');
  if (!s || s === '-' || s === '.' || s === ',') return null;
  if (s.includes(',') && s.includes('.')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (s.includes(',')) {
    const tail = s.split(',').pop();
    if (tail.length === 2 && (s.match(/,/g) || []).length === 1) s = s.replace(',', '.');
    else s = s.replace(/,/g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function toUnits(n) { return Math.round(n * SCALE); }
export function fromUnits(u) { return u / SCALE; }

export function sum(values) {
  let total = 0;
  for (const v of values) { const n = parseDecimal(v); if (n !== null) total += toUnits(n); }
  return fromUnits(total);
}

export function fmt(value, currency, blank = '') {
  const n = parseDecimal(value);
  if (n === null) return blank;
  const zero = ZERO_DECIMAL.has((currency || '').toUpperCase());
  return n.toLocaleString('en-US', { minimumFractionDigits: zero ? 0 : 2, maximumFractionDigits: zero ? 0 : 2 });
}

export function fmtQty(value, blank = '') {
  const n = parseDecimal(value);
  if (n === null) return blank;
  return Number.isInteger(n) ? n.toLocaleString('en-US') : String(n);
}

export function round2(n) { return Math.round(n * 100) / 100; }
