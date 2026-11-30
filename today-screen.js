// today-screen.js — the Today screen and the "How much did you have?" sheet (Nathan, 28 Nov 2026,
// Figma "06 Today tracker", frames T1 to T7). The numbers come from today.js; this file only draws them.
// Plain HTML and SVG, no chart library. All product text goes in with textContent.
//
// Colours: the four amounts are compared with the Thai daily guide. Green under 75%, orange 75 to 100%,
// red over 100%. Calories are never a warning (caramel). A value a label doesn't give is never counted
// as 0: the total says "At least" and that product's part of the bar is striped.
import {
  TODAY_KEYS, DAILY, UNITS, statusOf, dayKey, dayDate, shiftDay, loadEntries, entriesFor, addEntry,
  removeEntry, restoreEntry, addedOn, totals, amountChoices, valuesFor,
} from './today.js?v=r29';
import { t, locale } from './i18n.js?v=r29';
import { setupDropdown } from './dropdown.js?v=r29';

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeOut = (x) => 1 - (1 - x) ** 3;

// Each product keeps one colour on every chart of the day (Figma T4, T5), in the order it was first added.
const PRODUCT_COLOURS = ['#6F4E37', '#A66E35', '#D9B88F', '#97C6E0', '#5E8C99', '#C08A5B', '#4F6E7B', '#B9A48F'];

let hooks = { showToast: () => {}, goToScan: () => {} };
let viewDay = dayKey(); // the day on screen (today unless a bar in This week was tapped)
let chartKey = 'energy'; // the nutrient on the Through the day chart

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** 1,025 kcal · 2,135 mg · 9.3 g · 63 g. Amounts only; never used for a missing value. */
export function formatValue(key, value) {
  if (UNITS[key] !== 'g') return Math.round(value).toLocaleString('en-US');
  if (value >= 10) return String(Math.round(value));
  return String(Math.round(value * 10) / 10);
}
const withUnit = (key, value) => `${formatValue(key, value)} ${UNITS[key]}`;
const amountText = (amount, unit) => `${amount >= 10 ? Math.round(amount) : Math.round(amount * 10) / 10} ${unit}`;

const dateShort = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' });
const weekdayShort = new Intl.DateTimeFormat(locale, { weekday: 'short' });
const timeFormat = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' });

function colourMap(entries) {
  const map = new Map();
  for (const e of entries) if (!map.has(e.barcode)) map.set(e.barcode, PRODUCT_COLOURS[map.size % PRODUCT_COLOURS.length]);
  return map;
}

// ---------- The screen ----------

export function initToday(options) {
  hooks = { ...hooks, ...options };
  $('today-scan').addEventListener('click', () => hooks.goToScan());
  $('today-back').addEventListener('click', () => renderToday(dayKey()));
  setupSheet();
}

/** Draw the Today screen for a day (today by default). Call after the screen is shown, so charts know their width. */
export function renderToday(day = dayKey()) {
  viewDay = day;
  const today = dayKey();
  const isToday = day === today;
  const all = loadEntries();
  const entries = entriesFor(day, all);
  const has = entries.length > 0;

  $('today-title').textContent = isToday ? t(has ? 'today.title' : 'today.titleEmpty') : dateShort.format(dayDate(day));
  $('today-date').textContent = isToday ? dateShort.format(dayDate(day)) : '';
  $('today-date').hidden = !isToday;
  $('today-back').hidden = isToday;
  $('today-empty').hidden = has;
  $('today-empty-title').textContent = t(isToday ? 'today.emptyTitle' : 'today.emptyTitleDay');
  $('today-scan').hidden = !isToday;
  $('today-full').hidden = !has;
  $('today-note').hidden = !has;

  const weekHas = all.some((e) => e.day > shiftDay(today, 7));
  $('week-wrap').hidden = !weekHas;
  if (weekHas) renderWeek(all, today);
  if (!has) return;

  const sums = totals(entries);
  const colours = colourMap(entries);
  renderRing(sums.energy);
  renderLimits(sums);
  renderChips(entries, colours, isToday);
  renderSplit(entries, sums, colours);
  renderWhy(sums);
  renderAdded(entries, colours);
}

