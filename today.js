// today.js — the Today tracker's data (Nathan, 28 Nov 2026, Figma "06 Today tracker").
// What someone ate or drank from packaged products they scanned and added with "Add to today".
// Saved on this phone only (browser localStorage), kept for 30 days, no sign-in, nothing sent anywhere.
//
// Each entry keeps the amounts worked out when it was added, from the label's own numbers:
// per 100 g or ml × how much they had. A value the label doesn't give stays null (never 0), and the
// totals then say "At least". Products with no nutrition facts, or whose numbers failed the automatic
// checks (checks.js), can't be added.
import { parseServing } from './nutrition-view.js?v=r27';

const STORAGE_KEY = 'bettr-today-v1';
export const KEEP_DAYS = 30;

// The four amounts the tracker adds up, and the Thai daily guide for each (the same as nutrition-view.js).
export const TODAY_KEYS = ['energy', 'sugars', 'sodium', 'satfat'];
export const DAILY = { energy: 2000, sugars: 65, sodium: 2000, satfat: 20 };
export const UNITS = { energy: 'kcal', sugars: 'g', sodium: 'mg', satfat: 'g' };

// Green under 75% of the daily amount, orange 75 to 100%, red over 100%. Calories are never a warning.
export function statusOf(key, total) {
  if (key === 'energy' || total === null) return null;
  const share = total / DAILY[key];
  if (share > 1) return 'over';
  if (share >= 0.75) return 'close';
  return 'fine';
}

/** The day an entry belongs to, in the phone's own time: "2026-11-28". */
export function dayKey(date = new Date()) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The date for a day key, at midnight local time. */
export function dayDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** The day key `n` days before the given one. */
export function shiftDay(key, n) {
  const d = dayDate(key);
  d.setDate(d.getDate() - n);
  return dayKey(d);
}

function oldestKept() { return shiftDay(dayKey(), KEEP_DAYS - 1); }

export function loadEntries() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    const from = oldestKept();
    return parsed.filter((e) => e && e.id && typeof e.day === 'string' && e.values && e.day >= from);
  } catch {
    return [];
  }
}

function saveEntries(items) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

/** Entries for one day, earliest first. */
export function entriesFor(day, all = loadEntries()) {
  return all.filter((e) => e.day === day).sort((a, b) => a.at.localeCompare(b.at));
}

/** Add an entry. Returns the saved entry, or null when the phone wouldn't save it. */
export function addEntry(entry) {
  const items = loadEntries(); // older than 30 days fall away here
  const saved = { ...entry, id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}` };
  items.push(saved);
  return saveEntries(items) ? saved : null;
}

/** Take an entry off. Returns it (for Undo), or null. */
export function removeEntry(id) {
  const items = loadEntries();
  const index = items.findIndex((e) => e.id === id);
  if (index < 0) return null;
  const [item] = items.splice(index, 1);
  saveEntries(items);
  return item;
}

/** Put a removed entry back (Undo). */
export function restoreEntry(item) {
  const items = loadEntries().filter((e) => e.id !== item.id);
  items.push(item);
  return saveEntries(items);
}

/** Has this product been added on this day? (The button on the result card then shows a tick.) */
export function addedOn(barcode, day = dayKey()) {
  return loadEntries().some((e) => e.barcode === barcode && e.day === day);
}

/**
 * Totals for a list of entries: { energy: { total, missing, known }, … }.
 * total is the sum of the values we have (null when no entry has one); missing counts entries
 * without a value, so the screen can say "At least".
 */
export function totals(entries) {
  const out = {};
  for (const key of TODAY_KEYS) {
    const known = entries.filter((e) => e.values[key] !== null && e.values[key] !== undefined);
    out[key] = {
      total: known.length ? known.reduce((sum, e) => sum + e.values[key], 0) : null,
      missing: entries.length - known.length,
    };
  }
  return out;
}

// ---------- How much did you have? ----------

/**
 * Whether a product can be added, and the choices for the "How much did you have?" sheet.
 * Uses the shopper view (buildView) so the drink rule, sodium from salt and per-serving arithmetic
 * are the same as on the result screen.
 * Returns null when it can't be added, else
 *   { mode: 'amount' | 'serving', unit: 'g' | 'ml', drink, options: [{ id, amount, factor }], preset, custom }
 *   mode 'amount': values come from per 100 × amount. custom = { value, step } for "Other amount".
 *   mode 'serving': the label only gave per-serving values with no serving size; choices are servings.
 */
export function amountChoices(p, view) {
  if (!p || !p.hasNutrition || !view) return null;
  if (view.checks && view.checks.hard && view.checks.hard.length) return null;
  const facts = Object.fromEntries(view.facts.map((f) => [f.key, f]));
  const drink = Boolean(view.drink);
  const unit = drink ? 'ml' : 'g';
  const has100 = TODAY_KEYS.some((k) => facts[k] && facts[k].judge100 !== null);
  if (has100) {
    const pack = parseServing(p.quantity);
    const serving = parseServing(p.servingSize);
    const base = pack || serving;
    const kind = pack ? 'pack' : 'serving';
    const options = base ? [
      { id: `half-${kind}`, amount: base / 2 },
      { id: `one-${kind}`, amount: base },
      { id: `two-${kind}`, amount: base * 2 },
    ] : [];
    const start = Math.round(base || 100);
    return {
      mode: 'amount', unit, drink, options,
      preset: options.length ? options[1].id : 'custom',
      custom: { value: start, step: start > 100 ? 10 : 5 },
    };
  }
  const perServing = TODAY_KEYS.some((k) => facts[k] && facts[k].perServing !== null);
  if (!perServing) return null;
  return {
    mode: 'serving', unit, drink,
    options: [
      { id: 'half-label', factor: 0.5 },
      { id: 'one-label', factor: 1 },
      { id: 'two-label', factor: 2 },
    ],
    preset: 'one-label',
    custom: null,
  };
}

/** The four amounts for a choice: { energy, sugars, sodium, satfat }, null where the label has none. */
export function valuesFor(view, choices, { amount = null, factor = null }) {
  const facts = Object.fromEntries(view.facts.map((f) => [f.key, f]));
  const values = {};
  for (const key of TODAY_KEYS) {
    const f = facts[key];
    let v = null;
    if (f && choices.mode === 'amount' && f.judge100 !== null && amount) v = (f.judge100 * amount) / 100;
    if (f && choices.mode === 'serving' && f.perServing !== null && factor) v = f.perServing * factor;
    values[key] = v === null ? null : Math.round(v * 100) / 100;
  }
  return values;
}
