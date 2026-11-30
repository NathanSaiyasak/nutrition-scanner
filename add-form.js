// add-form.js — the v0.2 timed form for typing in a product that Open Food Facts doesn't have.
// app.js shows the screen after calling openAddForm. A hidden timer measures the "manual add in 3 minutes or less" pass mark
// (shown in the Audit log, not on the form: UX review item 10, 26 Nov 2026). Values are stored exactly
// as typed: a blank box stays blank (not on the label), never 0.
import { ADD_FIELDS, attachAddedProduct } from './audit.js?v=r29';
import { t } from './i18n.js?v=r29';
import { getPasscode, sharedConfigured } from './shared-db.js?v=r29';
import { MAX_PHOTOS, shrinkPhoto, readLabel, cleanReading } from './label-read.js?v=r29';

// Add-form field key → label text key in strings.js.
const LABEL_KEY = {
  energy_kcal: 'energy', fat_g: 'fat', saturated_fat_g: 'saturated-fat', carbohydrates_g: 'carbohydrates',
  sugars_g: 'sugars', fibre_g: 'fibre', protein_g: 'protein', salt_g: 'salt', sodium_mg: 'sodium',
};

const $ = (id) => document.getElementById(id);

let startedAt = 0;
let current = null; // { entry, barcode, onDone, onCancel }
let photos = []; // { file, url } label photos on screen only, never uploaded except to the reader, never saved
let readToken = 0; // a newer read (or closing the form) makes an older answer arrive to nothing

// The boxes follow the order of a Thai nutrition label (UX review item 10). Salt has no box: Thai labels
// print sodium only, and sodium counts for salt in the completeness check (audit.js).
const FORM_ORDER = ['energy_kcal', 'fat_g', 'saturated_fat_g', 'protein_g', 'carbohydrates_g', 'fibre_g', 'sugars_g', 'sodium_mg'];
const FORM_FIELDS = FORM_ORDER.map((key) => ADD_FIELDS.find((f) => f.key === key));

// Build the nutrient boxes once.
const grid = $('add-nutrients');
for (const f of FORM_FIELDS) {
  const wrap = document.createElement('div');
  const label = document.createElement('label');
  label.htmlFor = `add-${f.key}`;
  label.textContent = `${LABEL_KEY[f.key] ? t(`label.${LABEL_KEY[f.key]}`) : f.label} (${f.unit})`;
  const input = document.createElement('input');
  input.id = `add-${f.key}`;
  input.type = 'text';
  input.inputMode = 'decimal';
  input.maxLength = 12;
  // "Less than" switch (30 Nov 2026): the phone's number keypad has no < key, and Thai labels often print
  // "<1 g". Tapping < in the box saves the value as "<1", exactly as on the label.
  const box = document.createElement('div');
  box.className = 'num-box';
  const prefix = document.createElement('span');
  prefix.className = 'lt-prefix';
  prefix.textContent = '<';
  prefix.setAttribute('aria-hidden', 'true');
  const lt = document.createElement('button');
  lt.type = 'button';
  lt.className = 'lt-btn';
  lt.textContent = '<';
  lt.setAttribute('aria-pressed', 'false');
  lt.setAttribute('aria-label', t('form.lessThanLabel', { name: label.textContent }));
  lt.addEventListener('click', () => {
    setLess(f.key, lt.getAttribute('aria-pressed') !== 'true');
    input.focus();
  });
  box.append(prefix, input, lt);
  wrap.append(label, box);
  grid.append(wrap);
}

function setLess(key, on) {
  const input = $(`add-${key}`);
  input.closest('.num-box').classList.toggle('is-less', on);
  input.closest('.num-box').querySelector('.lt-btn').setAttribute('aria-pressed', String(on));
}
function isLess(key) {
  return $(`add-${key}`).closest('.num-box').classList.contains('is-less');
}

