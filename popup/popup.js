import {
  getData, formatTime, dateKey, parseDay, addDays, startOfWeek, weekKeys, monthKeys, MIN_MS,
} from '../lib/store.js';
import { siteInfo, readableText } from '../lib/sites.js';
import { LANGS, t, units, setLang, resolveLang, locale } from '../lib/i18n.js';
import { rankFor, rankStatus } from '../lib/ranks.js';
import { checkForUpdate } from '../lib/update.js';
import { TEST_MODE } from '../lib/config.js';
import { normalizeSite, matchesRule } from '../lib/exclude.js';

const RANGE_ORDER = ['day', 'week', 'month', 'all'];
const THEME_ORDER = ['system', 'light', 'dark'];
const INTERVALS = [15, 30, 60]; // minutes between limit reminders

const state = {
  range: 'day',        // day | week | month
  sel: dateKey(),      // the selected date (the week / month is the one that contains it)
  view: 'home',        // home | detail | settings
  from: 'home',        // where "back" goes from settings
  site: null,
  days: {},
  meta: {},
  sig: '',
  settings: { lang: 'auto', theme: 'system', ranks: true },
  excluded: [],        // sites that are never counted
  limits: {},          // daily limit per site, in ms
};

const $ = (id) => document.getElementById(id);
const sum = (arr) => arr.reduce((a, b) => a + b, 0);
const fmt = (ms) => formatTime(ms, units());     // translated units (1 h 5 min)
const fmtEn = (ms) => formatTime(ms);            // short units for graph axes (1h 5m)
const fmtDate = (date, opts) => new Intl.DateTimeFormat(locale(), opts).format(date);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/* =====================================================================
   Settings: theme + language
   ===================================================================== */

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme() {
  const pref = state.settings.theme;
  const dark = pref === 'dark' || (pref === 'system' && darkQuery.matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  try { localStorage.setItem('st_theme', pref); } catch { /* ignore */ }
}
darkQuery.addEventListener('change', () => {
  if (state.settings.theme === 'system') applyTheme();
});

function buildLangOptions() {
  const select = $('langSelect');
  select.replaceChildren(
    new Option(t('languageAuto'), 'auto'),
    ...LANGS.map(([code, name]) => new Option(name, code)),
  );
  select.value = state.settings.lang;
}

function applyLang() {
  setLang(resolveLang(state.settings.lang));
  document.documentElement.lang = locale();
  for (const n of document.querySelectorAll('[data-i18n]')) n.textContent = t(n.dataset.i18n);
  for (const n of document.querySelectorAll('[data-i18n-title]')) n.title = t(n.dataset.i18nTitle);
  for (const n of document.querySelectorAll('[data-i18n-aria]')) n.setAttribute('aria-label', t(n.dataset.i18nAria));
  buildLangOptions();
}

const ranksOn = () => state.settings.ranks !== false;

async function loadSettings() {
  const { settings, excluded, limits } = await chrome.storage.local.get(['settings', 'excluded', 'limits']);
  state.settings = { lang: 'auto', theme: 'system', ranks: true, winNotify: false, limitInterval: 30, ...(settings || {}) };
  state.excluded = Array.isArray(excluded) ? excluded : [];
  state.limits = limits || {};
}

function saveSettings() {
  return chrome.storage.local.set({ settings: state.settings });
}

// 15 -> "15 min", 60 -> "1 h" (units follow the chosen language)
function intervalText(minutes) {
  const u = units();
  return minutes >= 60 ? `${minutes / 60}${u.h}` : `${minutes}${u.m}`;
}

function currentInterval() {
  return INTERVALS.includes(state.settings.limitInterval) ? state.settings.limitInterval : 30;
}

function renderSettings() {
  $('langSelect').value = state.settings.lang;
  $('themeSeg').style.setProperty('--i', String(Math.max(0, THEME_ORDER.indexOf(state.settings.theme))));
  for (const b of $('themeSeg').querySelectorAll('.seg-btn')) {
    b.setAttribute('aria-selected', String(b.dataset.theme === state.settings.theme));
  }
  $('version').textContent = t('version', { v: chrome.runtime.getManifest().version });
  $('ranksToggle').checked = ranksOn();
  $('winToggle').checked = state.settings.winNotify === true;
  $('intervalSeg').style.setProperty('--i', String(INTERVALS.indexOf(currentInterval())));
  for (const b of $('intervalSeg').querySelectorAll('.seg-btn')) {
    const minutes = Number(b.dataset.minutes);
    b.textContent = intervalText(minutes);
    b.setAttribute('aria-selected', String(minutes === currentInterval()));
  }
  renderExcluded();
}

/* ---------- Excluded sites ---------- */

function showMessage(id, text, isError = false) {
  const node = $(id);
  node.textContent = text;
  node.classList.toggle('err', isError);
  clearTimeout(node._timer);
  if (text) node._timer = setTimeout(() => { node.textContent = ''; }, 4500);
}

function renderExcluded() {
  const box = $('excludeList');
  box.replaceChildren();
  if (!state.excluded.length) {
    box.append(el('div', 'chips-empty', t('excludedEmpty')));
    return;
  }
  for (const site of state.excluded) {
    const chip = el('span', 'chip');
    const remove = el('button', 'chip-x', '×');
    remove.type = 'button';
    remove.title = t('remove');
    remove.setAttribute('aria-label', `${t('remove')} ${site}`);
    remove.addEventListener('click', () => removeExcluded(site));
    chip.append(el('span', 'chip-text', site), remove);
    box.append(chip);
  }
}

async function addExcluded() {
  const input = $('excludeInput');
  const site = normalizeSite(input.value);
  if (!site) {
    showMessage('excludeMsg', t('excludedInvalid'), true);
    return;
  }
  showMessage('excludeMsg', '');
  input.value = '';
  if (state.excluded.includes(site)) return;

  state.excluded = [...state.excluded, site].sort();
  await chrome.storage.local.set({ excluded: state.excluded });
  renderExcluded();

  // the site may already have saved time: offer to delete it too
  const hasHistory = Object.values(state.days).some((day) => Object.keys(day).some((k) => matchesRule(k, site)));
  if (hasHistory && confirm(t('excludedPurge', { site }))) {
    try { await chrome.runtime.sendMessage({ type: 'purge', rule: site }); } catch { /* ignore */ }
    await refresh(true);
  }
}

async function removeExcluded(site) {
  state.excluded = state.excluded.filter((s) => s !== site);
  await chrome.storage.local.set({ excluded: state.excluded });
  renderExcluded();
}

/* =====================================================================
   Data helpers
   ===================================================================== */

const allDayKeys = () => Object.keys(state.days).sort();

function periodKeys(range, sel) {
  if (range === 'all') return allDayKeys();
  if (range === 'week') return weekKeys(sel);
  if (range === 'month') return monthKeys(sel);
  return [sel];
}

// Total time per site over a list of days
function siteTotals(keys) {
  const totals = new Map();
  for (const k of keys) {
    const day = state.days[k];
    if (!day) continue;
    for (const [site, hours] of Object.entries(day)) {
      totals.set(site, (totals.get(site) || 0) + sum(hours));
    }
  }
  return totals;
}

// Sites with at least 1 minute over these days
function qualified(keys) {
  const set = new Set();
  for (const [site, ms] of siteTotals(keys)) if (ms >= MIN_MS) set.add(site);
  return set;
}

// Total of one day. `only` = the sites to count (null = sites with 1+ minute that day)
function dayTotal(key, only) {
  const day = state.days[key];
  if (!day) return 0;
  let total = 0;
  for (const [site, hours] of Object.entries(day)) {
    const ms = sum(hours);
    if (only ? only.has(site) : ms >= MIN_MS) total += ms;
  }
  return total;
}

/* ---------- Labels and date navigation ---------- */

function monthId(key) { return key.slice(0, 7); }

function navLabel(range, sel) {
  if (range === 'all') {
    const today = parseDay(dateKey());
    const first = allDayKeys()[0];
    const from = first ? parseDay(first) : today;
    const opts = { day: 'numeric', month: 'short', year: 'numeric' };
    try {
      return new Intl.DateTimeFormat(locale(), opts).formatRange(from, today);
    } catch {
      return `${fmtDate(from, opts)} - ${fmtDate(today, opts)}`;
    }
  }
  const d = parseDay(sel);
  if (range === 'day') return fmtDate(d, { weekday: 'short', day: 'numeric', month: 'short' });
  if (range === 'week') {
    const a = startOfWeek(d);
    const b = addDays(a, 6);
    try {
      return new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short' }).formatRange(a, b);
    } catch {
      return `${fmtDate(a, { day: 'numeric', month: 'short' })} - ${fmtDate(b, { day: 'numeric', month: 'short' })}`;
    }
  }
  return fmtDate(d, { month: 'long', year: 'numeric' });
}

function periodLabel(range, sel) {
  if (range === 'all') return t('allTimeLong');
  const today = parseDay(dateKey());
  const d = parseDay(sel);
  if (range === 'day') {
    if (sel === dateKey(today)) return t('today');
    if (sel === dateKey(addDays(today, -1))) return t('yesterday');
    return fmtDate(d, { weekday: 'long', day: 'numeric', month: 'long' });
  }
  if (range === 'week') {
    const w = dateKey(startOfWeek(d));
    const cur = startOfWeek(today);
    if (w === dateKey(cur)) return t('thisWeek');
    if (w === dateKey(addDays(cur, -7))) return t('lastWeek');
    return navLabel(range, sel);
  }
  const m = monthId(sel);
  if (m === monthId(dateKey(today))) return t('thisMonth');
  if (m === monthId(dateKey(new Date(today.getFullYear(), today.getMonth() - 1, 1)))) return t('lastMonth');
  return navLabel(range, sel);
}

function periodStart(range, key) {
  if (range === 'week') return dateKey(startOfWeek(parseDay(key)));
  if (range === 'month') return `${monthId(key)}-01`;
  return key;
}

function navBounds() {
  if (state.range === 'all') return { canPrev: false, canNext: false };
  const today = dateKey();
  const first = Object.keys(state.days).sort()[0];
  const minKey = first && first < today ? first : today;
  const cur = periodStart(state.range, state.sel);
  return {
    canPrev: cur > periodStart(state.range, minKey),
    canNext: cur < periodStart(state.range, today),
  };
}

function shiftPeriod(dir) {
  if (state.range === 'all') return;
  const d = parseDay(state.sel);
  let next;
  if (state.range === 'day') next = addDays(d, dir);
  else if (state.range === 'week') next = addDays(d, 7 * dir);
  else {
    const y = d.getFullYear();
    const m = d.getMonth() + dir;
    const last = new Date(y, m + 1, 0).getDate();
    next = new Date(y, m, Math.min(d.getDate(), last));
  }
  const today = dateKey();
  const key = dateKey(next);
  state.sel = key > today ? today : key;
  render({ animate: true });
}

/* =====================================================================
   Site logo
   ===================================================================== */

const iconCache = new Map(); // site -> working logo url

function faviconApi(host) {
  const url = new URL(chrome.runtime.getURL('/_favicon/'));
  url.searchParams.set('pageUrl', `https://${host}/`);
  url.searchParams.set('size', '64');
  return url.toString();
}

// Tries the logo saved from the real tab, then the browser's favicon cache,
// and falls back to a colored letter.
function makeIcon(key) {
  const info = siteInfo(key);
  const wrap = el('div', 'icon', info.name[0].toUpperCase());
  wrap.style.background = info.color;
  wrap.style.color = readableText(info.color);

  const showImage = (img) => {
    wrap.className = 'icon has-img';
    wrap.style.background = '';
    wrap.style.color = '';
    wrap.replaceChildren(img);
  };

  const img = new Image();
  img.alt = '';

  if (iconCache.has(key)) {
    img.src = iconCache.get(key);
    showImage(img);
    return wrap;
  }

  const sources = [state.meta[key]?.icon, faviconApi(key), faviconApi(`www.${key}`)].filter(Boolean);
  let i = 0;
  const next = () => { if (i < sources.length) img.src = sources[i++]; };
  img.addEventListener('error', next);
  img.addEventListener('load', () => {
    if (img.naturalWidth < 2) return next();
    iconCache.set(key, img.src);
    showImage(img);
  });
  next();
  return wrap;
}

/* =====================================================================
   Home: weekly graph + list
   ===================================================================== */

const STEPS = [10, 30, 60, 300, 600, 900, 1800, 3600, 7200, 10800, 14400, 21600, 28800, 43200, 86400].map((s) => s * 1000);
function niceTop(max) {
  const step = STEPS.find((s) => s >= max);
  if (step) return step;
  // above 24 hours: round up to 1, 2 or 5 x 10^n hours
  const hours = max / 3600000;
  const pow = 10 ** Math.floor(Math.log10(hours));
  const f = hours / pow;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * pow * 3600000;
}

// 0 -> "0", 1800000 -> "30m", 7200000 -> "2h"
function axisLabel(ms) {
  if (ms === 0) return '0';
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3600000) return `${Math.round(ms / 60000)}m`;
  const h = Math.floor(ms / 3600000);
  const m = Math.round((ms % 3600000) / 60000);
  return m ? `${h}h ${m}m` : `${h}h`;
}

