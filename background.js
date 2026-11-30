import { dateKey, parseDay, formatTime } from './lib/store.js';
import { siteKey, siteInfo } from './lib/sites.js';
import { t, units, setLang, resolveLang } from './lib/i18n.js';
import { isExcluded, matchesRule } from './lib/exclude.js';
import { showToast } from './lib/toast.js';
import { TEST_MODE } from './lib/config.js';
import { checkForUpdate, CHECK_EVERY } from './lib/update.js';

const MAX_GAP = 2 * 60 * 1000;   // ignore gaps longer than this (computer asleep, etc.)
const IDLE_SECONDS = 120;        // no mouse or keyboard for this long = you are away
const MAX_ICON_LENGTH = 12000;   // don't save huge icons
const MAX_META = 500;            // how many site logos to remember
const NOTIFY_MINUTES = [15, 30, 60];   // reminder intervals you can choose in Settings (default 30)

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

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SITE_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
const HOUR_MS = 3600000;

async function ensureMigrated() {
  const { days } = await chrome.storage.local.get('days');
  if (days) await migrate(days);
}

// Imports history from a backup file. For every hour the larger value is kept,
// so importing the same file twice never doubles the time. Excluded sites are skipped.
async function importHistory(days, icons) {
  await ensureMigrated();
  const { excluded = [], meta = {} } = await chrome.storage.local.get(['excluded', 'meta']);
  const lastDay = dateKey(new Date(Date.now() + 86400000));

  const incoming = {};  // "days:2026-11" -> { day: { site: [24] } }
  const dayCount = new Set();
  for (const [day, sites] of Object.entries(days || {})) {
    if (!DAY_RE.test(day) || dateKey(parseDay(day)) !== day || day > lastDay) continue;
    if (!sites || typeof sites !== 'object') continue;
    for (const [rawSite, arr] of Object.entries(sites)) {
      const site = String(rawSite).toLowerCase();
      if (!SITE_RE.test(site) || isExcluded(excluded, site) || !Array.isArray(arr)) continue;
      const hours = Array.from({ length: 24 }, (_, h) => Math.min(HOUR_MS, Math.max(0, Math.round(Number(arr[h]) || 0))));
      if (!hours.some((v) => v > 0)) continue;
      ((incoming[storeKey(day)] ??= {})[day] ??= {})[site] = hours;
      dayCount.add(day);
    }
  }

  const existing = await chrome.storage.local.get(Object.keys(incoming));
  for (const [key, month] of Object.entries(incoming)) {
    const target = existing[key] || {};
    for (const [day, sites] of Object.entries(month)) {
      target[day] ??= {};
      for (const [site, hours] of Object.entries(sites)) {
        const cur = target[day][site];
        target[day][site] = cur ? hours.map((v, h) => Math.max(v, cur[h] || 0)) : hours;
      }
    }
    existing[key] = target;
  }
  await chrome.storage.local.set(existing);

  // logos that came with the file (only for sites we do not have a logo for yet)
  for (const [site, icon] of Object.entries(icons || {})) {
    if (!meta[site]) updateMeta(meta, site.toLowerCase(), icon);
  }
  capMeta(meta);
  await chrome.storage.local.set({ meta });

  return { days: dayCount.size };
}

// Deletes the saved time of every site covered by a rule (used when a site is excluded)
async function purgeSites(rule, exact = false) {
  const hit = (name) => (exact ? name === rule : matchesRule(name, rule));
  await ensureMigrated();
  const all = await chrome.storage.local.get(null);
  const changed = {};
  const empty = [];
  for (const [key, month] of Object.entries(all)) {
    if (!key.startsWith('days:')) continue;
    let touched = false;
    for (const [day, sites] of Object.entries(month)) {
      for (const site of Object.keys(sites)) {
        if (hit(site)) { delete sites[site]; touched = true; }
      }
      if (!Object.keys(sites).length) delete month[day];
    }
    if (!touched) continue;
    if (Object.keys(month).length) changed[key] = month;
    else empty.push(key);
  }
  if (empty.length) await chrome.storage.local.remove(empty);

  const meta = all.meta || {};
  for (const site of Object.keys(meta)) if (hit(site)) delete meta[site];
  await chrome.storage.local.set({ ...changed, meta });
}

// Removes ONE site (exactly this address, not its subdomains) with all its data
async function deleteSite(site) {
  await purgeSites(site, true);
  const { limits = {}, notified = {}, current } = await chrome.storage.local.get(['limits', 'notified', 'current']);
  delete limits[site];
  delete notified[site];
  const update = { limits, notified };
  if (current?.keys) {
    const keys = current.keys.filter((k) => k !== site);
    update.current = keys.length ? { ...current, keys } : null;
  }
  await chrome.storage.local.set(update);
}