// mode: 'new' (not in Open Food Facts) or 'correction' (found, but missing values or
// different from the label). For a correction the product name is filled in to save time.
// prefill: the values typed before (shared-db.js typedEntry), when editing a product we already added. Only the
// missing or wrong boxes then need typing. It saves as a correction to the same barcode (30 Nov 2026).
export function openAddForm({ entry, barcode, mode = 'new', name = '', prefill = null, onDone, onCancel }) {
  current = { entry, barcode, mode, onDone, onCancel };
  $('add-form').reset();
  $('add-title').textContent = t(prefill ? 'form.editTitle' : mode === 'correction' ? 'form.correctTitle' : 'form.addTitle');
  $('add-name').value = name;
  for (const f of FORM_FIELDS) setLess(f.key, false);
  if (prefill) fillForm(prefill);
  for (const el of $('add-form').querySelectorAll('.invalid')) el.classList.remove('invalid');
  for (const id of ['add-name-error', 'add-number-error', 'add-save-error']) $(id).hidden = true;
  clearPhotos();
  clearUnsure();
  setupChoice();
  updateServingRow();
  $('add-barcode').textContent = barcode;

  startedAt = Date.now();
}

function fillForm(p) {
  $('add-name').value = p.name || '';
  $('add-flavor').value = p.flavor || '';
  $('add-brand').value = p.brand || '';
  $('add-quantity').value = p.quantity || '';
  const radio = $('add-form').querySelector(`input[name="basis"][value="${p.basis}"]`);
  if (radio) radio.checked = true;
  $('add-serving').value = p.servingSize || '';
  for (const f of FORM_FIELDS) {
    const v = p.values ? p.values[f.key] : null;
    const less = typeof v === 'string' && v.startsWith('<');
    setLess(f.key, less);
    $(`add-${f.key}`).value = v == null ? '' : less ? v.slice(1) : String(v);
  }
  $('add-ingredients').value = p.ingredients || '';
  $('add-ins').value = p.insNumbers || '';
}

export function stopAddTimer() {
  clearPhotos();
}

function elapsedSeconds() {
  return Math.round((Date.now() - startedAt) / 1000);
}

// ---------- Serving size only matters for "per serving" ----------
function basis() {
  const checked = $('add-form').querySelector('input[name="basis"]:checked');
  return checked ? checked.value : 'per serving';
}
function updateServingRow() {
  $('serving-row').hidden = basis() !== 'per serving';
}
for (const radio of document.querySelectorAll('input[name="basis"]')) {
  radio.addEventListener('change', updateServingRow);
}

// ---------- Label photo and the AI label reader (30 Nov 2026) ----------
// With the contributor passcode on this phone, the photo goes to the reader on our server, which fills
// the boxes. Without it, the photo is only shown here to read from, as before. Either way nothing is
// saved until the person checks the boxes and taps Save, and the photo itself is never stored.
function readerAvailable() {
  return sharedConfigured() && !!getPasscode();
}

function setupChoice() {
  const ai = readerAvailable();
  $('fill-choice').hidden = false;
  $('fill-photo-title').textContent = t(ai ? 'reader.photoBtn' : 'reader.photoOnly');
  $('fill-photo-sub').textContent = t(ai ? 'reader.photoBtnSub' : 'reader.photoOnlySub');
  $('fill-privacy').textContent = t(ai ? 'reader.privacy' : 'form.photoSub');
  setStatus(null);
}

$('fill-type').addEventListener('click', () => {
  $('fill-choice').hidden = true;
  $('add-name').focus();
});

$('label-photo-input').addEventListener('change', (event) => {
  const files = Array.from(event.target.files || []).filter((f) => f.type.startsWith('image/') || !f.type);
  event.target.value = '';
  if (!files.length || !current) return;
  const room = MAX_PHOTOS - photos.length;
  for (const file of files.slice(0, room)) photos.push({ file, url: URL.createObjectURL(file) });
  showPhotos();
  $('fill-choice').hidden = true;
  if (readerAvailable()) startReading(files.length > room);
  else if (files.length > room) setStatus('reader.tooMany', 'is-done');
});