// The bars for "All time": one per month (or one per year after 2 years)
function allBuckets() {
  const today = parseDay(dateKey());
  const dayKeys = allDayKeys();
  const first = dayKeys[0] ? parseDay(dayKeys[0]) : today;
  const months = (today.getFullYear() - first.getFullYear()) * 12 + today.getMonth() - first.getMonth() + 1;

  if (months > 24) {
    const buckets = [];
    for (let y = first.getFullYear(); y <= today.getFullYear(); y++) {
      buckets.push({ keys: dayKeys.filter((k) => k.startsWith(`${y}-`)), label: String(y), tip: String(y), tick: true, yearly: true, month: null });
    }
    const n = buckets.length;
    buckets.forEach((b, i) => { if (n > 8 && (n - 1 - i) % 2) b.label = ''; });
    return buckets;
  }

  const count = Math.max(months, 6);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth() - (count - 1 - i), 1);
    const showLabel = count <= 12 || (count - 1 - i) % 3 === 0;
    return {
      keys: monthKeys(dateKey(d)),
      label: showLabel ? fmtDate(d, { month: 'short' }) : '',
      tip: fmtDate(d, { month: 'long', year: 'numeric' }),
      tick: count <= 12,
      month: d,
    };
  });
}

// One bar per day: the week (Mon-Sun) for Day and Week, the whole month for Month,
// one bar per month for All time
function homeBars() {
  const today = dateKey();

  if (state.range === 'all') {
    const only = qualified(allDayKeys());
    return allBuckets().map((b) => ({
      label: b.label,
      tip: b.tip,
      tick: b.tick,
      future: false,
      selected: true,
      value: sum(b.keys.map((k) => dayTotal(k, only))),
      onClick: b.month ? () => {
        state.range = 'month';
        state.sel = monthId(dateKey(b.month)) === monthId(today) ? today : dateKey(b.month);
        render({ animate: true });
      } : null,
    }));
  }

  const keys = state.range === 'month' ? monthKeys(state.sel) : weekKeys(state.sel);
  const only = state.range === 'day' ? null : qualified(keys);
  return keys.map((key) => {
    const date = parseDay(key);
    const future = key > today;
    const dn = date.getDate();
    return {
      label: state.range === 'month' ? (dn === 1 || dn % 5 === 0 ? String(dn) : '') : fmtDate(date, { weekday: 'short' }),
      tip: fmtDate(date, { weekday: 'short', month: 'short', day: 'numeric' }),
      tick: state.range !== 'month',
      future,
      value: future ? 0 : dayTotal(key, only),
      selected: state.range === 'day' ? key === state.sel : true,
      onClick: future ? null : () => {
        if (state.range === 'day' && key === state.sel) return;
        state.range = 'day';
        state.sel = key;
        render({ animate: true });
      },
    };
  });
}