// The big calorie ring (Figma T3). Calories are caramel whatever the amount. Past the daily guide the
// ring goes round again in a darker shade, like a second lap.
function renderRing({ total, missing }) {
  const ring = $('kcal-ring');
  const value = total ?? 0;
  const pct = (value / DAILY.energy) * 100;
  $('kring-of').textContent = total === null ? t('today.noValue') : t('today.ofDaily', { daily: DAILY.energy.toLocaleString('en-US') });
  const label = total === null ? t('today.noValue')
    : `${missing ? t('today.atLeastShort') + ' ' : ''}${t('today.ringAria', { total: formatValue('energy', value), daily: DAILY.energy.toLocaleString('en-US') })}`;
  ring.setAttribute('aria-label', `${t('today.short.energy')}, ${label}`);
  ring.classList.toggle('is-at-least', Boolean(missing && total !== null));
  ring.classList.toggle('is-none', total === null);
  const number = $('kring-number');
  const paint = (k) => {
    ring.style.setProperty('--kcal', String(Math.min(100, pct * k)));
    const lap = Math.max(0, Math.min(100, pct * k - 100));
    ring.style.setProperty('--lap', String(lap));
    ring.classList.toggle('has-lap', lap > 0.5); // a round cap would show a dot even at zero
    ring.classList.toggle('has-arc', pct * k > 0.5);
    number.textContent = total === null ? '–' : formatValue('energy', value * k);
  };
  cancelAnimationFrame(Number(ring.dataset.raf || 0));
  if (reducedMotion()) { paint(1); return; }
  paint(0);
  let start = null;
  const step = (now) => {
    if (start === null) start = now;
    const k = Math.min(1, (now - start) / 700);
    paint(k < 1 ? easeOut(k) : 1);
    if (k < 1) ring.dataset.raf = String(requestAnimationFrame(step));
  };
  ring.dataset.raf = String(requestAnimationFrame(step));
}

// Sugar, sodium and saturated fat under the ring: a short bar, the amount against the guide, and a word.
function renderLimits(sums) {
  const box = $('limit-bars');
  box.replaceChildren();
  for (const key of ['sugars', 'sodium', 'satfat']) {
    const { total, missing } = sums[key];
    const status = statusOf(key, total);
    const col = el('div', 'limit');
    col.dataset.status = status || 'none';
    col.append(el('p', 'limit-name', t(`today.short.${key}`)));
    const bar = el('div', 'limit-bar');
    if (total === null) bar.classList.add('striped');
    const pct = total === null ? 0 : (total / DAILY[key]) * 100;
    const fill = el('span', 'limit-fill');
    fill.style.width = `${Math.min(100, Math.max(total ? 3 : 0, pct))}%`;
    const lap = el('span', 'limit-lap');
    lap.style.width = `${Math.max(0, Math.min(100, pct - 100))}%`;
    bar.append(fill, lap);
    col.append(bar);
    const num = el('p', 'limit-num');
    if (total === null) num.textContent = t('today.noValue');
    else {
      if (missing) num.append(el('span', 'at-least', t('today.atLeastShort')));
      num.append(document.createTextNode(`${formatValue(key, total)} / ${DAILY[key].toLocaleString('en-US')} ${UNITS[key]}`));
    }
    col.append(num);
    if (status) col.append(el('span', 'limit-pill', t(`today.status.${status}`)));
    box.append(col);
  }
}

// ---------- Through the day (Figma T3) ----------

function renderChips(entries, colours, isToday) {
  const box = $('day-chips');
  box.replaceChildren();
  for (const key of TODAY_KEYS) {
    const chip = el('button', 'day-chip', key === 'satfat' ? t('today.chip.satfat') : t(`today.short.${key}`));
    chip.type = 'button';
    chip.setAttribute('aria-pressed', String(key === chartKey));
    chip.addEventListener('click', () => {
      chartKey = key;
      for (const c of box.children) c.setAttribute('aria-pressed', String(c === chip));
      renderLine(entries, colours, isToday);
    });
    box.append(chip);
  }
  renderLine(entries, colours, isToday);
}

