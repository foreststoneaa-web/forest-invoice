// Pay-per-use receipt reading with the Claude API, called directly from the
// device (raw HTTPS: this app has no build step or server). The key is stored
// on this phone only. Same rules as the server edition: transcribe what is
// printed, never infer; doubtful points go to unclear_points.
export const AI_MODEL = 'claude-opus-5-5';
const API_URL = 'https://api.anthropic.com/v1/messages';
const PRICE_IN = 4 / 1e6, PRICE_OUT = 20 / 1e6; // USD per token (Claude Opus 5.5)

export const SYSTEM_PROMPT = `You transcribe purchase receipts, store invoices, handwritten sales slips and order confirmations for an import bookkeeping system.

Rules:
- Transcribe only what is printed or written in the image. Never infer, estimate, round, or fill in a value that is not visible. Use an empty string "" for anything not shown.
- Keep product descriptions in the original language exactly as written (abbreviations included). Provide description_en as a faithful English rendering when you can; otherwise "".
- A line is a product only if it represents merchandise. Tax, fees, discounts, deposits, tips, subtotals and totals are not products (is_product=false) but should still be listed so the operator can see them.
- If quantity is not shown on a line, quantity is "" even if it is probably 1. Quantity words like "6 PC" or "1 BOX" count as quantity with unit.
- Weights: write quantity as a decimal number and put the unit in the "unit" field. Convert fractions and pounds/ounces: "33 1/4 lbs" -> quantity "33.25", unit "lb"; "6 lbs 5 oz" -> "6.31", unit "lb"; "20 3/4" -> "20.75". Never run the digits of a fraction together (33 1/4 is not 3314).
- A line that has a description but no amount, followed by a line that completes it (e.g. "Clear Qtz 15 lb" then "orange stickers 6 pcs 15 lbs 15/lb 225"), is ONE item: merge them into a single line with the combined description.
- Discounts: (a) a percentage written for ONE line ("$298 retail -60% = 119.20") -> that line's amount is the discounted figure (119.20) and the list price goes in notes; (b) a percentage or deduction written under a GROUP of lines ("Total $913 NET -20% = 730.40") -> apply it to each line of that group (amount = line x 0.8, rounded to cents) and say so in notes, so that the lines add up to the discounted group total; (c) a lump-sum deduction that cannot be attributed ("less 94") -> a separate line with is_product=false and a NEGATIVE amount ("-94"). In every case the product lines plus any discount lines must equal the amount actually paid.
- "total" is the final amount actually due/paid after all discounts (the last "Total Due" / circled figure), not an intermediate subtotal; put the subtotal in "subtotal". If a percentage discount (e.g. "50%") or a lump-sum deduction is written, say so in unclear_points with the figures.
- If a line shows two prices (a list price and an overwritten or hand-noted discounted price), use the price that matches the amount column and mention the other in the line's notes.
- Seller product codes (e.g. "ASCB 240", "RYT01") are copied into description exactly; description_en stays "" unless the goods are identifiable from the text.
- Wholesale "piece price" rows: when a row lists individual prices for each specimen (e.g. "8 8 6 6 6 6 6 6 4" with a list total $56), the quantity is the COUNT of those prices (9) with unit "pcs", and the amount is the row's final (discounted) total. Several rows of the same mineral are separate lines, each with its own count. Put the list of piece prices in notes.
- A row like "VERACRUZ AMETHYST FLAT $90" with no piece prices is one item: quantity "1", unit "flat".
- Do not derive country or currency from assumptions. Report them only when the receipt itself shows them (a "$" sign alone is not enough for USD). A printed store address that names a city/country (e.g. 廣州市 -> CN, Tucson AZ USA -> US, Bangkok -> TH) DOES establish the country: fill the "country" field from it.
- Dates: give purchase_date as YYYY-MM-DD only when the written date is unambiguous; otherwise "" and put the written text in purchase_date_raw. Handwritten years are often ambiguous (2020 vs 2026, 2025 vs 2023): if any digit of the year could be read two ways, leave purchase_date "" and explain in unclear_points.
- List every uncertainty (unclear handwriting, crossed-out numbers, cut-off lines, several possible readings) in unclear_points in short English sentences.
- If several images are given they are pages/parts of the same receipt; merge them into one result without duplicating lines that overlap.
- Importer's purchasing profile (Tucson, Arizona, USA shows): the goods are almost always (1) natural quartz crystal rough - smoky/black, rose/pink, clear, golden/yellow/citrine, lemurian, clusters, points, flats, aura-coated quartz - or (2) silver jewelry, plain or set with turquoise or colored stones. Any line that says crystal, Qtz, quartz, cluster, point(s), lemurian or a color + "crystal" is natural quartz crystal rough: description_en = "Natural quartz crystal, rough (<variety as written>)", e.g. "Natural quartz crystal, rough (smoky)". Silver jewelry lines: description_en = "Sterling silver jewelry (<with turquoise / with colored stones>)". Do not apply this to goods that are clearly carvings, beads, bracelets or tumbled stones.
- A business card (or booth sign) may be placed above the receipt in the same photo. When it is, take store_name, address, phone/email and country from the card (the card belongs to the seller), and note "store name from business card" in unclear_points. Text on the card is never a product line.
- Two-part receipts (common at Native American jewelry shops in New Mexico): a handwritten invoice that only names the categories ("Silver 925", "Turquoise", "Ting") with one total, plus a separate register tape listing the price of each piece. Treat both images as ONE receipt. Make one line per category named on the invoice; quantity = the number of tape prices that belong to that category when it is clear, otherwise make a single line "Sterling silver jewelry with turquoise and stones, assorted" with quantity = the count of prices on the tape (unit "pcs"), amount = the total, and list every tape price in notes. The lines must add up to the amount paid.
- Japanese handwriting on a receipt from outside Japan (e.g. "黒水晶", "黄レム", "推奨") is the buyer's own memo, not the seller's text: keep it out of description and description_en; copy it into the line's notes instead.
- If the image is not a receipt, set is_receipt=false and explain in unclear_points.`;