function drawHomeChart(bars, wrap) {
  const W = 300, H = 108, L = 2, R = 38, T = 6, B = 20;
  const innerW = W - L - R, innerH = H - T - B;
  const max = Math.max(...bars.map((b) => b.value));
  const top = max > 0 ? niceTop(max) : 3600000;

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': navLabel(state.range, state.sel) });

  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: 'homeBar', x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(svgEl('stop', { offset: '0%', 'stop-color': '#6fdcec' }), svgEl('stop', { offset: '100%', 'stop-color': '#14b0cc' }));
  defs.append(grad);
  svg.append(defs);

  // grid lines, with the time labels on the right
  for (const f of [0, 0.5, 1]) {
    const y = T + innerH * (1 - f);
    svg.append(svgEl('line', { class: 'grid', x1: L, x2: W - R, y1: y, y2: y }));
    const label = svgEl('text', { x: W - R + 6, y: y + 3, 'text-anchor': 'start' });
    label.textContent = axisLabel(top * f);
    svg.append(label);
  }

  const bubble = el('div', 'bubble');
  const n = bars.length;
  const slot = innerW / n;
  const barW = slot * 0.6;

  bars.forEach((b, i) => {
    const x = L + slot * i;
    const cx = x + slot / 2;
    const h = b.value > 0 ? Math.max(2, (b.value / top) * innerH) : 0;
    const col = svgEl('g', { class: b.future ? 'col future' : b.onClick ? 'col' : 'col static' });

    col.append(svgEl('rect', { class: 'hit', x, y: T, width: slot, height: innerH + B - 4 }));

    if (h > 0) {
      const bar = svgEl('rect', {
        class: b.selected ? 'bar-grow' : 'bar-grow bar-off',
        x: cx - barW / 2, y: T + innerH - h, width: barW, height: h,
        rx: Math.min(4, barW / 2), fill: 'url(#homeBar)', 'pointer-events': 'none',
      });
      bar.style.setProperty('--i', String(i));
      col.append(bar);
    }

    if (b.tick) {
      col.append(svgEl('line', { class: 'tick', x1: cx, x2: cx, y1: T + innerH, y2: T + innerH + 3 }));
    }
    if (b.label) {
      const text = svgEl('text', { x: cx, y: H - 6, 'text-anchor': 'middle', class: state.range === 'day' && b.selected ? 'sel' : '' });
      text.textContent = b.label;
      col.append(text);
    }

    if (!b.future) {
      const show = () => {
        bubble.replaceChildren(
          el('span', '', b.tip),
          el('b', '', fmt(b.value)),
        );
        const wrapW = wrap.clientWidth, wrapH = wrap.clientHeight;
        const bw = bubble.offsetWidth, bh = bubble.offsetHeight;
        const px = (cx / W) * wrapW;
        const barTop = ((T + innerH - h) / H) * wrapH;
        bubble.style.left = `${Math.min(Math.max(px, bw / 2), wrapW - bw / 2)}px`;
        bubble.style.top = `${Math.max(barTop - 6, bh)}px`;
        bubble.classList.add('show');
      };
      col.addEventListener('mouseenter', show);
      if (b.onClick) col.addEventListener('click', b.onClick);
    }
    svg.append(col);
  });

  svg.addEventListener('mouseleave', () => bubble.classList.remove('show'));
  wrap.replaceChildren(svg, bubble);
}