// A line of the running total through the day, one dot per product in its colour, a dashed line at the
// Thai daily guide, and a dotted line on to now. A product without this value adds nothing to the line
// and its dot is hollow.
function renderLine(entries, colours, isToday) {
  const box = $('day-chart');
  box.replaceChildren();
  const key = chartKey;
  const W = Math.max(240, Math.round(box.clientWidth || 310));
  const H = 140;
  const x0 = 18;
  const x1 = W - 22;
  const yTop = 24;
  const yBase = 112;

  const dayStart = dayDate(viewDay).getTime();
  const hour = 3600 * 1000;
  const times = entries.map((e) => new Date(e.at).getTime());
  const firstHour = Math.floor((Math.min(...times) - dayStart) / hour);
  const startH = Math.max(0, Math.min(6, firstHour));
  const start = dayStart + startH * hour;
  const end = isToday ? Math.max(Date.now(), Math.max(...times) + 15 * 60 * 1000, start + 2 * hour) : dayStart + 24 * hour;
  const x = (time) => x0 + ((time - start) / (end - start)) * (x1 - x0);

  let running = 0;
  const points = entries.map((e) => {
    const v = e.values[key];
    if (v !== null && v !== undefined) running += v;
    return { time: new Date(e.at).getTime(), sum: running, missing: v === null || v === undefined, colour: colours.get(e.barcode) };
  });
  const total = running;
  const missing = points.filter((p) => p.missing).length;
  const top = Math.max(DAILY[key], total) * 1.08;
  const y = (v) => yBase - (v / top) * (yBase - yTop);

  const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'line-svg', role: 'img' });
  const amount = missing ? t('today.atLeast', { amount: withUnit(key, total) }) : withUnit(key, total);
  const name = key === 'satfat' ? t('today.chip.satfat') : t(`today.short.${key}`);
  chart.setAttribute('aria-label', t('today.chartAria', { nutrient: name, amount }));

  // Daily guide, dashed, with its amount at the right.
  const gy = y(DAILY[key]);
  chart.append(svg('line', { x1: x0, x2: x1, y1: gy, y2: gy, class: 'guide-line' }));
  // At the right like the Figma frame, unless the day's total sits close to it there; then at the left.
  const crowded = Math.abs(y(total) - gy) < 22;
  const guide = svg('text', { x: crowded ? x0 : x1, y: gy - 6, 'text-anchor': crowded ? 'start' : 'end', class: 'chart-label' });
  guide.textContent = withUnit(key, DAILY[key]);
  chart.append(guide);
  chart.append(svg('line', { x1: x0, x2: x1, y1: yBase, y2: yBase, class: 'base-line' }));

  // Area and line.
  const last = points[points.length - 1];
  const solid = [`M${x0},${yBase}`, ...points.map((p) => `L${x(p.time).toFixed(1)},${y(p.sum).toFixed(1)}`)].join(' ');
  const area = `${solid} L${x1},${y(last.sum).toFixed(1)} L${x1},${yBase} Z`;
  chart.append(svg('path', { d: area, class: 'line-area' }));
  chart.append(svg('path', { d: solid, class: 'line-solid', pathLength: 1 }));
  chart.append(svg('line', { x1: x(last.time), x2: x1, y1: y(last.sum), y2: y(last.sum), class: 'line-rest' }));
  points.forEach((p, i) => {
    const dot = svg('circle', { cx: x(p.time), cy: y(p.sum), r: 4.2, class: p.missing ? 'line-dot hollow' : 'line-dot' });
    dot.style.setProperty('--c', p.colour);
    dot.style.setProperty('--d', `${200 + i * 60}ms`);
    chart.append(dot);
  });
  chart.append(svg('circle', { cx: x1, cy: y(last.sum), r: 4.6, class: 'line-end' }));
  const label = svg('text', { x: x1 + 4, y: y(last.sum) - 10, 'text-anchor': 'end', class: 'chart-total' });
  label.textContent = `${missing ? '≥ ' : ''}${formatValue(key, total)}`;
  chart.append(label);

  // Hours along the bottom, and "now" (or 24:00 for a past day) at the end.
  for (const h of [6, 12, 18]) {
    const time = dayStart + h * hour;
    if (time < start || x1 - x(time) < 34) continue;
    const tick = svg('text', { x: x(time), y: H - 4, 'text-anchor': 'middle', class: 'chart-tick' });
    tick.textContent = `${h}:00`;
    chart.append(tick);
  }
  if (startH < 6 && x(dayStart + 6 * hour) - x0 > 30) {
    const tick = svg('text', { x: x0, y: H - 4, 'text-anchor': 'start', class: 'chart-tick' });
    tick.textContent = `${startH}:00`;
    chart.append(tick);
  }
  const nowTick = svg('text', { x: x1, y: H - 4, 'text-anchor': 'middle', class: 'chart-tick strong' });
  nowTick.textContent = isToday ? t('today.now') : '24:00';
  chart.append(nowTick);
  box.append(chart);
}