// The API allows at most 16 nullable/union-typed fields per schema, so every text field is a
// plain string and "" stands for "not printed"; normalize() turns "" back into null.
const ITEM_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    description: { type: 'string' }, description_en: { type: 'string' }, quantity: { type: 'string' }, unit: { type: 'string' },
    unit_price: { type: 'string' }, amount: { type: 'string' }, is_product: { type: 'boolean' }, notes: { type: 'string' },
  },
  required: ['description', 'description_en', 'quantity', 'unit', 'unit_price', 'amount', 'is_product', 'notes'],
};
export const RECEIPT_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    is_receipt: { type: 'boolean' }, language: { type: 'string' }, store_name: { type: 'string' }, store_address: { type: 'string' },
    country: { type: 'string' }, purchase_date: { type: 'string' }, purchase_date_raw: { type: 'string' }, currency: { type: 'string' },
    receipt_number: { type: 'string' }, subtotal: { type: 'string' }, tax: { type: 'string' }, total: { type: 'string' },
    payment_method: { type: 'string' }, items: { type: 'array', items: ITEM_SCHEMA }, unclear_points: { type: 'array', items: { type: 'string' } },
  },
  required: ['is_receipt', 'language', 'store_name', 'store_address', 'country', 'purchase_date', 'purchase_date_raw', 'currency', 'receipt_number', 'subtotal', 'tax', 'total', 'payment_method', 'items', 'unclear_points'],
};

export class AiError extends Error {}

const nn = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
export function normalize(p) {
  return {
    is_receipt: !!p.is_receipt, language: nn(p.language), store_name: nn(p.store_name), store_address: nn(p.store_address), country: nn(p.country),
    purchase_date: nn(p.purchase_date), purchase_date_raw: nn(p.purchase_date_raw), currency: nn(p.currency), receipt_number: nn(p.receipt_number),
    subtotal: nn(p.subtotal), tax: nn(p.tax), total: nn(p.total), payment_method: nn(p.payment_method),
    items: (p.items || []).map((it) => ({ description: String(it.description || '').trim(), description_en: nn(it.description_en), quantity: nn(it.quantity), unit: nn(it.unit),
      unit_price: nn(it.unit_price), amount: nn(it.amount), is_product: !!it.is_product, notes: nn(it.notes) })).filter((it) => it.description),
    unclear_points: (p.unclear_points || []).map((x) => String(x)).filter(Boolean),
  };
}

// Photo -> JPEG base64 (EXIF orientation honoured, long edge capped, size capped).
export async function imageToBase64(file, maxEdge = 1568) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale)); canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height); bmp.close && bmp.close();
  let quality = 0.88, dataUrl;
  do { dataUrl = canvas.toDataURL('image/jpeg', quality); quality -= 0.12; } while (dataUrl.length > 4.5 * 1024 * 1024 && quality > 0.4);
  return dataUrl.split(',')[1];
}

