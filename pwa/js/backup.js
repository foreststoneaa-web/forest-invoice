// Backup = one JSON file with everything (settings, shipments, receipts, items, packages, issues).
import * as db from './db.js';

export const BACKUP_VERSION = 1;

export async function exportBackup() {
  const data = await db.dump();
  // the API key stays on the device: never put it in a backup file
  data.settings = (data.settings || []).map((s) => ({ ...s, ai_api_key: '' }));
  return { app: 'forest-invoice', version: BACKUP_VERSION, exported_at: new Date().toISOString(), data };
}

export async function importBackup(obj, { mode = 'replace' } = {}) {
  if (!obj || obj.app !== 'forest-invoice' || !obj.data) throw new Error('バックアップファイルの形式が違います');
  if (mode === 'replace') { await db.restore(obj.data); return { mode, counts: counts(obj.data) }; }
  // merge: add records whose id is unknown, keep existing ones
  for (const store of db.STORES) {
    const existing = new Set((await db.all(store)).map((x) => x.id));
    const add = (obj.data[store] || []).filter((x) => !existing.has(x.id));
    if (add.length) await db.putMany(store, add);
  }
  return { mode, counts: counts(obj.data) };
}

export async function importSettings(obj) {
  if (!obj || !obj.importer) throw new Error('設定ファイルの形式が違います');
  const cur = (await db.get('settings', 'settings')) || { id: 'settings' };
  await db.put('settings', { ...cur, ...obj, id: 'settings' });
}

const counts = (d) => Object.fromEntries(db.STORES.map((s) => [s, (d[s] || []).length]));

export function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

// iOS: Web Share gives Print / Save to Files / Mail. Fallback: download link.
export async function shareOrDownload(bytes, filename, mime) {
  const blob = new Blob([bytes], { type: mime });
  const file = new File([blob], filename, { type: mime });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return 'shared'; } catch (e) { if (e && e.name === 'AbortError') return 'cancelled'; }
  }
  downloadBlob(blob, filename);
  return 'downloaded';
}