// ---------- Where it came from (Figma T4) ----------

const SPLIT_ORDER = ['sodium', 'sugars', 'satfat', 'energy'];
const STRIPE = 8; // % of the bar for each product without the value

function renderSplit(entries, sums, colours) {
  const card = $('split-card');
  card.replaceChildren();
  // One part per product (the same product added twice is one part).
  const products = [];
  for (const e of entries) {
    let p = products.find((x) => x.barcode === e.barcode);
    if (!p) {
      p = { barcode: e.barcode, name: e.name, colour: colours.get(e.barcode), values: {}, missing: {} };
      products.push(p);
    }
    for (const key of TODAY_KEYS) {
      const v = e.values[key];
      if (v === null || v === undefined) p.missing[key] = true;
      else p.values[key] = (p.values[key] || 0) + v;
    }
  }

  const legend = el('ul', 'split-legend');
  for (const p of products) {
    const li = el('li', '');
    const dot = el('span', 'pdot');
    dot.style.background = p.colour;
    li.append(dot, el('span', 'legend-name', p.name));
    legend.append(li);
  }
  card.append(legend);

  SPLIT_ORDER.forEach((key, index) => {
    const { total, missing } = sums[key];
    const status = statusOf(key, total);
    const row = el('div', 'split-row');
    row.dataset.status = status || 'none';
    const head = el('div', 'split-head');
    head.append(el('span', 'split-name', t(key === 'satfat' ? 'nut.satfat' : key === 'energy' ? 'nut.energy' : `nut.${key}`)));
    const amount = total === null ? t('today.noValue') : missing ? t('today.atLeast', { amount: withUnit(key, total) }) : withUnit(key, total);
    head.append(el('span', 'split-amount', amount));
    row.append(head);

    const without = products.filter((p) => p.missing[key] && !(key in p.values));
    const stripes = Math.min(4, without.length);
    const room = 100 - stripes * STRIPE;
    const base = Math.max(DAILY[key], total || 0);
    const bar = el('div', 'split-bar');
    const track = el('div', 'split-track');
    let left = 0;
    for (const p of products) {
      if (!(key in p.values) || p.values[key] <= 0) continue;
      const w = (p.values[key] / base) * room;
      const seg = el('span', 'split-seg');
      seg.style.left = `${left}%`;
      seg.style.width = `${w}%`;
      seg.style.background = p.colour;
      seg.style.setProperty('--d', `${index * 70}ms`);
      track.append(seg);
      left += w;
    }
    for (let i = 0; i < stripes; i += 1) {
      const seg = el('span', 'split-seg split-none');
      seg.style.left = `${left}%`;
      seg.style.width = `${STRIPE}%`;
      track.append(seg);
      left += STRIPE;
    }
    bar.append(track);
    const guide = el('span', 'split-guide');
    guide.style.left = `${Math.min(99.4, (DAILY[key] / base) * room)}%`;
    bar.append(guide);
    row.append(bar);

    const notes = [];
    const givers = products.filter((p) => (p.values[key] || 0) > 0);
    if (key !== 'energy' && givers.length && total) {
      const topGiver = givers.reduce((a, b) => (b.values[key] > a.values[key] ? b : a));
      notes.push(t('today.gave', { name: topGiver.name, pct: Math.round((topGiver.values[key] / total) * 100) }));
    }
    if (without.length === 1) notes.push(t('today.noValueOne', { name: without[0].name }));
    else if (without.length > 1) notes.push(t('today.noValueMany', { n: without.length }));
    for (const n of notes) row.append(el('p', 'split-note', n));
    card.append(row);
  });
  card.append(el('p', 'split-note guide-note', t('today.guideLine')));
}