function renderHome() {
  // sites with less than 1 minute are not shown (and not counted)
  const totals = [...siteTotals(periodKeys(state.range, state.sel))]
    .filter(([, ms]) => ms >= MIN_MS)
    .sort((a, b) => b[1] - a[1]);

  $('rangeLabel').textContent = periodLabel(state.range, state.sel);
  $('totalTime').textContent = fmt(sum(totals.map((x) => x[1])));
  $('siteCount').textContent = t('sites', { n: totals.length });
  $('empty').hidden = totals.length > 0;

  $('navLabel').textContent = navLabel(state.range, state.sel);
  const { canPrev, canNext } = navBounds();
  $('prev').disabled = !canPrev;
  $('next').disabled = !canNext;
  $('prev').style.visibility = state.range === 'all' ? 'hidden' : 'visible';
  $('next').style.visibility = state.range === 'all' ? 'hidden' : 'visible';

  drawHomeChart(homeBars(), $('homeChart'));

  const list = $('siteList');
  list.replaceChildren();
  const max = totals[0]?.[1] || 1;

  totals.forEach(([key, ms], i) => {
    const { name } = siteInfo(key);
    const li = el('li', 'row-item');
    li.style.setProperty('--i', String(Math.min(i, 8)));
    // ranks only exist in "All time" (and only after the first rank at 10 hours)
    const rank = state.range === 'all' && ranksOn() ? rankFor(ms) : null;
    const row = el('button', rank ? 'row ranked' : 'row');
    if (rank) {
      row.style.setProperty('--rank-rgb', rank.current.rgb);
      row.style.setProperty('--rank-color', rank.current.color);
    }
    row.title = t('seeDetail', { name });
    row.addEventListener('click', () => openDetail(key));

    const middle = el('div');
    middle.append(el('div', 'row-name', name));
    const bar = el('div', 'bar');
    const fill = el('span');
    fill.style.width = `${Math.max(3, (rank ? rank.progress : ms / max) * 100)}%`;
    bar.append(fill);
    middle.append(bar);

    row.append(makeIcon(key), middle, el('div', 'row-time', fmt(ms)));
    if (rank) {
      const badge = new Image();
      badge.className = 'rank-mini';
      badge.src = chrome.runtime.getURL(rank.current.image);
      badge.alt = rank.current.name;
      badge.title = rank.current.name;
      row.append(badge);
    }
    li.append(row);
    list.append(li);
  });
}