// Shows the "time limit exceeded" card inside the page you are on (in the language chosen in Settings).
// If "Windows notifications" is turned on in Settings, a system notification is sent as well.
async function notifyLimit(site, used, limit, settings) {
  setLang(resolveLang(settings?.lang));
  const u = units();
  const time = formatTime(used, u);
  const max = formatTime(limit, u);
  const name = siteInfo(site).name;

  try {
    const siteTabs = (await chrome.tabs.query({})).filter((tab) => tab.url && siteKey(tab.url) === site);
    const icon = siteTabs.find((tab) => tab.favIconUrl)?.favIconUrl || '';
    // the card goes to the tab you are looking at right now (even if it is another site), then to the site's own tabs
    const here = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
    const targets = [...here, ...siteTabs.filter((tab) => tab.active), ...siteTabs]
      .filter((tab, i, all) => tab.id !== undefined && all.findIndex((x) => x.id === tab.id) === i);
    for (const tab of targets) {
      try {
        const [res] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: showToast,
          args: [{
            site: name,
            icon,
            title: t('notifyTitle'),
            text: t('toastText', { time, limit: max }),
            dismiss: t('toastDismiss'),
          }],
        });
        if (res?.result === true) break;
      } catch { /* this tab can't show it, try the next one */ }
    }
  } catch (e) {
    console.error(e);
  }

  // the Windows notification is optional (Settings, off by default)
  if (settings?.winNotify !== true) return;
  await systemNotify(`limit:${site}:${Date.now()}`, t('notifyTitle'), t('notifyBody', { site: name, time, limit: max }));
}

// A normal system (Windows) notification. Returns false when Windows or Chrome is blocking it.
async function systemNotify(id, title, message) {
  try {
    const level = await chrome.notifications.getPermissionLevel();
    await chrome.notifications.clear(id); // so it pops up again instead of silently updating
    await new Promise((resolve, reject) => {
      chrome.notifications.create(id, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/icon128.png'),
        title,
        message,
        priority: 2,
        requireInteraction: false,
      }, () => (chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve()));
    });
    return level === 'granted';
  } catch (e) {
    console.error('Pulsar: system notification failed', e);
    return false;
  }
}

// Wakes the worker right when a limit is reached (the 30 second heartbeat alone could be up to 30 seconds late)
let limitTimer;
function scheduleLimitCheck(ms) {
  clearTimeout(limitTimer);
  if (!Number.isFinite(ms)) { chrome.alarms.clear('limit'); return; }
  const delay = Math.max(ms, 0) + 500; // a little extra so the saved time has really reached the limit
  chrome.alarms.create('limit', { when: Date.now() + delay });
  if (delay <= 30000) limitTimer = setTimeout(schedule, delay); // exact timing while the worker is awake
}