// ---------- Why it matters (Figma T4) ----------
// Only for the amounts that are close to the daily guide or over it. Opens like the result screen's rows.
function renderWhy(sums) {
  const list = $('why-list');
  list.replaceChildren();
  const rows = ['sodium', 'sugars', 'satfat']
    .map((key) => ({ key, status: statusOf(key, sums[key].total) }))
    .filter((r) => r.status === 'over' || r.status === 'close')
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'over' ? -1 : 1));
  $('why-wrap').hidden = rows.length === 0;
  rows.forEach(({ key, status }, i) => {
    const li = el('li', 'fact');
    li.dataset.key = key;
    const details = el('details', 'fact-drop');
    const summary = el('summary', 'fact-head');
    const line = el('div', 'fact-line');
    const icon = el('span', 'nicon');
    icon.dataset.key = key;
    icon.dataset.tone = status === 'over' ? 'bad' : 'warn';
    icon.setAttribute('aria-hidden', 'true');
    const text = el('div', 'fact-text');
    const note = el('span', 'fact-note why-note', t(`today.why.${status}`));
    note.dataset.status = status;
    text.append(el('span', 'fact-name', t(`nut.${key}`)), note);
    const chevron = el('span', 'chevron');
    chevron.setAttribute('aria-hidden', 'true');
    line.append(icon, text, chevron);
    summary.append(line);
    const body = el('div', 'fact-body');
    const inner = el('div', 'fact-inner text-only why-inner');
    const copy = el('div', 'fact-details');
    copy.append(el('p', '', t(`today.why.${key}`)));
    inner.append(copy);
    body.append(inner);
    details.append(summary, body);
    setupDropdown(details);
    li.append(details);
    list.append(li);
    // The first (most urgent) one starts open, like the Figma frame.
    if (i === 0) summary.click();
  });
}

// ---------- What you added (Figma T5) ----------

function itemLabel(e) {
  const amount = e.amount ? amountText(e.amount, e.unit) : '';
  if (e.choice === 'custom') return t('today.item.custom', { amount });
  const drinkKey = e.drink && e.choice.endsWith('-pack') ? '.drink' : '';
  return t(`today.item.${e.choice}${drinkKey}`, { amount });
}

function renderAdded(entries, colours) {
  const list = $('added-list');
  list.replaceChildren();
  for (const e of [...entries].reverse()) {
    const li = el('li', 'added-item');
    const photo = el('span', 'added-photo');
    if (e.image) {
      const img = document.createElement('img');
      img.src = e.image;
      img.alt = '';
      img.loading = 'lazy';
      img.onerror = () => { img.remove(); photo.innerHTML = '<svg width="18" height="18" aria-hidden="true"><use href="#i-image"/></svg>'; };
      photo.append(img);
    } else {
      photo.innerHTML = '<svg width="18" height="18" aria-hidden="true"><use href="#i-image"/></svg>';
    }
    const text = el('span', 'added-text');
    const nameRow = el('span', 'added-name');
    const dot = el('span', 'pdot');
    dot.style.background = colours.get(e.barcode);
    nameRow.append(dot, el('span', 'added-title', e.name));
    const time = timeFormat.format(new Date(e.at));
    text.append(nameRow, el('span', 'added-meta', `${itemLabel(e)} · ${time}`));
    const kcal = e.values.energy === null || e.values.energy === undefined
      ? el('span', 'added-kcal na', t('today.noKcal'))
      : el('span', 'added-kcal', withUnit('energy', e.values.energy));
    const remove = el('button', 'added-remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', t('today.remove', { name: e.name }));
    remove.innerHTML = '<svg width="18" height="18" aria-hidden="true"><use href="#i-x"/></svg>';
    remove.addEventListener('click', () => {
      const removed = removeEntry(e.id);
      renderToday(viewDay);
      if (removed) hooks.showToast(t('today.removed'), () => { restoreEntry(removed); renderToday(viewDay); });
    });
    li.append(photo, text, kcal, remove);
    list.append(li);
  }
}