/* =====================================================================
   Detail: graph for one site (same graph as before)
   ===================================================================== */

function hourShort(h) {
  return new Intl.DateTimeFormat(locale(), { hour: 'numeric' }).format(new Date(2000, 0, 1, h)).replace(/\s/g, '').toLowerCase();
}
function hourName(h) {
  return new Intl.DateTimeFormat(locale(), { hour: 'numeric' }).format(new Date(2000, 0, 1, h));
}

// Bars for one site's graph, for the selected day / week / month
function seriesFor(site) {
  const today = dateKey();
  if (state.range === 'all') {
    return allBuckets().map((b) => ({
      value: sum(b.keys.map((k) => sum(state.days[k]?.[site] || []))),
      label: b.label,
      tip: b.tip,
      future: false,
    }));
  }
  if (state.range === 'day') {
    const hours = state.days[state.sel]?.[site] || new Array(24).fill(0);
    return hours.map((value, h) => ({
      value,
      label: h % 4 === 0 ? hourShort(h) : '',
      tip: hourName(h),
      future: false,
    }));
  }
  const keys = state.range === 'week' ? weekKeys(state.sel) : monthKeys(state.sel);
  return keys.map((k) => {
    const date = parseDay(k);
    const future = k > today;
    const dn = date.getDate();
    const showLabel = state.range === 'week' || dn === 1 || dn % 5 === 0;
    return {
      value: future ? 0 : sum(state.days[k]?.[site] || []),
      label: !showLabel ? '' : state.range === 'week' ? fmtDate(date, { weekday: 'short' }) : String(dn),
      tip: fmtDate(date, { weekday: 'short', month: 'short', day: 'numeric' }),
      future,
    };
  });
}

