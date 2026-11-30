// shared-db.js — products we add ourselves (from the label on the pack, with the timed form).
//
// Every product added is first saved on this phone (browser localStorage), so nothing is lost without
// internet or before the shared database is set up. When the shared database (Supabase, see config.js
// and supabase/setup.sql) is set up and this phone has the contributor passcode, saved products are
// sent there, and any phone that scans the barcode sees them.
//
// Lookups ask Open Food Facts and our own products at the same time. If we have typed the product in
// from its label, our values are shown (testers found Open Food Facts often differs from the pack),
// with the Open Food Facts photo when there is one. Which of our entries is shown, and whether our
// entries disagree, follows entry-state.js (27 Nov 2026; before that the newest entry won). Values are kept exactly as typed: a blank box stays
// "not available", "<1" stays "<1".
import { SHARED_DB_URL, SHARED_DB_KEY } from './config.js?v=r27';
import { lookupProduct, NUTRIENTS } from './lookup.js?v=r27';
import { ADD_FIELDS, countAddedValues } from './audit.js?v=r27';
import { chooseEntry, entriesAgree } from './entry-state.js?v=r27';
import { readAdditives } from './ingredients-read.js?v=r27';

const ADDED_KEY = 'nutrition-scanner-added-products-v1';
const PASSCODE_KEY = 'nutrition-scanner-contributor-passcode';
const TIMEOUT_MS = 6000;
const TABLE = 'added_products';

// Our form's fields → the nutrient rows the result screen uses (lookup.js NUTRIENTS keys).
// Sodium is typed in mg and the screen shows mg, so it needs no conversion.
const FIELD_TO_ROW = {
  energy_kcal: 'energy-kcal', fat_g: 'fat', saturated_fat_g: 'saturated-fat',
  carbohydrates_g: 'carbohydrates', sugars_g: 'sugars', fibre_g: 'fiber',
  protein_g: 'proteins', salt_g: 'salt', sodium_mg: 'sodium',
};

export function sharedConfigured() {
  return /^https:\/\/[a-z0-9-]+\.supabase\.(co|in)\/?$/i.test(SHARED_DB_URL) && SHARED_DB_KEY.length > 20;
}

// ---------- Passcode (kept on this phone only) ----------
export function getPasscode() {
  try { return localStorage.getItem(PASSCODE_KEY) || ''; } catch { return ''; }
}
function setPasscode(value) {
  try {
    if (value) localStorage.setItem(PASSCODE_KEY, value);
    else localStorage.removeItem(PASSCODE_KEY);
    return true;
  } catch { return false; }
}
export function forgetPasscode() { setPasscode(''); }

/** Check a passcode with the database and keep it on this phone if right.
 *  Resolves 'ok' | 'wrong' | 'offline' | 'not-set-up' | 'storage'. */
export async function savePasscode(passcode) {
  if (!sharedConfigured()) return 'not-set-up';
  const res = await callApi('rpc/check_passcode', { method: 'POST', body: { p_passcode: passcode } });
  if (!res.ok) return 'offline';
  if (res.data !== true) return 'wrong';
  return setPasscode(passcode) ? 'ok' : 'storage';
}

// ---------- Products saved on this phone ----------
export function loadAdded() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ADDED_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((p) => p && p.barcode) : [];
  } catch { return []; }
}
function saveAdded(list) {
  try { localStorage.setItem(ADDED_KEY, JSON.stringify(list)); return true; } catch { return false; }
}
export function waitingCount() {
  return loadAdded().filter((p) => !p.shared && !p.rejected).length;
}

/**
 * Keep a product typed in from the label, then try to send it to the shared database.
 * added: the record the timed form saves to the audit log ({ kind, seconds, name, brand, quantity,
 * basis, servingSize, values, ingredients, insNumbers }). Resolves { status, reason } where status is
 * 'shared' | 'phone-only' | 'not-saved'.
 */