function showPhotos() {
  const box = $('label-photos');
  box.replaceChildren(...photos.map((p) => {
    const img = document.createElement('img');
    img.src = p.url;
    img.alt = t('form.photoAlt');
    return img;
  }));
  $('label-photos-wrap').hidden = photos.length === 0;
  $('add-photo-more').hidden = photos.length >= MAX_PHOTOS;
  $('read-again').hidden = true;
}

function toggleBig() { $('label-photos').classList.toggle('is-big'); }
$('label-photos').addEventListener('click', toggleBig);
$('label-photos').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleBig(); }
});
$('remove-photos').addEventListener('click', () => {
  clearPhotos();
  setupChoice();
});
$('read-again').addEventListener('click', () => startReading(false));

function clearPhotos() {
  readToken += 1;
  for (const p of photos) URL.revokeObjectURL(p.url);
  photos = [];
  $('label-photos').replaceChildren();
  $('label-photos').classList.remove('is-big');
  $('label-photos-wrap').hidden = true;
  setStatus(null);
}

function setStatus(key, tone = '') {
  const el = $('reader-status');
  el.hidden = !key;
  el.className = `reader-status ${tone}`.trim();
  el.textContent = key ? t(key) : '';
}

const REASON_KEY = {
  'not-set-up': 'reader.notSetUp', 'wrong-passcode': 'reader.wrongPasscode', limit: 'reader.limit',
  busy: 'reader.busy', unreadable: 'reader.unreadable', offline: 'reader.offline', error: 'reader.error',
};

async function startReading(tooMany) {
  const token = ++readToken;
  $('read-again').hidden = true;
  setStatus('reader.reading', 'is-busy');
  let shrunk;
  try {
    shrunk = await Promise.all(photos.map((p) => shrinkPhoto(p.file)));
  } catch {
    if (token === readToken) failReading('unreadable');
    return;
  }
  const result = await readLabel(shrunk, getPasscode());
  if (token !== readToken || !current) return; // the form was closed or the photos changed meanwhile
  if (!result.ok) { failReading(result.reason); return; }
  const cleaned = cleanReading(result.reading);
  if (!cleaned.label) { failReading('notLabel'); return; }
  applyReading(cleaned);
  setStatus(cleaned.unsure.size ? 'reader.filledUnsure' : 'reader.filled', 'is-done');
  if (tooMany) $('reader-status').textContent += ` ${t('reader.tooMany')}`;
}

function failReading(reason) {
  setStatus(reason === 'notLabel' ? 'reader.notLabel' : REASON_KEY[reason] || 'reader.error', 'is-error');
  // Trying again only helps when the problem may pass; "limit", "not set up" and a wrong passcode won't.
  $('read-again').hidden = !['offline', 'busy', 'error', 'unreadable', 'notLabel'].includes(reason);
}

// Fill the form from the reading. Text boxes are filled only when empty, so nothing typed is lost.
// Nutrient boxes take the label's value; a box the reader found blank stays as it is (blank stays blank,
// and a value typed by hand is kept but marked). Boxes the reader wasn't sure of are marked "Check this".
function applyReading({ fields, values, unsure }) {
  clearUnsure();
  const fillIfEmpty = (id, v) => { if (v && !$(id).value.trim()) $(id).value = v; };
  fillIfEmpty('add-name', fields.name);
  fillIfEmpty('add-brand', fields.brand);
  fillIfEmpty('add-quantity', fields.quantity);
  fillIfEmpty('add-ingredients', fields.ingredients);
  fillIfEmpty('add-ins', fields.insNumbers);
  if (fields.basis) {
    const radio = $('add-form').querySelector(`input[name="basis"][value="${fields.basis}"]`);
    if (radio) radio.checked = true;
  }
  updateServingRow();
  if (fields.servingSize) $('add-serving').value = fields.servingSize;
  for (const f of FORM_FIELDS) {
    const input = $(`add-${f.key}`);
    const v = values[f.key];
    if (v == null) {
      // Kept as it is. Marked when something was typed by hand, or when the reader saw a value it couldn't read.
      if (input.value.trim() || unsure.has(f.key)) markUnsure(input.closest('.num-box'));
      continue;
    }
    const less = v.startsWith('<');
    setLess(f.key, less);
    input.value = less ? v.slice(1) : v;
    input.classList.remove('invalid');
    if (unsure.has(f.key)) markUnsure(input.closest('.num-box'));
  }
  for (const key of unsure) {
    if (key === 'basis') markUnsure($('add-form').querySelector('.segmented'));
    if (key === 'serving_size') markUnsure($('add-serving'));
  }
}

