// Excel workbook (SheetJS community build): Commercial Invoice, Packing List, Purchase Details, Issues.
import { parseDecimal } from './money.js';
import { formatQtyByUnit } from './model.js';

const num = (v) => { const n = parseDecimal(v); return n === null ? null : n; };

export function buildWorkbook(data) {
  const XLSX = globalThis.XLSX;
  const wb = XLSX.utils.book_new();
  const head = (title) => [
    [title, '', '', data.is_draft ? 'DRAFT' : ''],
    [],
    ['Invoice No.', data.invoice_no, '', 'Shipper / Exporter', data.shipper.name || '— not set —'],
    ['Invoice Date', data.invoice_date, '', '', data.shipper.address_lines.join('\n')],
    ['Shipment Ref.', data.shipment_code, '', '', data.shipper.contact],
    ['Revision', `Rev.${data.version}`, '', 'Consignee / Importer', data.importer.name],
    ['Country of Purchase', data.origin_country, '', '', data.importer.address_lines.join('\n')],
    ['Country of Destination', data.destination_country, '', '', `Attn: ${data.importer.contact}`],
    ['Shipping Method', data.shipping_method, '', '', `Tel: ${data.importer.phone}` + (data.importer.mobile ? `  Mobile: ${data.importer.mobile}` : '')],
    ['Trade Terms (Incoterms)', data.incoterm, '', '', data.importer.email],
    ['Duties & Taxes', data.duties_text, '', 'Carrier / Tracking', [data.carrier, data.tracking_no].filter(Boolean).join(' / ')],
    ['Ship Date', data.ship_date],
    [],
  ];
  const inv = head('COMMERCIAL INVOICE');
  inv.push(['No.', 'Description of Goods', 'As printed', 'Store', 'Purchase Date', 'Receipt No.', 'Qty', 'Unit', 'Unit Price', 'Amount', 'Currency', 'HS Code']);
  for (const l of data.lines) inv.push([l.no, l.description, l.description_raw !== l.description ? l.description_raw : '', l.store, l.purchase_date, l.receipt_number, l.qty, l.unit, l.unit_price, l.amount, l.currency, l.hs_code]);
  inv.push([], ['Totals by currency'], ['Currency', 'Lines', 'Total Qty', 'Total Amount', 'Note']);
  for (const t of data.totals) inv.push([t.currency, t.lines, formatQtyByUnit(t.qty_by_unit), t.amount, t.missing_amount ? `${t.missing_amount} line(s) without amount` : '']);
  if (data.is_draft && data.warnings.length) { inv.push([], ['Open points']); for (const w of data.warnings) inv.push(['• ' + w]); }
  const ws1 = XLSX.utils.aoa_to_sheet(inv);
  ws1['!cols'] = [8, 42, 28, 22, 13, 16, 8, 7, 12, 12, 9, 10].map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws1, 'Commercial Invoice');

  const pl = head('PACKING LIST');
  pl.push(['Pkg No.', 'Type', 'Dimensions (cm)', 'Gross Wt (kg)', 'Net Wt (kg)', 'Contents', 'Notes']);
  for (const p of data.packages) pl.push([p.package_no, p.kind, p.dimensions, p.gross_weight_kg, p.net_weight_kg, p.lines.map((l) => `${l.description} × ${l.qty ?? '—'}`).join('\n') || '— no items assigned —', p.notes]);
  if (data.packages.length && data.unassigned_lines.length) pl.push(['—', 'Not assigned', '', null, null, data.unassigned_lines.map((l) => `${l.description} × ${l.qty ?? '—'}`).join('\n'), '']);
  if (!data.packages.length) pl.push(['', '', '', null, null, 'Package count, dimensions and weights to be completed by the carrier at pick-up.', '']);
  pl.push([], ['Total Packages', data.packages.length], ['Total Gross Weight (kg)', data.total_gross_weight], ['Total Quantity', data.total_qty_by_unit], [], ['Itemised contents'],
    ['No.', 'Description of Goods', 'Qty', 'Unit', 'Pkg', 'Store', 'Purchase Date']);
  for (const l of data.goods_lines) pl.push([l.no, l.description, l.qty, l.unit, l.package_no, l.store, l.purchase_date]);
  const ws2 = XLSX.utils.aoa_to_sheet(pl);
  ws2['!cols'] = [10, 40, 18, 14, 12, 50, 20].map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws2, 'Packing List');

  const pd = [['Receipt', 'Store', 'Purchase Date', 'Receipt No.', 'Currency', 'Subtotal', 'Tax', 'Total', 'Status', 'Product lines', 'Open issues', 'Source']];
  for (const r of data.receipts) pd.push([r.id, r.store_name, r.purchase_date || r.purchase_date_raw, r.receipt_number, r.currency, num(r.subtotal), num(r.tax), num(r.total), r.status, r.item_count, r.open_issues, r.source]);
  const ws3 = XLSX.utils.aoa_to_sheet(pd);
  ws3['!cols'] = [14, 28, 14, 16, 9, 12, 10, 12, 11, 12, 11, 10].map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws3, 'Purchase Details');

  const is = [['Receipt', 'Kind', 'Message', 'Status', 'Created']];
  for (const i of data.issues) is.push([i.receipt_id, i.kind, i.message, i.resolved ? 'resolved' : 'open', i.created_at]);
  const ws4 = XLSX.utils.aoa_to_sheet(is);
  ws4['!cols'] = [14, 18, 80, 10, 22].map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws4, 'Issues');
  return XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
}
