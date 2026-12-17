// On-device OCR with tesseract.js (free, offline after first use).
// The photo is downscaled and converted to grayscale before recognition; the
// result is plain text that goes through the same textparse rules as a paste.
const BASE = 'vendor/tesseract/';
const LANG_BY_COUNTRY = { US: 'eng', TH: 'eng+tha', CN: 'eng+chi_sim', HK: 'eng+chi_sim', TW: 'eng+chi_sim', JP: 'eng+jpn', KR: 'eng', VN: 'eng' };
export const langsFor = (country) => LANG_BY_COUNTRY[country] || 'eng';

let workerPromise = null;
let workerLangs = '';

async function loadScript() {
  if (globalThis.Tesseract) return;
  await new Promise((res, rej) => { const s = document.createElement('script'); s.src = BASE + 'tesseract.min.js'; s.onload = res; s.onerror = () => rej(new Error('OCR ライブラリを読み込めませんでした')); document.head.appendChild(s); });
}

async function getWorker(langs, onProgress) {
  if (workerPromise && workerLangs === langs) return workerPromise;
  if (workerPromise) { try { (await workerPromise).terminate(); } catch { /* ignore */ } }
  workerLangs = langs;
  workerPromise = (async () => {
    await loadScript();
    const abs = (p) => new URL(p, document.baseURI).href;
    return globalThis.Tesseract.createWorker(langs, 1, {
      workerPath: abs(BASE + 'worker.min.js'),
      corePath: abs(BASE),
      langPath: abs(BASE + 'lang'),
      gzip: false,
      workerBlobURL: false,
      logger: (m) => { if (onProgress && m.status) onProgress(m); },
    });
  })();
  return workerPromise;
}

// Decode the photo (EXIF orientation honoured), cap the long edge, grayscale + mild contrast.
export async function prepareImage(file, maxEdge = 2200) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h); bmp.close && bmp.close();
  const img = ctx.getImageData(0, 0, w, h); const d = img.data;
  // grayscale, then stretch contrast between the 2nd and 98th percentile
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; d[i] = g; hist[g]++; }
  const total = w * h; let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > total * 0.02) { lo = i; break; } }
  acc = 0; for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > total * 0.02) { hi = i; break; } }
  const range = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) { const g = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / range)); d[i] = d[i + 1] = d[i + 2] = g; }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export async function recognize(file, { langs = 'eng', onProgress } = {}) {
  const canvas = await prepareImage(file);
  const worker = await getWorker(langs, onProgress);
  const { data } = await worker.recognize(canvas);
  return data.text || '';
}

export async function recognizeMany(files, opts) {
  const parts = [];
  for (let i = 0; i < files.length; i++) {
    parts.push(await recognize(files[i], { ...opts, onProgress: (m) => opts?.onProgress && opts.onProgress({ ...m, index: i, count: files.length }) }));
  }
  return parts.join('\n');
}
