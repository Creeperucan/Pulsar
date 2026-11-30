// Checks GitHub for a newer version. background.js runs it when the browser starts and every 5 minutes; it never breaks the popup.
// Repo: https://github.com/Creeperucan/Pulsar  (it looks at the latest release, then at the tags)

export const REPO = 'Creeperucan/Pulsar';
export const REPO_URL = `https://github.com/${REPO}`;

export const CHECK_EVERY = 5 * 60000;
const CACHE_KEY = 'updateCheck';

// "v1.2.3" -> [1, 2, 3]
const parse = (v) => String(v).replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);

export function isNewer(latest, current) {
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  return res.json();
}

async function fetchLatest() {
  try {
    const r = await getJson(`https://api.github.com/repos/${REPO}/releases/latest`);
    if (r.tag_name) return { version: r.tag_name.replace(/^v/i, ''), url: r.html_url || `${REPO_URL}/releases` };
  } catch (e) { /* no release yet: try the tags */ }

  const tags = await getJson(`https://api.github.com/repos/${REPO}/tags?per_page=30`);
  let best = null;
  for (const { name } of tags) {
    if (!/^v?\d+(\.\d+)*$/i.test(name)) continue;
    if (!best || isNewer(name, best)) best = name;
  }
  return best ? { version: best.replace(/^v/i, ''), url: `${REPO_URL}/releases/tag/${best}` } : null;
}

// Returns { version, url } when a newer version exists, otherwise null.
export async function checkForUpdate(force = false) {
  const current = chrome.runtime.getManifest().version;
  let cache = (await chrome.storage.local.get(CACHE_KEY))[CACHE_KEY];

  if (force || !cache || Date.now() - cache.at > CHECK_EVERY) {
    try {
      cache = { at: Date.now(), latest: await fetchLatest() };
    } catch (e) {
      // offline or rate limited: keep the old answer, try again later
      cache = { at: Date.now() - CHECK_EVERY + 15 * 60000, latest: cache?.latest || null };
    }
    await chrome.storage.local.set({ [CACHE_KEY]: cache });
  }

  return cache.latest && isNewer(cache.latest.version, current) ? cache.latest : null;
}
