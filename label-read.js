// label-read.js — the AI label reader on the phone side (30 Nov 2026).
// Shrinks the label photos, sends them to the read-label function on Supabase with the contributor
// passcode, and tidies what comes back so it fits the add form. The AI key lives only on the server.
// Nothing here saves anything: the form is filled and the person checks every box before Save.
import { SHARED_DB_URL, SHARED_DB_KEY } from './config.js?v=r29';

export const MAX_PHOTOS = 3;
const MAX_EDGE = 1568; // the size the model reads best; about 2,400 tokens per photo
const TIMEOUT_MS = 60000;

export const NUTRIENT_KEYS = ['energy_kcal', 'fat_g', 'saturated_fat_g', 'carbohydrates_g', 'sugars_g', 'fibre_g', 'protein_g', 'sodium_mg'];

/** Shrink one photo to a JPEG (base64, no data: prefix). Reads it on the phone only. */
export async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Send photos to the reader. Returns { ok: true, reading } or { ok: false, reason }.
 *  reason: 'not-set-up' | 'wrong-passcode' | 'limit' | 'busy' | 'unreadable' | 'offline' | 'error' */
export async function readLabel(photos, passcode) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const headers = { apikey: SHARED_DB_KEY, 'Content-Type': 'application/json' };
  if (SHARED_DB_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SHARED_DB_KEY}`;
  try {
    const res = await fetch(`${SHARED_DB_URL.replace(/\/$/, '')}/functions/v1/read-label`, {
      method: 'POST', headers, body: JSON.stringify({ passcode, photos }), signal: controller.signal,
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty answer */ }
    if (res.ok && data && data.reading) return { ok: true, reading: data.reading };
    const known = ['not-set-up', 'wrong-passcode', 'limit', 'busy', 'unreadable'];
    const reason = data && known.includes(data.error) ? data.error : res.status === 404 ? 'not-set-up' : 'error';
    return { ok: false, reason };
  } catch {
    return { ok: false, reason: 'offline' };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Cleanup ----------
// The reader sometimes writes a number the way the label prints it, not the way the form takes it.
// Seen in the 30 Nov test: sodium "1,910" and the Thai words for "less than 1". Anything that still
// isn't a plain number after this is left blank and marked for checking. Nothing is guessed.
const LESS_WORDS = /^(<|less\s*than|น้อยกว่า|ต่ำกว่า|ไม่ถึง)\s*/i;
const UNITS = /\s*(kcal|kj|mg|g|กิโลแคลอรี่?|มิลลิกรัม|มก\.?|กรัม|ก\.)\s*$/i;

/** Tidy one value. Returns { value: string|null, changed: boolean, bad: boolean }. */
export function cleanValue(raw) {
  if (raw === null || raw === undefined) return { value: null, changed: false, bad: false };
  let s = String(raw).trim();
  if (s === '' || /^(-|–|n\/?a|null)$/i.test(s)) return { value: null, changed: false, bad: false };
  const original = s;
  let less = false;
  const m = LESS_WORDS.exec(s);
  if (m) { less = true; s = s.slice(m[0].length); }
  s = s.replace(UNITS, '').replace(/\s+/g, '');
  // A comma before exactly three digits is a thousands separator (1,910); otherwise a decimal comma (1,5).
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  else if (/^\d+,\d+$/.test(s)) s = s.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return { value: null, changed: true, bad: true };
  s = String(Number(s)); // "05" -> "5", "1.50" -> "1.5"
  const value = less ? `<${s}` : s;
  return { value, changed: value !== original, bad: false };
}

const BASES = ['per serving', 'per 100 g', 'per 100 ml'];

/** Turn the reader's answer into form values plus the boxes to check.
 *  Returns { label: boolean, fields: {...}, values: { key: "12" | "<1" | null }, unsure: Set<string> } */
export function cleanReading(r) {
  const unsure = new Set(Array.isArray(r && r.unsure) ? r.unsure : []);
  const values = {};
  for (const key of NUTRIENT_KEYS) {
    const c = cleanValue(r ? r[key] : null);
    values[key] = c.value;
    if (c.bad) unsure.add(key); // printed, but not as a number we can take
  }
  const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  let basis = r && BASES.includes(r.basis) ? r.basis : null;
  if (!basis) unsure.add('basis');
  const servingSize = text(r && r.serving_size, 50);
  if (basis === 'per serving' && !servingSize) unsure.add('serving_size');
  const ins = Array.isArray(r && r.ins_numbers) ? r.ins_numbers.map((x) => String(x).trim()).filter(Boolean) : [];
  return {
    label: !!(r && r.is_nutrition_label),
    fields: {
      name: text(r && r.product_name, 200),
      brand: text(r && r.brand, 100),
      quantity: text(r && r.quantity, 50),
      basis,
      servingSize,
      ingredients: text(r && r.ingredients, 5000),
      insNumbers: ins.length ? ins.join(', ').slice(0, 500) : null,
    },
    values,
    unsure,
  };
}
