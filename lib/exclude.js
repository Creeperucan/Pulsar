// Excluded sites: addresses that are never counted (banking sites, etc.)
// A rule like "bank.com" also covers every subdomain (online.bank.com).
// A rule like "music.youtube.com" covers only that part of the site.

// "https://www.Bank.com/login?x=1" -> "bank.com". Returns null when it is not a site address.
export function normalizeSite(input) {
  let raw = String(input || '').trim().toLowerCase();
  if (!raw) return null;
  raw = raw.replace(/^\*\./, '');
  try {
    const url = /^[a-z][a-z0-9+.-]*:\/\//.test(raw) ? raw : `https://${raw}`;
    const host = new URL(url).hostname.replace(/^www\./, '').replace(/\.$/, '');
    if (!/^[a-z0-9.-]+$/.test(host)) return null;
    return host.includes('.') || host === 'localhost' ? host : null;
  } catch {
    return null;
  }
}

export function matchesRule(host, rule) {
  return host === rule || host.endsWith(`.${rule}`);
}

// True when any of the names (the page address, the saved site key ...) is covered by a rule
export function isExcluded(rules, ...names) {
  return names.some((name) => name && rules.some((rule) => matchesRule(name, rule)));
}