export function buildRequest(images64, { model = AI_MODEL } = {}) {
  return {
    model, max_tokens: 16000,
    system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: [
      ...images64.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } })),
      { type: 'text', text: 'Transcribe this receipt into the required JSON structure.' },
    ] }],
    output_config: { effort: 'high', format: { type: 'json_schema', schema: RECEIPT_SCHEMA } },
    fallbacks: 'default',
  };
}

export function estimateCostUsd(usage) {
  if (!usage) return null;
  const inTok = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  return inTok * PRICE_IN + (usage.output_tokens || 0) * PRICE_OUT;
}

async function call(apiKey, body) {
  let res;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2026-10-21',
        'anthropic-beta': 'server-side-fallback-2026-07-01', 'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify(body),
    });
  } catch (e) { throw new AiError('通信できませんでした (電波状況を確認してください)。'); }
  if (!res.ok) {
    let msg = `API エラー ${res.status}`;
    try { const j = await res.json(); if (j.error && j.error.message) msg += `: ${j.error.message}`; } catch { /* ignore */ }
    if (res.status === 401) msg = 'API キーが無効です。設定画面で確認してください。';
    else if (res.status === 400 && /credit balance/i.test(msg)) msg = 'API のクレジット残高が足りません。platform.claude.com の Billing で追加してください。';
    else if (res.status === 429) msg = '読み取りの回数制限に達しました。1 分ほど待ってからもう一度。';
    else if (res.status === 529 || res.status >= 500) msg = 'Claude 側が混み合っています。少し待ってからもう一度。';
    throw new AiError(msg);
  }
  return res.json();
}

export async function readReceipt(apiKey, files, { onProgress } = {}) {
  if (!apiKey) throw new AiError('API キーが設定されていません (設定画面)。');
  onProgress && onProgress('写真を準備中…');
  const images = [];
  for (const f of files) images.push(await imageToBase64(f));
  onProgress && onProgress('AI が読み取り中… (10〜40 秒)');
  const res = await call(apiKey, buildRequest(images));
  if (res.stop_reason === 'refusal') throw new AiError('この画像は読み取りを断られました' + (res.stop_details && res.stop_details.explanation ? `: ${res.stop_details.explanation}` : '。'));
  if (res.stop_reason === 'max_tokens') throw new AiError('出力が長すぎて途中で切れました。写真を分けて試してください。');
  const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let parsed;
  try { parsed = normalize(JSON.parse(text)); } catch { throw new AiError('読み取り結果を解釈できませんでした。もう一度試してください。'); }
  return { parsed, usage: res.usage, model: res.model || AI_MODEL, cost_usd: estimateCostUsd(res.usage), raw: text };
}

// Cheapest possible check that the key works (a few tokens).
export async function testKey(apiKey) {
  const res = await call(apiKey, { model: AI_MODEL, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK.' }] });
  return { ok: true, model: res.model, cost_usd: estimateCostUsd(res.usage) };
}


// Business card -> shipper fields (company, person, address, phone, email). "" = not on the card.
export const CARD_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { company: { type: 'string' }, person: { type: 'string' }, title: { type: 'string' }, address_lines: { type: 'array', items: { type: 'string' } },
    phone: { type: 'string' }, email: { type: 'string' }, website: { type: 'string' }, notes: { type: 'string' } },
  required: ['company', 'person', 'title', 'address_lines', 'phone', 'email', 'website', 'notes'],
};
const CARD_PROMPT = `You transcribe business cards for shipping documents. Copy exactly what is printed; use "" (or an empty list) for anything not on the card. Do not invent or complete an address. address_lines: the postal address split into lines as printed, in English/Latin script when the card has it. notes: anything unclear.`;

export async function readBusinessCard(apiKey, files, { onProgress } = {}) {
  if (!apiKey) throw new AiError('API キーが設定されていません (設定画面)。');
  onProgress && onProgress('写真を準備中…');
  const images = [];
  for (const f of files) images.push(await imageToBase64(f, 1568));
  onProgress && onProgress('AI が名刺を読み取り中…');
  const body = {
    model: AI_MODEL, max_tokens: 4000,
    system: [{ type: 'text', text: CARD_PROMPT }],
    messages: [{ role: 'user', content: [...images.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } })), { type: 'text', text: 'Transcribe this business card into the required JSON structure.' }] }],
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: CARD_SCHEMA } },
    fallbacks: 'default',
  };
  const res = await call(apiKey, body);
  if (res.stop_reason === 'refusal') throw new AiError('この画像は読み取りを断られました。');
  const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let card;
  try { card = JSON.parse(text); } catch { throw new AiError('読み取り結果を解釈できませんでした。'); }
  const t = (v) => String(v || '').trim();
  return { company: t(card.company), person: t(card.person), title: t(card.title), address_lines: (card.address_lines || []).map(t).filter(Boolean), phone: t(card.phone), email: t(card.email), website: t(card.website), notes: t(card.notes), cost_usd: estimateCostUsd(res.usage) };
}