function markUnsure(el) {
  if (!el || el.classList.contains('is-unsure')) return;
  el.classList.add('is-unsure');
  const note = document.createElement('span');
  note.className = 'check-this';
  note.textContent = t('reader.checkThis');
  el.after(note);
  // Changing the box counts as checking it.
  const clear = () => {
    el.classList.remove('is-unsure');
    note.remove();
  };
  el.addEventListener('input', clear, { once: true });
  el.addEventListener('change', clear, { once: true });
}

function clearUnsure() {
  for (const el of $('add-form').querySelectorAll('.is-unsure')) el.classList.remove('is-unsure');
  for (const el of $('add-form').querySelectorAll('.check-this')) el.remove();
}

// ---------- Reading the boxes ----------
// Accepts "12", "1.5", "1,5" (comma decimal) and "<1" (Thai labels often print "less than 1").
// Returns { ok, value } where value is a number, a "<n" string, or null for an empty box.
function readValue(text) {
  const t = text.trim().replace(/\s+/g, '').replace(',', '.');
  if (t === '') return { ok: true, value: null };
  const m = /^(<)?(\d+(?:\.\d+)?)$/.exec(t);
  if (!m) return { ok: false };
  return { ok: true, value: m[1] ? `<${m[2]}` : Number(m[2]) };
}

$('add-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!current) return;
  let valid = true;

  const name = $('add-name').value.trim();
  $('add-name').classList.toggle('invalid', !name);
  $('add-name-error').hidden = !!name;
  if (!name) valid = false;

  const values = {};
  let numbersOk = true;
  for (const f of ADD_FIELDS) {
    const input = $(`add-${f.key}`);
    if (!input) { values[f.key] = null; continue; } // no box on the form (salt)
    const read = readValue(input.value);
    input.classList.toggle('invalid', !read.ok);
    if (!read.ok) numbersOk = false;
    // The < switch is on: "1" is saved as "<1" (typing "<1" by hand still works too).
    else values[f.key] = typeof read.value === 'number' && isLess(f.key) ? `<${read.value}` : read.value;
  }
  $('add-number-error').hidden = numbersOk;
  if (!numbersOk) valid = false;

  if (!valid) {
    const first = $('add-form').querySelector('.invalid');
    if (first) first.focus();
    return;
  }

  const seconds = elapsedSeconds(); // timer stops when Save is tapped and the form is valid
  const b = basis();
  const added = {
    kind: current.mode,
    seconds,
    name,
    flavor: $('add-flavor').value.trim() || null, // optional (30 Nov 2026)
    brand: $('add-brand').value.trim() || null,
    quantity: $('add-quantity').value.trim() || null,
    basis: b,
    servingSize: b === 'per serving' ? ($('add-serving').value.trim() || null) : null,
    values,
    // Free text, kept as typed. The score finds the INS numbers in both (shared-db.js fromAdded).
    ingredients: $('add-ingredients').value.trim() || null,
    insNumbers: $('add-ins').value.trim() || null,
  };
  // Opened from History or Favorites there is no audit log entry to attach the timing to; it still saves.
  const saved = current.entry == null ? true : attachAddedProduct(current.entry, added);
  if (!saved) {
    $('add-save-error').hidden = false;
    return;
  }
  const { onDone } = current;
  current = null;
  stopAddTimer();
  onDone(seconds, added);
});

$('add-cancel').addEventListener('click', () => {
  if (!current) return;
  const { onCancel } = current;
  current = null;
  stopAddTimer();
  onCancel();
});