function drawChart(series, wrap) {
  const W = 300, H = 150, L = 36, R = 4, T = 8, B = 22;
  const innerW = W - L - R, innerH = H - T - B;
  const top = niceTop(Math.max(...series.map((s) => s.value)));

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Time spent chart' });

  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: 'bar', x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(svgEl('stop', { offset: '0%', 'stop-color': '#6fdcec' }), svgEl('stop', { offset: '100%', 'stop-color': '#14b0cc' }));
  defs.append(grad);
  svg.append(defs);

  // grid lines + left labels
  for (const f of [0, 0.5, 1]) {
    const y = T + innerH * (1 - f);
    svg.append(svgEl('line', { class: 'grid', x1: L, x2: W - R, y1: y, y2: y }));
    const label = svgEl('text', { x: L - 6, y: y + 3, 'text-anchor': 'end' });
    label.textContent = f === 0 ? '0' : fmtEn(top * f);
    svg.append(label);
  }

  const bubble = el('div', 'bubble');
  const slot = innerW / series.length;
  const barW = slot * 0.64;

  series.forEach((s, i) => {
    const x = L + slot * i;
    const h = s.value > 0 ? Math.max(2, (s.value / top) * innerH) : 0;
    const col = svgEl('g', { class: 'col' });

    col.append(svgEl('rect', { class: 'hit', x, y: T, width: slot, height: innerH }));
    col.append(svgEl('rect', {
      x: x + (slot - barW) / 2, y: T + innerH - h, width: barW, height: h,
      rx: Math.min(4, barW / 2), fill: 'url(#bar)', 'pointer-events': 'none',
    }));

    if (s.label) {
      const text = svgEl('text', { x: x + slot / 2, y: H - 7, 'text-anchor': 'middle' });
      text.textContent = s.label;
      col.append(text);
    }

    const show = () => {
      bubble.replaceChildren(el('span', '', s.tip), el('b', '', fmt(s.value)));
      const wrapW = wrap.clientWidth, wrapH = wrap.clientHeight;
      const bw = bubble.offsetWidth, bh = bubble.offsetHeight;
      const cx = ((x + slot / 2) / W) * wrapW;
      const barTop = ((T + innerH - h) / H) * wrapH;
      bubble.style.left = `${Math.min(Math.max(cx, bw / 2), wrapW - bw / 2)}px`;
      bubble.style.top = `${Math.max(barTop - 6, bh)}px`;
      bubble.classList.add('show');
    };
    col.addEventListener('mouseenter', show);
    col.addEventListener('click', show);
    svg.append(col);
  });

  svg.addEventListener('mouseleave', () => bubble.classList.remove('show'));
  wrap.replaceChildren(svg, bubble);
}

// The day this site was used the most
function busiestDay(site) {
  let bestKey = null, bestMs = 0;
  for (const [k, day] of Object.entries(state.days)) {
    const ms = sum(day[site] || []);
    if (ms > bestMs) { bestMs = ms; bestKey = k; }
  }
  return bestKey ? fmtDate(parseDay(bestKey), { month: 'short', day: 'numeric', year: 'numeric' }) : '-';
}

function renderStats(series, total) {
  const box = $('stats');
  box.replaceChildren();
  const best = series.reduce((a, b) => (b.value > a.value ? b : a), series[0]);
  const items = [[t('total'), fmt(total)]];

  if (state.range === 'day') {
    items.push([t('peakHour'), total > 0 ? best.tip : '-']);
    items.push([t('activeHours'), String(series.filter((s) => s.value >= 60000).length)]);
  } else if (state.range === 'all') {
    const first = allDayKeys()[0];
    const spanDays = first ? Math.round((parseDay(dateKey()) - parseDay(first)) / 86400000) + 1 : 1;
    items.push([t('dailyAverage'), fmt(total / spanDays)]);
    items.push([t('busiestDay'), busiestDay(state.site)]);
  } else {
    const elapsed = series.filter((s) => !s.future).length || 1;
    items.push([t('dailyAverage'), fmt(total / elapsed)]);
    items.push([t('busiestDay'), total > 0 ? best.tip : '-']);
  }

  for (const [label, value] of items) {
    const card = el('div', 'stat');
    card.append(el('div', 'stat-label', label), el('div', 'stat-value', value));
    box.append(card);
  }
}

function rankImage(rank, className) {
  const img = new Image();
  img.className = className;
  img.src = chrome.runtime.getURL(rank.image);
  img.alt = rank.name;
  return img;
}

// Rank card under the graph (All time only)
function renderRankCard(site) {
  const slot = $('rankSlot');
  slot.replaceChildren();
  if (state.range !== 'all' || !ranksOn()) return;

  const total = siteTotals(allDayKeys()).get(site) || 0;
  const r = rankStatus(total);
  const unranked = !r.current;          // under 10 hours: show the way to the first rank
  const base = r.current || r.next;

  const card = el('div', 'rank-card');
  card.style.setProperty('--rank-rgb', base.rgb);
  card.style.setProperty('--rank-color', base.color);

  const info = el('div', 'rank-info');
  info.append(el('div', 'rank-label', t('rank')), el('div', 'rank-name', unranked ? t('unranked') : r.current.name));

  const progress = el('div', 'rank-progress');
  const bar = el('div', 'bar');
  const fill = el('span');
  fill.style.width = `${Math.max(3, r.progress * 100)}%`;
  bar.append(fill);
  progress.append(bar);
  if (r.next && !unranked) progress.append(rankImage(r.next, 'rank-next'));
  info.append(progress);

  info.append(el('div', 'rank-left', r.next ? t('rankLeft', { time: fmt(r.remainingMs), rank: r.next.name }) : t('rankMax')));

  card.append(rankImage(base, unranked ? 'rank-badge locked' : 'rank-badge'), info);
  slot.append(card);
}

/* ---------- Daily limit (per site) ---------- */

let limitFormSite = null; // the site whose limit fields are filled in (so typing is not wiped by a refresh)

function fillLimitInputs(limitMs) {
  const minutes = Math.round((limitMs || 0) / 60000);
  $('limitH').value = minutes ? String(Math.floor(minutes / 60)) : '';
  $('limitM').value = minutes ? String(minutes % 60) : '';
}