export async function keepAddedProduct(barcode, added) {
  const record = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    savedAt: new Date().toISOString(),
    barcode,
    kind: added.kind,
    seconds: added.seconds,
    name: added.name,
    flavor: added.flavor || null,
    brand: added.brand,
    quantity: added.quantity,
    basis: added.basis,
    servingSize: added.servingSize,
    values: added.values,
    ingredients: added.ingredients || null,
    insNumbers: added.insNumbers || null,
    shared: false,
  };
  const list = loadAdded();
  list.push(record);
  if (!saveAdded(list)) return { status: 'not-saved', reason: 'storage' };
  const result = await sendWaiting();
  const sent = loadAdded().find((p) => p.id === record.id);
  return sent && sent.shared ? { status: 'shared' } : { status: 'phone-only', reason: result.reason };
}

/**
 * The product as the next scan will show it, built from values just typed in the add form, so History and
 * Favorites can show them straight away instead of the older copy (30 Nov 2026: a milk typed in at the
 * store still said "Not enough information" when reopened from History). `before` is the product that
 * was on screen, if any: its photo, ingredients and categories are kept, as findProduct does.
 */
export function productFromTyped(barcode, added, before) {
  const product = fromAdded({ ...added, barcode, savedAt: new Date().toISOString() }, 'phone');
  product.entryState = 'verified'; // saved on this phone, so a tester's entry (see findProduct)
  product.disputed = false;
  if (before) addOffDetails(product, before);
  product.offComplete = before && before.source === 'off'
    ? before.completeness.present === before.completeness.total : (before ? before.offComplete ?? null : false);
  return product;
}

let sending = null;
/** Send every product still waiting. Resolves { sent, waiting, reason }.
 *  reason (when something is still waiting): 'not-set-up' | 'no-passcode' | 'wrong-passcode' | 'offline' */
export function sendWaiting() {
  if (!sending) sending = doSend().finally(() => { sending = null; });
  return sending;
}
async function doSend() {
  let sent = 0;
  const waiting = () => loadAdded().filter((p) => !p.shared && !p.rejected);
  if (!waiting().length) return { sent, waiting: 0 };
  if (!sharedConfigured()) return { sent, waiting: waiting().length, reason: 'not-set-up' };
  const passcode = getPasscode();
  if (!passcode) return { sent, waiting: waiting().length, reason: 'no-passcode' };

  for (const rec of waiting()) {
    const res = await callApi('rpc/add_product', {
      method: 'POST',
      body: { p_passcode: passcode, p_product: toDbRow(rec) },
    });
    if (res.status === 400) {
      // The database refused this one entry (for example a value it can't accept). Keep it on the
      // phone, stop retrying it, and carry on with the others.
      markItem(rec.id, { rejected: true });
      continue;
    }
    if (!res.ok) {
      const reason = res.status === 403 ? 'wrong-passcode' : 'offline';
      if (reason === 'wrong-passcode') forgetPasscode();
      return { sent, waiting: waiting().length, reason };
    }
    markItem(rec.id, { shared: true, sharedId: res.data ?? null });
    sent += 1;
  }
  return { sent, waiting: waiting().length };
}

// Update one saved product (re-read first: another save may have happened meanwhile).
function markItem(id, changes) {
  const list = loadAdded();
  const item = list.find((p) => p.id === id);
  if (item) { Object.assign(item, changes); saveAdded(list); }
}

function toDbRow(rec) {
  const row = {
    barcode: rec.barcode,
    kind: rec.kind === 'correction' ? 'correction' : 'new',
    name: rec.name,
    brand: rec.brand || null,
    quantity: rec.quantity || null,
    basis: rec.basis,
    // Ignored by databases that haven't run supabase/add-flavor.sql yet; the rest still saves.
    flavor: rec.flavor || null,
    serving_size: rec.servingSize || null,
    add_seconds: Number.isFinite(rec.seconds) ? rec.seconds : null,
    added_at: rec.savedAt,
    // Older databases without these two columns simply ignore them (see supabase/add-ingredients.sql).
    ingredients: rec.ingredients || null,
    ins_numbers: rec.insNumbers || null,
  };
  for (const f of ADD_FIELDS) {
    const v = rec.values ? rec.values[f.key] : null;
    row[f.key] = v == null ? null : String(v); // "12.5", "0" or "<1", exactly as typed
  }
  return row;
}