// ---------- This week (Figma T5) ----------
// Calories for the last seven days, with three dots per day for sodium, sugar and saturated fat.
// Tap a day to see it.
function renderWeek(all, today) {
  const box = $('week-chart');
  box.replaceChildren();
  const days = [];
  for (let i = 6; i >= 0; i -= 1) {
    const key = shiftDay(today, i);
    const entries = entriesFor(key, all);
    days.push({ key, entries, sums: totals(entries) });
  }
  const most = Math.max(DAILY.energy * 1.15, ...days.map((d) => d.sums.energy.total || 0));
  const guide = el('span', 'week-guide');
  guide.style.bottom = `${(DAILY.energy / most) * 100}%`;
  const guideLabel = el('span', 'week-guide-label', withUnit('energy', DAILY.energy));
  guide.append(guideLabel);
  const plot = el('div', 'week-plot');
  plot.append(guide);
  const labels = el('div', 'week-row week-labels');
  const dots = el('div', 'week-row week-dots');
  days.forEach((d, i) => {
    const kcal = d.sums.energy.total;
    const has = d.entries.length > 0;
    const col = el('button', 'week-col');
    col.type = 'button';
    col.disabled = !has && d.key !== today;
    if (d.key === viewDay) col.classList.add('is-on');
    const name = d.key === today ? t('today.weekToday') : weekdayShort.format(dayDate(d.key));
    const amount = has ? (kcal === null ? t('today.noValue') : withUnit('energy', kcal)) : t('today.weekNothing');
    col.setAttribute('aria-label', t('today.weekAria', { day: name, amount }));
    if (d.key === viewDay) col.setAttribute('aria-current', 'date');
    const bar = el('span', has && kcal ? 'week-bar' : 'week-bar is-none');
    bar.style.height = has && kcal ? `${Math.max(3, (kcal / most) * 100)}%` : '2px';
    bar.style.setProperty('--d', `${i * 50}ms`);
    col.append(bar);
    col.addEventListener('click', () => renderToday(d.key));
    plot.append(col);
    labels.append(el('span', d.key === today ? 'week-label strong' : 'week-label', name));
    const trio = el('span', 'week-trio');
    if (has) {
      for (const key of ['sodium', 'sugars', 'satfat']) {
        const s = el('span', 'tdot');
        s.dataset.status = statusOf(key, d.sums[key].total) || 'none';
        trio.append(s);
      }
    }
    trio.setAttribute('aria-hidden', 'true');
    dots.append(trio);
  });
  box.append(plot, labels, dots);
}

// ---------- Add to today: the button on the result card and the sheet (Figma T1, T2, T7) ----------

let sheetState = null; // { product, view, choices, selected, custom, onAdded }

/** Show or hide the plus on the result card, and show a tick when it was added today. */
export function updateTodayButton(product, view) {
  const button = $('today-button');
  const choices = amountChoices(product, view);
  button.hidden = !choices;
  const cant = document.querySelector('#no-nutrition .cant-add');
  if (cant) cant.hidden = Boolean(product && product.hasNutrition);
  if (!choices) return;
  const on = addedOn(product.barcode);
  button.classList.toggle('is-added', on);
  button.setAttribute('aria-label', t(on ? 'today.addAgain' : 'today.add'));
}

export function openAmountSheet(product, view, onAdded) {
  const choices = amountChoices(product, view);
  if (!choices) return;
  sheetState = { product, view, choices, selected: choices.preset, custom: choices.custom ? choices.custom.value : null, onAdded };
  drawOptions();
  $('amount-date-row').hidden = true;
  $('amount-other').textContent = t('today.toOther');
  const today = dayKey();
  const input = $('amount-date');
  input.min = shiftDay(today, 29);
  input.max = today;
  input.value = shiftDay(today, 1);
  $('amount-sheet').hidden = false;
  const first = $('amount-options').querySelector('input:checked');
  if (first) first.focus({ preventScroll: true });
}

function closeSheet() {
  $('amount-sheet').hidden = true;
  sheetState = null;
  const button = $('today-button');
  if (!button.hidden) button.focus({ preventScroll: true });
}