// For every site in use that has a daily limit: once today's time reaches the limit, notify,
// then notify again at the chosen interval (15 / 30 / 60 minutes) for as long as the site is still being used.
async function checkLimits(inUse, now, stored) {
  const limits = stored.limits || {};
  const notified = stored.notified || {};
  const today = dateKey(new Date(now));
  const minutes = NOTIFY_MINUTES.includes(stored.settings?.limitInterval) ? stored.settings.limitInterval : 30;
  const every = minutes * 60 * 1000;

  // drop reminders from earlier days
  let changed = false;
  for (const [site, n] of Object.entries(notified)) {
    if (n.day !== today) { delete notified[site]; changed = true; }
  }

  let wait = Infinity; // ms until the next moment something has to be shown
  const due = [...inUse.keys()].filter((site) => limits[site] > 0);
  if (due.length) {
    const sk = storeKey(today);
    const month = (await chrome.storage.local.get(sk))[sk] || {};
    const day = month[today] || {};
    for (const site of due) {
      const used = (day[site] || []).reduce((a, b) => a + b, 0);
      if (used < limits[site]) { wait = Math.min(wait, limits[site] - used); continue; }
      // a reminder was already sent for THIS limit: wait for the interval. A changed limit (you extended
      // the time) is a new limit, so it gets its own notification the moment it is reached.
      const last = notified[site];
      if (last && last.limit === limits[site] && now - last.at < every) { wait = Math.min(wait, every - (now - last.at)); continue; }
      await notifyLimit(site, used, limits[site], stored.settings);
      notified[site] = { day: today, at: now, limit: limits[site] };
      wait = Math.min(wait, every);
      changed = true;
    }
  }
  scheduleLimitCheck(wait);
  if (changed) await chrome.storage.local.set({ notified });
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
function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

async function getInUse(excluded) {
  const found = new Map();
  const add = (tab) => {
    const key = tab?.url ? siteKey(tab.url) : null;
    if (!key || isExcluded(excluded, hostOf(tab.url), key)) return; // excluded sites are never counted
    if (!found.get(key)) found.set(key, tab.favIconUrl || null);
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
  const stored = await chrome.storage.local.get(['current', 'meta', 'days', 'excluded', 'limits', 'notified', 'settings']);
  if (stored.days) await migrate(stored.days);

  const meta = stored.meta || {};
  const excluded = stored.excluded || [];
  const current = stored.current;
  const toWrite = {};

  const before = (current?.keys || (current?.key ? [current.key] : [])).filter((k) => !isExcluded(excluded, k));
  if (before.length && now > current.last && now - current.last <= MAX_GAP) {
    const needed = [...new Set([storeKey(dateKey(new Date(current.last))), storeKey(dateKey(new Date(now)))])];
    const buckets = await chrome.storage.local.get(needed);
    for (const key of before) addTime(buckets, key, current.last, now);
    for (const k of needed) if (buckets[k]) toWrite[k] = buckets[k];
  }

  const inUse = await getInUse(excluded);
  for (const [key, icon] of inUse) updateMeta(meta, key, icon);
  capMeta(meta);

  await chrome.storage.local.set({
    ...toWrite,
    meta,
    current: inUse.size ? { keys: [...inUse.keys()], last: now } : null,
  });

  await checkLimits(inUse, now, stored);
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

// Look for a new version when the browser starts and then every 5 minutes (the popup shows the saved answer)
const checkUpdate = () => checkForUpdate(true).catch(() => {});
chrome.runtime.onStartup.addListener(checkUpdate);
chrome.runtime.onInstalled.addListener(checkUpdate);
chrome.alarms.get('update').then((alarm) => {
  if (!alarm) chrome.alarms.create('update', { periodInMinutes: CHECK_EVERY / 60000 });
});

// A heartbeat every 30 seconds keeps the timer accurate
chrome.idle.setDetectionInterval(IDLE_SECONDS);
chrome.alarms.get('tick').then((alarm) => {
  if (!alarm) chrome.alarms.create('tick', { periodInMinutes: 0.5 });
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'tick' || alarm.name === 'limit') schedule();
  if (alarm.name === 'update') checkUpdate();
});

// Messages from the popup
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'test') {
    if (!TEST_MODE) return false; // test buttons only work when TEST_MODE is turned on in lib/config.js
    (async () => {
      const { settings } = await chrome.storage.local.get('settings');
      const hour = 3600000;
      if (msg.action === 'limitCard') { await notifyLimit('youtube.com', hour + 5 * 60000, hour, { ...settings, winNotify: false }); return true; }
      if (msg.action === 'limitBoth') { await notifyLimit('youtube.com', hour + 5 * 60000, hour, settings); return true; }
      if (msg.action === 'clearNotified') { await chrome.storage.local.set({ notified: {} }); return true; }
      if (msg.action === 'windows') {
        setLang(resolveLang(settings?.lang));
        const u = units();
        return systemNotify(`test:${Date.now()}`, t('notifyTitle'), t('notifyBody', { site: 'YouTube', time: formatTime(hour + 5 * 60000, u), limit: formatTime(hour, u) }));
      }
      return false;
    })().then((ok) => sendResponse({ ok })).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg?.type === 'testNotify') {
    (async () => {
      setLang(resolveLang((await chrome.storage.local.get('settings')).settings?.lang));
      return systemNotify('pulsar:test', 'Pulsar', t('winTest'));
    })().then((ok) => sendResponse({ ok })).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg?.type === 'flush') {
    schedule().then(() => sendResponse(true));
    return true;
  }
  if (msg?.type === 'import') {
    queue = queue
      .then(() => importHistory(msg.days, msg.icons))
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((e) => { console.error(e); sendResponse({ ok: false }); });
    return true;
  }
  if (msg?.type === 'deleteSite') {
    queue = queue
      .then(() => deleteSite(msg.site))
      .then(() => sendResponse({ ok: true }))
      .catch((e) => { console.error(e); sendResponse({ ok: false }); });
    return true;
  }
  if (msg?.type === 'purge') {
    queue = queue
      .then(() => purgeSites(msg.rule))
      .then(() => sendResponse({ ok: true }))
      .catch((e) => { console.error(e); sendResponse({ ok: false }); });
    return true;
  }
  if (msg?.type === 'reset') {
    queue = queue
      .then(async () => {
        const all = await chrome.storage.local.get(null);
        await chrome.storage.local.remove(Object.keys(all).filter((k) => k === 'days' || k.startsWith('days:')));
        await chrome.storage.local.set({ meta: {}, current: null, notified: {} });
      })
      .then(() => tick())
      .catch(console.error)
      .then(() => sendResponse(true));
    return true;
  }
});