// ---------- Lookup ----------
/**
 * Look a barcode up in Open Food Facts and in our own products at the same time.
 * Resolves like lookupProduct: { kind: 'found', product } or { kind: 'not-found' | 'timeout' | 'busy' | 'network' }.
 * product.source is 'off' (Open Food Facts), 'shared' (our shared database) or 'phone' (added on this phone).
 */
export async function findProduct(barcode) {
  const [off, sharedRows] = await Promise.all([lookupProduct(barcode), lookupShared(barcode)]);
  const local = latestLocal(barcode);

  // Our own entries, newest first: the shared ones plus the latest one saved on this phone (skipped when
  // it is already in the shared list). Entries saved on this phone are a tester's, so they count as verified.
  const entries = [...sharedRows];
  const time = (iso) => { const ms = new Date(iso || 0).getTime(); return Number.isFinite(ms) ? ms : 0; };
  if (local && !sharedRows.some((r) => r.addedAt && time(r.addedAt) === time(local.savedAt))) entries.push(local);
  entries.sort((a, b) => time(b.savedAt) - time(a.savedAt));
  const choice = chooseEntry(entries);
  const ours = choice ? choice.entry : null;

  if (ours) {
    const offProduct = off.kind === 'found' ? off.product : null;
    const product = fromAdded(ours, ours === local ? 'phone' : 'shared');
    product.entryState = choice.state;
    product.disputed = choice.disputed;
    // A shopper's entry that agrees with Open Food Facts counts as checked (two independent sources).
    if (choice.state === 'pending' && !choice.disputed && offProduct
      && entriesAgree(ours, offAsEntry(offProduct)) === true) product.entryState = 'verified';
    if (offProduct) addOffDetails(product, offProduct);
    // For the audit's "free databases alone" figure: did Open Food Facts have complete values too?
    product.offComplete = offProduct
      ? offProduct.completeness.present === offProduct.completeness.total : false;
    if (off.kind !== 'found' && off.kind !== 'not-found') product.offComplete = null; // unknown
    return { kind: 'found', product };
  }
  if (off.kind === 'found') {
    off.product.source = 'off';
    off.product.entryState = 'unverified'; // Open Food Facts, never compared with the pack by us
    off.product.disputed = false;
  }
  return off;
}

// Photo, ingredients and categories from Open Food Facts on one of our entries (values stay from the label).
// `other` can also be a product already on screen that got these from Open Food Facts.
function addOffDetails(product, other) {
  product.image = other.image || null;
  product.offUrl = other.offUrl || null;
  product.photoFromOff = Boolean(other.image);
  // Nothing typed about ingredients: use what Open Food Facts knows, so additives are still checked.
  if (!product.ingredientsKnown && other.ingredientsKnown) {
    product.ingredientsKnown = true;
    product.additives = other.additives;
  }
  if (!product.categories.length) product.categories = other.categories || [];
  if (product.fruitVegNuts == null) product.fruitVegNuts = other.fruitVegNuts ?? null;
}

// Open Food Facts values in the shape of one of our entries, to compare them (per 100 g or ml).
function offAsEntry(offProduct) {
  const values = {};
  for (const [field, rowKey] of Object.entries(FIELD_TO_ROW)) {
    const row = offProduct.rows.find((r) => r.key === rowKey);
    values[field] = row && row.per100 !== null ? row.per100 : null;
  }
  return { basis: 'per 100 g', servingSize: null, values };
}

function latestLocal(barcode) {
  const mine = loadAdded().filter((p) => p.barcode === barcode);
  return mine.length ? mine[mine.length - 1] : null;
}

// The newest shared entries for a barcode (up to 10, newest first), in the same shape as a phone-saved
// record. An empty list when there are none or the database can't be reached.
async function lookupShared(barcode) {
  if (!sharedConfigured() || !/^\d{6,14}$/.test(barcode)) return [];
  const res = await callApi(
    `${TABLE}?barcode=eq.${barcode}&order=created_at.desc&limit=10&select=*`, { method: 'GET' });
  if (!res.ok || !Array.isArray(res.data)) return []; // any problem: fall back
  return res.data.map(fromRow);
}

