// Export and import of the history.
//
// JSON: { app, format, version, exportedAt, days: { "2026-11-29": { "youtube.com": [24 hours in ms] } }, icons }
// CSV : date,hour,site,name,minutes,milliseconds   (one row per site and hour)
//
// Importing keeps the larger value for each hour (done in background.js), so the same file
// can be imported twice without doubling the time.

import { siteInfo } from './sites.js';

export function countHistory(days) {
  const sites = new Set();
  for (const day of Object.values(days)) for (const site of Object.keys(day)) sites.add(site);
  return { days: Object.keys(days).length, sites: sites.size };
}

export function buildJson(days, meta, version) {
  const icons = {};
  for (const [site, m] of Object.entries(meta || {})) {
    if (typeof m?.icon === 'string' && m.icon.startsWith('http')) icons[site] = m.icon;
  }
  return JSON.stringify({ app: 'Pulsar', format: 1, version, exportedAt: new Date().toISOString(), days, icons });
}

const csvCell = (v) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

export function buildCsv(days) {
  const lines = ['date,hour,site,name,minutes,milliseconds'];
  for (const date of Object.keys(days).sort()) {
    for (const site of Object.keys(days[date]).sort()) {
      const name = siteInfo(site).name;
      days[date][site].forEach((ms, hour) => {
        if (ms > 0) lines.push([date, hour, csvCell(site), csvCell(name), (ms / 60000).toFixed(2), Math.round(ms)].join(','));
      });
    }
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function parseCsv(text, delimiter) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// "12,5" (decimal comma from Excel in some languages) -> 12.5
const num = (v) => Number(String(v ?? '').trim().replace(',', '.'));

function daysFromCsv(text) {
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delimiter = firstLine.includes(',') ? ',' : firstLine.includes(';') ? ';' : ',';
  const rows = parseCsv(text, delimiter);
  const head = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  const col = (name) => head.indexOf(name);
  const [iDate, iHour, iSite, iMs, iMin] = ['date', 'hour', 'site', 'milliseconds', 'minutes'].map(col);
  if (iDate < 0 || iHour < 0 || iSite < 0 || (iMs < 0 && iMin < 0)) throw new Error('bad csv');

  const days = {};
  for (const r of rows) {
    const date = (r[iDate] || '').trim();
    const site = (r[iSite] || '').trim().toLowerCase();
    const hour = num(r[iHour]);
    let ms = iMs >= 0 ? num(r[iMs]) : NaN;
    if (!Number.isFinite(ms) && iMin >= 0) ms = num(r[iMin]) * 60000;
    if (!date || !site || !Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isFinite(ms) || ms <= 0) continue;
    const arr = ((days[date] ??= {})[site] ??= new Array(24).fill(0));
    arr[hour] += ms;
  }
  return days;
}

// Reads a file made by buildJson or buildCsv. Returns { days, icons }. Throws when it is not one of them.
export function parseImport(text) {
  const clean = String(text).replace(/^\uFEFF/, '').trim();
  if (!clean) throw new Error('empty');
  if (clean[0] === '{') {
    const data = JSON.parse(clean);
    if (!data || typeof data.days !== 'object' || data.days === null) throw new Error('bad json');
    return { days: data.days, icons: data.icons && typeof data.icons === 'object' ? data.icons : {} };
  }
  return { days: daysFromCsv(clean), icons: {} };
}
