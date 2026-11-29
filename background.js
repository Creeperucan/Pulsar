import { dateKey } from './lib/store.js';
import { siteKey } from './lib/sites.js';

const MAX_GAP = 2 * 60 * 1000;   // ignore gaps longer than this (computer asleep, etc.)
const IDLE_SECONDS = 120;        // no mouse or keyboard for this long = you are away
const MAX_ICON_LENGTH = 12000;   // don't save huge icons
const MAX_META = 500;            // how many site logos to remember

// Everything runs one after another so saved data never gets mixed up.
let queue = Promise.resolve();
function schedule() {
  queue = queue.then(tick).catch(console.error);
  return queue;
}

// "2026-11-29" -> "days:2026-11" (all history is kept, one storage key per month)
const storeKey = (day) => `days:${day.slice(0, 7)}`;

// Adds time to the right day and hour (splits time that crosses an hour or midnight).
function addTime(buckets, key, start, end) {
  let t = start;
  while (t < end) {
    const d = new Date(t);
    let next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
    if (next <= t) next = t + 3600000;
    const segEnd = Math.min(end, next);
    const day = dateKey(d);
    const month = (buckets[storeKey(day)] ??= {});
    month[day] ??= {};
    month[day][key] ??= new Array(24).fill(0);
    month[day][key][d.getHours()] += Math.round(segEnd - t);
    t = segEnd;
  }
}

// Older versions kept every day under one "days" key. Split it into months once.
async function migrate(legacy) {
  const buckets = {};
  for (const [day, sites] of Object.entries(legacy)) {
    (buckets[storeKey(day)] ??= {})[day] = sites;
  }
  const existing = await chrome.storage.local.get(Object.keys(buckets));
  for (const [k, v] of Object.entries(buckets)) buckets[k] = { ...v, ...(existing[k] || {}) };
  await chrome.storage.local.set(buckets);
  await chrome.storage.local.remove('days');
}

// Remember each site's logo so the popup can show it
function updateMeta(meta, key, icon) {
  if (!icon || icon.length > MAX_ICON_LENGTH) return;
  if (!icon.startsWith('http') && !icon.startsWith('data:image')) return;
  if (meta[key]?.icon === icon) return;
  meta[key] = { icon };
}

// Keep the logo list from growing forever (oldest saved go first)
function capMeta(meta) {
  const keys = Object.keys(meta);
  if (keys.length <= MAX_META) return;
  for (const key of keys.slice(0, keys.length - MAX_META + 100)) delete meta[key];
}

// Which sites are being used right now? Returns Map(siteKey -> logo url)
async function getInUse() {
  const found = new Map();
  const add = (tab) => {
    const key = tab?.url ? siteKey(tab.url) : null;
    if (key && !found.get(key)) found.set(key, tab.favIconUrl || null);
  };

  // 1. The tab you are looking at (browser in front and you are not away)
  const state = await chrome.idle.queryState(IDLE_SECONDS);
  if (state === 'active') {
    const win = await chrome.windows.getLastFocused({ populate: true }).catch(() => null);
    if (win?.focused) add(win.tabs?.find((t) => t.active));
  }

  // 2. Tabs in the background that are playing sound (video, music, calls)
  const audible = await chrome.tabs.query({ audible: true });
  audible.forEach(add);

  return found;
}

// Saves the time since the last check, then looks at what is in use now.
async function tick() {
  const now = Date.now();
  const stored = await chrome.storage.local.get(['current', 'meta', 'days']);
  if (stored.days) await migrate(stored.days);

  const meta = stored.meta || {};
  const current = stored.current;
  const toWrite = {};

  const before = current?.keys || (current?.key ? [current.key] : []);
  if (before.length && now > current.last && now - current.last <= MAX_GAP) {
    const needed = [...new Set([storeKey(dateKey(new Date(current.last))), storeKey(dateKey(new Date(now)))])];
    const buckets = await chrome.storage.local.get(needed);
    for (const key of before) addTime(buckets, key, current.last, now);
    for (const k of needed) if (buckets[k]) toWrite[k] = buckets[k];
  }

  const inUse = await getInUse();
  for (const [key, icon] of inUse) updateMeta(meta, key, icon);
  capMeta(meta);

  await chrome.storage.local.set({
    ...toWrite,
    meta,
    current: inUse.size ? { keys: [...inUse.keys()], last: now } : null,
  });
}

// Events that mean "what is in use may have changed"
chrome.tabs.onActivated.addListener(schedule);
chrome.tabs.onRemoved.addListener(schedule);
chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.audible !== undefined || tab.active || tab.audible) schedule();
});
chrome.windows.onFocusChanged.addListener(schedule);
chrome.idle.onStateChanged.addListener(schedule);
chrome.runtime.onStartup.addListener(schedule);
chrome.runtime.onInstalled.addListener(schedule);

// A heartbeat every 30 seconds keeps the timer accurate
chrome.idle.setDetectionInterval(IDLE_SECONDS);
chrome.alarms.get('tick').then((alarm) => {
  if (!alarm) chrome.alarms.create('tick', { periodInMinutes: 0.5 });
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'tick') schedule();
});

// Messages from the popup
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'flush') {
    schedule().then(() => sendResponse(true));
    return true;
  }
  if (msg?.type === 'reset') {
    queue = queue
      .then(async () => {
        const all = await chrome.storage.local.get(null);
        await chrome.storage.local.remove(Object.keys(all).filter((k) => k === 'days' || k.startsWith('days:')));
        await chrome.storage.local.set({ meta: {}, current: null });
      })
      .then(() => tick())
      .catch(console.error)
      .then(() => sendResponse(true));
    return true;
  }
});
