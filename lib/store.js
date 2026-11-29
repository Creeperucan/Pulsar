// Saved data (chrome.storage.local):
//   "days:2026-11" = { "2026-11-29": { "youtube.com": [ms for hour 0, ms for hour 1, ... hour 23] } }
//                    (one key per month, so only the current month is rewritten while tracking)
//   meta           = { "youtube.com": { icon: "https://.../favicon.ico" } }
//   settings       = { lang: "auto", theme: "system" }
export const MIN_MS = 60 * 1000; // a site is only shown after 1 minute

export function dateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
}

// Weeks start on Monday
export function startOfWeek(date) {
  return addDays(date, -((date.getDay() + 6) % 7));
}

// The 7 date keys (Mon-Sun) of the week that contains `key`
export function weekKeys(key) {
  const start = startOfWeek(parseDay(key));
  return Array.from({ length: 7 }, (_, i) => dateKey(addDays(start, i)));
}

// All date keys of the month that contains `key`
export function monthKeys(key) {
  const d = parseDay(key);
  const count = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return Array.from({ length: count }, (_, i) => dateKey(new Date(d.getFullYear(), d.getMonth(), i + 1)));
}

// Reads every month and joins them into one { "2026-11-29": {...} } object
export async function getData() {
  const all = await chrome.storage.local.get(null);
  const days = { ...(all.days || {}) }; // older versions saved everything under "days"
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith('days:')) Object.assign(days, v);
  }
  return { days, meta: all.meta || {} };
}

const EN_UNITS = { h: 'h', m: 'm', s: 's', sep: ' ' };

// 3725000 -> "1h 2m", 125000 -> "2m", 42000 -> "42s"
export function formatTime(ms, u = EN_UNITS) {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}${u.h}${u.sep}${m}${u.m}`;
  if (m > 0) return `${m}${u.m}`;
  return `${s}${u.s}`;
}