function renderLimitCard(site) {
  const card = $('limitCard');
  card.hidden = false;

  const limit = state.limits[site] || 0;
  if (limitFormSite !== site) {
    fillLimitInputs(limit);
    $('limitMsg').textContent = '';
    limitFormSite = site;
  }
  $('limitHUnit').textContent = t('unitH').trim();
  $('limitMUnit').textContent = t('unitM').trim();

  const used = sum(state.days[dateKey()]?.[site] || []);
  $('limitBar').hidden = !limit;
  $('limitClear').hidden = !limit;
  $('limitHint').hidden = !!limit;
  $('limitHint').textContent = t('limitHint', { interval: intervalText(currentInterval()) });
  $('limitUsage').textContent = limit ? t('limitUsage', { used: fmt(used), limit: fmt(limit) }) : '';
  if (limit) {
    $('limitBar').classList.toggle('over', used >= limit);
    $('limitFill').style.width = `${Math.min(100, Math.max(2, (used / limit) * 100))}%`;
  }
}

async function saveLimit() {
  const minutes = (Number.parseInt($('limitH').value, 10) || 0) * 60 + (Number.parseInt($('limitM').value, 10) || 0);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    showMessage('limitMsg', t('limitInvalid'), true);
    return;
  }
  showMessage('limitMsg', '');
  state.limits = { ...state.limits, [state.site]: minutes * 60000 };
  await chrome.storage.local.set({ limits: state.limits });
  fillLimitInputs(state.limits[state.site]);
  renderLimitCard(state.site);
}

async function clearLimit() {
  const { [state.site]: _removed, ...rest } = state.limits;
  state.limits = rest;
  await chrome.storage.local.set({ limits: state.limits });
  fillLimitInputs(0);
  showMessage('limitMsg', '');
  renderLimitCard(state.site);
}

// Removes the site and ALL its saved data (after a warning)
async function deleteCurrentSite() {
  const site = state.site;
  const { name } = siteInfo(site);
  if (!confirm(t('deleteSiteConfirm', { site: name === site ? site : `${name} (${site})` }))) return;

  try { await chrome.runtime.sendMessage({ type: 'deleteSite', site }); } catch { /* ignore */ }
  const data = await getData();
  state.sig = JSON.stringify(data);
  state.days = data.days;
  state.meta = data.meta;
  state.limits = (await chrome.storage.local.get('limits')).limits || {};
  iconCache.delete(site);
  state.site = null;
  go('home');
}

function renderDetail() {
  const { key, name } = siteInfo(state.site);
  const series = seriesFor(key);
  const total = sum(series.map((s) => s.value));

  $('detailIcon').replaceChildren(makeIcon(key));
  $('detailName').textContent = name;
  $('detailKey').textContent = name === key ? '' : key;
  const titleKey = { day: 'timePerHour', week: 'timePerDay', month: 'timePerDay' }[state.range]
    || (allBuckets()[0]?.yearly ? 'timePerYear' : 'timePerMonth');
  $('chartTitle').textContent = t(titleKey);
  $('chartRange').textContent = periodLabel(state.range, state.sel);

  renderStats(series, total);
  drawChart(series, $('chart'));
  renderRankCard(key);
  renderLimitCard(key);
}

/* =====================================================================
   Pages + animations
   ===================================================================== */

const DEPTH = { home: 0, detail: 1, settings: 1 };

function playEnter(node, dir) {
  node.classList.remove('in-fwd', 'in-back');
  void node.offsetWidth; // restart the animation
  node.classList.add(dir === 'back' ? 'in-back' : 'in-fwd');
}

function render({ animate = false, enter = null } = {}) {
  // tabs (Day / Week / Month)
  $('tabs').style.setProperty('--i', String(RANGE_ORDER.indexOf(state.range)));
  for (const b of $('tabs').querySelectorAll('.seg-btn')) {
    b.setAttribute('aria-selected', String(b.dataset.range === state.range));
  }

  const pages = { home: $('home'), detail: $('detail'), settings: $('settings') };
  for (const [name, node] of Object.entries(pages)) node.hidden = name !== state.view;
  $('segWrap').hidden = state.view === 'settings';
  $('openSettings').style.visibility = state.view === 'settings' ? 'hidden' : 'visible';

  const page = pages[state.view];
  page.classList.toggle('animate', animate);
  if (enter) playEnter(page, enter);

  if (state.view === 'home') renderHome();
  else if (state.view === 'detail') renderDetail();
  else renderSettings();
}

function go(view) {
  const enter = DEPTH[view] > DEPTH[state.view] || (view === 'settings' && state.view === 'detail') ? 'fwd' : 'back';
  state.view = view;
  render({ animate: true, enter });
}

function openDetail(key) {
  state.site = key;
  limitFormSite = null;
  go('detail');
}

/* =====================================================================
   Events + start
   ===================================================================== */

