// IndexedDB storage. Everything lives on this device; see backup.js for export/import.
const DB_NAME = 'forest-invoice';
const DB_VERSION = 2;
export const STORES = ['settings', 'shipments', 'receipts', 'items', 'packages', 'issues', 'docversions'];
// generated PDFs/Excel files are kept too (not part of JSON backups: they can be regenerated)
export const FILE_STORE = 'documents';
export const PHOTO_STORE = 'photos';

let dbPromise = null;

export function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const mk = (name, indexes = []) => {
        if (db.objectStoreNames.contains(name)) return;
        const s = db.createObjectStore(name, { keyPath: 'id' });
        for (const [idx, key] of indexes) s.createIndex(idx, key);
      };
      mk('settings');
      mk('shipments');
      mk('receipts', [['shipment_id', 'shipment_id'], ['fingerprint', 'fingerprint']]);
      mk('items', [['receipt_id', 'receipt_id']]);
      mk('packages', [['shipment_id', 'shipment_id']]);
      mk('issues', [['shipment_id', 'shipment_id'], ['receipt_id', 'receipt_id']]);
      mk('docversions');
      mk('documents', [['shipment_id', 'shipment_id']]);
      mk('photos', [['receipt_id', 'receipt_id'], ['shipment_id', 'shipment_id']]);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(db, names, mode = 'readonly') { return db.transaction(names, mode); }
const done = (t) => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
const reqp = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export function newId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}
export const now = () => new Date().toISOString();

export async function get(store, id) { const db = await open(); return reqp(tx(db, [store]).objectStore(store).get(id)); }
export async function all(store) { const db = await open(); return reqp(tx(db, [store]).objectStore(store).getAll()); }
export async function byIndex(store, index, value) {
  const db = await open();
  return reqp(tx(db, [store]).objectStore(store).index(index).getAll(value));
}
export async function put(store, obj) {
  const db = await open(); const t = tx(db, [store], 'readwrite'); t.objectStore(store).put(obj); await done(t); return obj;
}
export async function putMany(store, objs) {
  const db = await open(); const t = tx(db, [store], 'readwrite'); const s = t.objectStore(store); for (const o of objs) s.put(o); await done(t);
}
export async function del(store, id) { const db = await open(); const t = tx(db, [store], 'readwrite'); t.objectStore(store).delete(id); await done(t); }
export async function delMany(store, ids) {
  const db = await open(); const t = tx(db, [store], 'readwrite'); const s = t.objectStore(store); for (const id of ids) s.delete(id); await done(t);
}
export async function clearAll() {
  const db = await open(); const t = tx(db, STORES, 'readwrite'); for (const n of STORES) t.objectStore(n).clear(); await done(t);
}
export async function dump() {
  const out = {}; for (const n of STORES) out[n] = await all(n); return out;
}
export async function restore(data) {
  const db = await open(); const t = tx(db, STORES, 'readwrite');
  for (const n of STORES) { const s = t.objectStore(n); s.clear(); for (const o of data[n] || []) s.put(o); }
  await done(t);
}
export async function requestPersistence() {
  try { if (navigator.storage?.persist) return await navigator.storage.persist(); } catch { /* ignore */ }
  return false;
}