function drawOptions() {
  const { choices, product } = sheetState;
  const box = $('amount-options');
  box.replaceChildren();
  const unit = choices.unit;
  const add = (id, title, sub, extra = null) => {
    const label = el('label', 'amount-option');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'amount';
    input.value = id;
    input.checked = sheetState.selected === id;
    input.addEventListener('change', () => { sheetState.selected = id; });
    const radio = el('span', 'radio');
    radio.setAttribute('aria-hidden', 'true');
    const text = el('span', 'amount-text');
    text.append(el('b', '', title));
    if (sub) text.append(el('small', '', sub));
    label.append(input, radio, text);
    if (extra) label.append(extra);
    box.append(label);
  };
  for (const o of choices.options) {
    const drinkKey = choices.drink && o.id.endsWith('-pack') ? '.drink' : '';
    const sub = choices.mode === 'amount' ? amountText(o.amount, unit) : t('today.opt.labelSub');
    add(o.id, t(`today.opt.${o.id}${drinkKey}`), sub);
  }
  if (choices.custom) {
    const stepper = el('span', 'stepper');
    const minus = el('button', 'step-btn', '−');
    minus.type = 'button';
    minus.setAttribute('aria-label', t('today.less'));
    const plus = el('button', 'step-btn', '+');
    plus.type = 'button';
    plus.setAttribute('aria-label', t('today.more'));
    const field = document.createElement('input');
    field.type = 'number';
    field.inputMode = 'decimal';
    field.min = '1';
    field.max = '5000';
    field.className = 'step-value';
    field.value = String(sheetState.custom);
    field.setAttribute('aria-label', t('today.amount', { unit: t(`unit.${unit}`) }));
    const unitText = el('span', 'step-unit', unit);
    const pick = () => {
      sheetState.selected = 'custom';
      const radio = box.querySelector('input[value="custom"]');
      if (radio) radio.checked = true;
    };
    const set = (v) => {
      const n = Math.max(1, Math.min(5000, Math.round(v)));
      sheetState.custom = n;
      field.value = String(n);
      pick();
    };
    const step = choices.custom.step;
    minus.addEventListener('click', (e) => { e.preventDefault(); set((Number(field.value) || step) - step); });
    plus.addEventListener('click', (e) => { e.preventDefault(); set((Number(field.value) || 0) + step); });
    field.addEventListener('input', () => {
      const n = Number(field.value);
      if (n > 0) sheetState.custom = Math.min(5000, n);
      pick();
    });
    field.addEventListener('click', (e) => { e.preventDefault(); pick(); });
    stepper.append(minus, field, unitText, plus);
    add('custom', t('today.opt.custom'), t(`today.opt.customSub.${unit}`), stepper);
  }
  // The product's name isn't repeated here; the sheet sits over its result card.
  void product;
}

function addFromSheet(day) {
  if (!sheetState) return;
  const { product, view, choices, selected, custom, onAdded } = sheetState;
  const option = choices.options.find((o) => o.id === selected);
  const amount = selected === 'custom' ? custom : option && option.amount !== undefined ? option.amount : null;
  const factor = option && option.factor !== undefined ? option.factor : null;
  if (choices.mode === 'amount' && !(amount > 0)) return;
  const values = valuesFor(view, choices, { amount, factor });
  // An entry on another day keeps the time of day it was added, so it sits sensibly on that day's line.
  const now = new Date();
  const at = day === dayKey() ? now : (() => {
    const d = dayDate(day);
    d.setHours(now.getHours(), now.getMinutes(), 0, 0);
    return d;
  })();
  const brand = product.brands ? product.brands.split(',')[0].trim() : '';
  const saved = addEntry({
    at: at.toISOString(), day, barcode: product.barcode, name: product.flavor ? `${product.name} · ${product.flavor}` : product.name, brand, image: product.image || null,
    choice: selected, amount: choices.mode === 'amount' ? amount : null, unit: choices.unit, drink: choices.drink, values,
  });
  closeSheet();
  if (onAdded) onAdded(saved, day);
}

function setupSheet() {
  const sheet = $('amount-sheet');
  sheet.querySelector('[data-close]').addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });
  $('amount-today').addEventListener('click', () => addFromSheet(dayKey()));
  const otherLabel = () => {
    const v = $('amount-date').value;
    return v ? t('today.toDay', { date: dateShort.format(dayDate(v)) }) : t('today.toOther');
  };
  $('amount-other').addEventListener('click', () => {
    const row = $('amount-date-row');
    if (row.hidden) {
      row.hidden = false;
      $('amount-other').textContent = otherLabel();
      return;
    }
    const v = $('amount-date').value;
    if (!v || v > dayKey() || v < shiftDay(dayKey(), 29)) { $('amount-date').focus(); return; }
    addFromSheet(v);
  });
  $('amount-date').addEventListener('change', () => { $('amount-other').textContent = otherLabel(); });
}

export const todayDateText = (day) => dateShort.format(dayDate(day));