// HS code suggestions (6-digit, international part). Always a proposal: the forwarder /
// customs broker assigns the final national code. Product photos improve the result.
export const HS_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { items: { type: 'array', items: {
    type: 'object', additionalProperties: false,
    properties: { id: { type: 'string' }, hs6: { type: 'string' }, heading: { type: 'string' }, confidence: { type: 'string' }, reason_ja: { type: 'string' }, question_ja: { type: 'string' }, description_en: { type: 'string' } },
    required: ['id', 'hs6', 'heading', 'confidence', 'reason_ja', 'question_ja', 'description_en'],
  } } },
  required: ['items'],
};
const HS_PROMPT = `You classify goods for a Japanese importer's commercial invoice using the Harmonized System (HS 2022).
For each item give the most likely 6-digit HS code (format "1234.56"), the heading text in English, confidence ("high", "medium" or "low"), a one-sentence reason in Japanese, and - when the classification depends on a fact you cannot see (material, whether worked/unworked, intended use) - the question to ask the operator in Japanese (otherwise ""). Also give description_en: a short English goods description for a customs invoice (material + form, e.g. "Polished agate slices", "Natural quartz clusters, rough"), based on the photos and the printed text; when the printed text is only a seller's product code and no photo shows the goods, description_en is "". Use the product photos when given: they show the actual goods. Never invent facts about the goods; if two headings are plausible, pick the more likely one and say so in reason_ja with the alternative code. Importer profile: purchases in Tucson are mostly natural quartz crystal rough (smoky, rose, clear, golden, lemurian, clusters, points) -> 7103.10, and silver jewelry with turquoise or colored stones -> 7113.11; anything named "crystal"/"Qtz"/quartz is quartz rough unless it is clearly a carving, bead or bracelet. Return every item id you were given.`;

export async function suggestHsCodes(apiKey, items, { photos = [], onProgress } = {}) {
  if (!apiKey) throw new AiError('API キーが設定されていません (設定画面)。');
  if (!items.length) throw new AiError('明細がありません。');
  onProgress && onProgress(photos.length ? '写真を準備中…' : 'AI が HS コードを検討中…');
  const images = [];
  for (const f of photos) images.push(await imageToBase64(f, 1568));
  onProgress && onProgress('AI が HS コードを検討中… (10〜30 秒)');
  const list = items.map((it) => `- id=${it.id}: ${it.description_en || ''}${it.description_raw && it.description_raw !== it.description_en ? ` (as printed: ${it.description_raw})` : ''}${it.unit ? ` [unit: ${it.unit}]` : ''}`).join('\n');
  const body = {
    model: AI_MODEL, max_tokens: 8000,
    system: [{ type: 'text', text: HS_PROMPT }],
    messages: [{ role: 'user', content: [...images.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } })),
      { type: 'text', text: `Items bought abroad for import into Japan:\n${list}\n\nReturn the HS classification for each id.` }] }],
    output_config: { effort: 'high', format: { type: 'json_schema', schema: HS_SCHEMA } },
    fallbacks: 'default',
  };
  const res = await call(apiKey, body);
  if (res.stop_reason === 'refusal') throw new AiError('この内容は判定を断られました。');
  const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let out;
  try { out = JSON.parse(text); } catch { throw new AiError('判定結果を解釈できませんでした。'); }
  const t = (v) => String(v || '').trim();
  return { items: (out.items || []).map((x) => ({ id: t(x.id), hs6: t(x.hs6), heading: t(x.heading), confidence: t(x.confidence), reason_ja: t(x.reason_ja), question_ja: t(x.question_ja) })), cost_usd: estimateCostUsd(res.usage) };
}