function fromRow(r) {
  const values = {};
  for (const f of ADD_FIELDS) values[f.key] = parseValue(r[f.key]);
  return {
    barcode: r.barcode,
    savedAt: r.created_at,
    addedAt: r.added_at || null, // the phone's own save time, to spot an entry this phone already sent
    // Missing on databases set up before 27 Nov 2026 (supabase/add-status.sql): every entry so far came
    // from a tester with the passcode, so it counts as verified.
    status: r.status === 'pending' ? 'pending' : 'verified',
    kind: r.kind,
    name: r.name,
    flavor: r.flavor || null, // missing before supabase/add-flavor.sql
    brand: r.brand,
    quantity: r.quantity,
    basis: r.basis,
    servingSize: r.serving_size,
    values,
    ingredients: r.ingredients || null, // missing on rows added before 24 Nov 2026
    insNumbers: r.ins_numbers || null,
  };
}

// "12.5" → 12.5, "<1" stays "<1", empty → null.
function parseValue(v) {
  if (v == null || v === '') return null;
  const t = String(v).trim();
  if (/^<\d+(\.\d+)?$/.test(t)) return t;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Turn one of our records into the product shape the result screen uses (see lookup.js normalise). */
export function fromAdded(rec, source) {
  const perServing = rec.basis === 'per serving';
  const rows = NUTRIENTS.map((def) => {
    const field = Object.keys(FIELD_TO_ROW).find((k) => FIELD_TO_ROW[k] === def.key);
    const raw = rec.values ? rec.values[field] : null;
    const lessThan = typeof raw === 'string' && raw.startsWith('<');
    const value = raw == null ? null : lessThan ? Number(raw.slice(1)) : Number(raw);
    const v = Number.isFinite(value) ? value : null;
    return {
      ...def,
      per100: perServing ? null : v,
      perServing: perServing ? v : null,
      lessThan: v !== null && lessThan, // label printed "less than"; shown as "<1 g"
    };
  });
  const hasAny = rows.some((r) => r.per100 !== null || r.perServing !== null);
  return {
    barcode: rec.barcode,
    name: rec.name || 'Unnamed product',
    altName: null,
    flavor: rec.flavor || null,
    brands: rec.brand || null,
    quantity: rec.quantity || null,
    servingSize: perServing ? (rec.servingSize || null) : null,
    basis: rec.basis,
    image: null,
    offUrl: null,
    rows,
    hasNutrition: hasAny,
    hasServing: perServing && hasAny,
    completeness: { present: countAddedValues(rec.values || {}), total: 8 },
    source,
    addedAt: rec.savedAt,
    // Typed in the add form (24 Nov 2026). Either box counts as having read the ingredients.
    ingredientsKnown: Boolean(rec.ingredients || rec.insNumbers),
    additives: insCodes(rec.ingredients, rec.insNumbers),
    categories: [],
    fruitVegNuts: null,
    // The values exactly as typed, so Edit values can fill the form in again (30 Nov 2026).
    typed: {
      name: rec.name || '', flavor: rec.flavor || null, brand: rec.brand || null, quantity: rec.quantity || null, basis: rec.basis,
      servingSize: rec.servingSize || null, values: { ...(rec.values || {}) },
      ingredients: rec.ingredients || null, insNumbers: rec.insNumbers || null,
    },
  };
}

/**
 * What to fill the add form with when editing a product we typed in from the label (30 Nov 2026: Nathan forgot
 * sodium and had to type everything again). Copies saved in History before this change have no `typed`, so
 * the values are read back from the rows, which keep the numbers exactly as typed. null for Open Food Facts.
 */
export function typedEntry(product) {
  if (!product || !(product.source === 'shared' || product.source === 'phone')) return null;
  if (product.typed) return product.typed;
  const perServing = product.basis === 'per serving';
  const values = {};
  for (const [field, rowKey] of Object.entries(FIELD_TO_ROW)) {
    const row = product.rows.find((r) => r.key === rowKey);
    const v = row ? (perServing ? row.perServing : row.per100) : null;
    values[field] = v == null ? null : row.lessThan ? `<${v}` : v;
  }
  return {
    name: product.name || '', flavor: product.flavor || null, brand: product.brands || null, quantity: product.quantity || null,
    basis: product.basis || 'per serving', servingSize: product.servingSize || null, values,
    ingredients: null, insNumbers: null,
  };
}

// Additives typed in the add form, as tags the score reads ("ins:211"). In the INS box every three or four
// digit number counts ("211, 621", "E102", "INS 150d"). In the ingredients text, numbers written after
// INS or E count (so "100 g" isn't mistaken for an additive), and so do additive names in Thai or English
// words (ingredients-read.js, 28 Nov 2026).
export function insCodes(ingredients, insNumbers) {
  return readAdditives(ingredients, insNumbers);
}

// ---------- Talking to Supabase (its standard REST interface; no extra library needed) ----------
// ---------- Anonymous daily scan counts (27 Nov 2026) ----------
// Each fresh lookup adds 1 to that day's count for the barcode and its result, so we can see which
// products people scan most that we don't have yet. Only the barcode, the result, which values are
// missing and whether this phone has the contributor passcode are sent. No device ID, no time of day.
// The Privacy page describes exactly this. Fire and forget: a failure never affects the shopper.
const MISSING_NAMES = {
  'energy-kcal': 'energy', fat: 'fat', 'saturated-fat': 'saturated_fat', carbohydrates: 'carbs',
  sugars: 'sugars', fiber: 'fibre', proteins: 'protein', salt: 'salt',
};

/** The result of a lookup in the shape scan_counts stores. product = null when not found. */
export function scanOutcome(product) {
  if (!product) return { outcome: 'not-found', missing: '' };
  if (product.source === 'shared' || product.source === 'phone') return { outcome: 'pack', missing: '' };
  if (!product.hasNutrition) return { outcome: 'no-nutrition', missing: '' };
  const { present, total } = product.completeness;
  if (present === total) return { outcome: 'off-complete', missing: '' };
  const sodium = product.rows.find((r) => r.key === 'sodium');
  const missing = product.rows
    .filter((r) => r.counts && r.per100 === null && !(r.key === 'salt' && sodium && sodium.per100 !== null))
    .map((r) => MISSING_NAMES[r.key])
    .filter(Boolean);
  return { outcome: 'incomplete', missing: missing.join(',') };
}

export function countScan(barcode, product, flags = '') {
  if (!sharedConfigured() || !/^\d{6,14}$/.test(barcode)) return;
  const { outcome, missing } = scanOutcome(product);
  const body = { p_barcode: barcode, p_outcome: outcome, p_missing: missing, p_tester: Boolean(getPasscode()) };
  // flags: what the number checks and entry states said about the product (dashboard.sql, 27 Nov 2026).
  // Until that SQL has been run, the database only knows the 4-value version, so fall back to it.
  callApi('rpc/count_scan', { method: 'POST', body: { ...body, p_flags: flags } })
    .then((res) => { if (res.status === 404) return callApi('rpc/count_scan', { method: 'POST', body }); })
    .catch(() => {});
}

// ---------- Shared label checks (27 Nov 2026) ----------
// A tester's "matches the label?" mark, sent so the whole team sees it. Only with the passcode.
// checkId is made once per product view, so editing the note updates the same row.
export function newCheckId() {
  try { return crypto.randomUUID(); } catch { /* older browsers */ }
  const b = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function shareLabelCheck({ checkId, barcode, verdict, note, source }) {
  const passcode = getPasscode();
  if (!sharedConfigured() || !passcode || !checkId || !/^\d{6,14}$/.test(barcode)) return;
  callApi('rpc/add_label_check', {
    method: 'POST',
    body: { p_passcode: passcode, p_check: { check_id: checkId, barcode, verdict, note: note || '', source: source || '' } },
  }).catch(() => {});
}

async function callApi(path, { method, body }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const headers = { apikey: SHARED_DB_KEY };
  // Legacy "anon" keys are tokens that also go in Authorization; new publishable keys must not.
  if (SHARED_DB_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SHARED_DB_KEY}`;
  if (body) headers['Content-Type'] = 'application/json';
  try {
    const res = await fetch(`${SHARED_DB_URL.replace(/\/$/, '')}/rest/v1/${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty answer */ }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}