// Asks the background for the latest numbers, then redraws only if something changed
async function refresh(force = false) {
  try { await chrome.runtime.sendMessage({ type: 'flush' }); } catch { /* background not ready */ }
  const data = await getData();
  const sig = JSON.stringify(data);
  if (!force && sig === state.sig) return;
  state.sig = sig;
  state.days = data.days;
  state.meta = data.meta;
  render();
}

$('tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn || btn.dataset.range === state.range) return;
  state.range = btn.dataset.range;
  render({ animate: true });
});

$('prev').addEventListener('click', () => shiftPeriod(-1));
$('next').addEventListener('click', () => shiftPeriod(1));

$('back').addEventListener('click', () => {
  state.site = null;
  go('home');
});

$('openSettings').addEventListener('click', () => {
  state.from = state.view;
  go('settings');
});

$('settingsBack').addEventListener('click', () => go(state.from === 'detail' && state.site ? 'detail' : 'home'));

$('langSelect').addEventListener('change', async (e) => {
  state.settings.lang = e.target.value;
  applyLang();
  render();
  await saveSettings();
});

$('themeSeg').addEventListener('click', async (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  state.settings.theme = btn.dataset.theme;
  applyTheme();
  render();
  await saveSettings();
});

$('ranksToggle').addEventListener('change', async (e) => {
  state.settings.ranks = e.target.checked;
  render();
  await saveSettings();
});

$('winToggle').addEventListener('change', async (e) => {
  state.settings.winNotify = e.target.checked;
  await saveSettings();
  showMessage('winMsg', '');
  if (!e.target.checked) return;
  // send a test right away so you can see whether Windows lets it through
  let ok = false;
  try { ok = (await chrome.runtime.sendMessage({ type: 'testNotify' }))?.ok === true; } catch { /* ignore */ }
  if (!ok) showMessage('winMsg', t('winBlocked'), true);
});

$('intervalSeg').addEventListener('click', async (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  state.settings.limitInterval = Number(btn.dataset.minutes);
  render();
  await saveSettings();
});

$('deleteSite').addEventListener('click', deleteCurrentSite);
$('limitSave').addEventListener('click', saveLimit);
$('limitClear').addEventListener('click', clearLimit);
for (const id of ['limitH', 'limitM']) {
  $(id).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveLimit();
  });
}

$('excludeAdd').addEventListener('click', addExcluded);
$('excludeInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addExcluded();
});

// Export / import happens on its own page (a popup closes when a file window opens)
$('openBackup').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('popup/backup.html') });
});

$('reset').addEventListener('click', async () => {
  if (!confirm(t('resetConfirm'))) return;
  try { await chrome.runtime.sendMessage({ type: 'reset' }); } catch { /* ignore */ }
  state.site = null;
  state.sel = dateKey();
  const data = await getData();
  state.sig = JSON.stringify(data);
  state.days = data.days;
  state.meta = data.meta;
  go('home');
});

// When an animation on a page ends, clean up its class
for (const id of ['home', 'detail', 'settings']) {
  const node = $(id);
  node.addEventListener('animationend', (e) => {
    if (e.target === node) node.classList.remove('in-fwd', 'in-back');
  });
}

async function init() {
  await loadSettings();
  applyTheme();
  applyLang();

  const data = await getData();
  state.sig = JSON.stringify(data);
  state.days = data.days;
  state.meta = data.meta;
  render();
  requestAnimationFrame(() => document.body.classList.add('ready'));

  refresh();
  setInterval(refresh, 15000);

  showUpdate();
}

// Shows a small banner when GitHub has a newer version
async function showUpdate() {
  try {
    const latest = await checkForUpdate();
    if (!latest) return;
    const banner = $('updateBanner');
    banner.href = latest.url;
    $('updateText').textContent = t('updateAvailable', { v: latest.version });
    banner.hidden = false;
    $('updateDot').hidden = false;
  } catch (e) { /* the update check must never break the popup */ }
}

/* ---------- Test mode (TEST_MODE in lib/config.js) ---------- */

function setupTestMode() {
  if (!TEST_MODE) return;
  $('testCard').hidden = false;
  $('testCard').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-test]');
    if (!btn) return;
    const action = btn.dataset.test;
    if (action === 'updateBanner') {
      $('updateBanner').href = 'https://github.com/Creeperucan/Pulsar/releases';
      $('updateText').textContent = t('updateAvailable', { v: '99.0.0' });
      $('updateBanner').hidden = false;
      $('updateDot').hidden = false;
      return showMessage('testMsg', 'Fake update banner shown.');
    }
    if (action === 'updateCheck') {
      try {
        const latest = await checkForUpdate(true);
        showMessage('testMsg', latest ? `Newer version found: ${latest.version}` : 'No newer version on GitHub.');
      } catch (err) { showMessage('testMsg', `Check failed: ${err.message}`, true); }
      return;
    }
    let res = null;
    try { res = await chrome.runtime.sendMessage({ type: 'test', action }); } catch { /* ignore */ }
    showMessage('testMsg', res?.ok === false ? 'Blocked or failed (see the service worker console).' : 'Done.', res?.ok === false);
  });
}

setupTestMode();
init();
