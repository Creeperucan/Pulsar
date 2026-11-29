// Popular apps: [display name, brand color, domain, ...more domains]
//
// How domains match (this checks the beginning of the address too):
//   "youtube.com"     matches ONLY youtube.com   (music.youtube.com is a different site)
//   "*.reddit.com"    matches reddit.com AND every subdomain (old.reddit.com, np.reddit.com ...)
// The first domain is the key the time is saved under.
// Sites that are not listed are saved by their full address (blog.example.com != example.com).
const APPS = [
  // YouTube family (each part is its own site)
  ['YouTube', '#ff0033', 'youtube.com', 'youtu.be', 'youtube-nocookie.com'],
  ['YouTube Music', '#ff4e45', 'music.youtube.com'],
  ['YouTube Studio', '#ff0033', 'studio.youtube.com'],
  ['YouTube TV', '#ff0033', 'tv.youtube.com'],
  ['YouTube Kids', '#ff6a00', 'youtubekids.com'],

  // Google family (each part is its own site)
  ['Google', '#4285f4', 'google.com'],
  ['Google Gemini', '#8e75f0', 'gemini.google.com'],
  ['Google AI Studio', '#4285f4', 'aistudio.google.com'],
  ['NotebookLM', '#1a73e8', 'notebooklm.google.com'],
  ['Gmail', '#ea4335', 'mail.google.com'],
  ['Google Docs', '#4285f4', 'docs.google.com'],
  ['Google Drive', '#1fa463', 'drive.google.com'],
  ['Google Meet', '#00897b', 'meet.google.com'],
  ['Google Calendar', '#4285f4', 'calendar.google.com'],
  ['Google Maps', '#34a853', 'maps.google.com'],
  ['Google Translate', '#4285f4', 'translate.google.com'],
  ['Google News', '#4285f4', 'news.google.com'],
  ['Google Photos', '#fbbc04', 'photos.google.com'],
  ['Google Play', '#01875f', 'play.google.com'],
  ['Google Keep', '#fbbc04', 'keep.google.com'],
  ['Google Scholar', '#4285f4', 'scholar.google.com'],
  ['Google Classroom', '#0f9d58', 'classroom.google.com'],
  ['Google Sites', '#4285f4', 'sites.google.com'],
  ['Google Colab', '#f9ab00', 'colab.research.google.com'],
  ['Google Cloud', '#4285f4', 'console.cloud.google.com', 'cloud.google.com'],
  ['Google Account', '#4285f4', 'accounts.google.com', 'myaccount.google.com'],

  // Microsoft
  ['Bing', '#008373', 'bing.com'],
  ['Outlook', '#0078d4', 'outlook.live.com', 'outlook.office.com', 'outlook.office365.com', 'outlook.com'],
  ['Microsoft Teams', '#6264a7', 'teams.microsoft.com', 'teams.live.com'],

  // Social + messaging
  ['Instagram', '#e1306c', '*.instagram.com'],
  ['X (Twitter)', '#111111', '*.x.com', '*.twitter.com', 't.co'],
  ['Facebook', '#1877f2', '*.facebook.com', 'fb.com', '*.messenger.com'],
  ['Threads', '#101010', '*.threads.net', '*.threads.com'],
  ['TikTok', '#161823', '*.tiktok.com'],
  ['Reddit', '#ff4500', '*.reddit.com', 'redd.it'],
  ['LinkedIn', '#0a66c2', '*.linkedin.com'],
  ['Pinterest', '#e60023', '*.pinterest.com'],
  ['Snapchat', '#fffc00', '*.snapchat.com'],
  ['Discord', '#5865f2', '*.discord.com', 'discord.gg'],
  ['WhatsApp', '#25d366', '*.whatsapp.com'],
  ['Telegram', '#229ed9', '*.telegram.org', 't.me'],
  ['Bluesky', '#1185fe', 'bsky.app'],
  ['Twitch', '#9146ff', '*.twitch.tv'],
  ['Quora', '#b92b27', '*.quora.com'],
  ['Medium', '#111111', '*.medium.com'],

  // Entertainment + shopping
  ['Netflix', '#e50914', '*.netflix.com'],
  ['Spotify', '#1db954', '*.spotify.com'],
  ['Amazon', '#ff9900', '*.amazon.com'],
  ['eBay', '#e53238', '*.ebay.com'],
  ['Etsy', '#f1641e', '*.etsy.com'],

  // Work + AI + reference
  ['Wikipedia', '#636466', '*.wikipedia.org'],
  ['GitHub', '#24292f', '*.github.com'],
  ['Stack Overflow', '#f48024', '*.stackoverflow.com'],
  ['ChatGPT', '#10a37f', 'chatgpt.com', 'chat.openai.com'],
  ['Claude', '#d97757', 'claude.ai'],
  ['Perplexity', '#20808d', '*.perplexity.ai'],
  ['Zoom', '#2d8cff', '*.zoom.us'],
  ['Slack', '#4a154b', '*.slack.com'],
  ['Notion', '#111111', '*.notion.so'],
  ['Figma', '#a259ff', '*.figma.com'],
  ['Canva', '#00c4cc', '*.canva.com'],
];

const EXACT = new Map(); // "music.youtube.com" -> app
const WILD = new Map();  // "reddit.com" -> app (also matches its subdomains)
for (const [name, color, ...domains] of APPS) {
  const app = { name, color, key: domains[0].replace(/^\*\./, '') };
  for (const d of domains) {
    if (d.startsWith('*.')) {
      WILD.set(d.slice(2), app);
      EXACT.set(d.slice(2), app);
    } else {
      EXACT.set(d, app);
    }
  }
}

// Colors for sites that are not in the list above
const PALETTE = ['#0fadc6', '#3b82f6', '#8b5cf6', '#14b8a6', '#f59e0b', '#ef4444', '#10b981', '#6366f1', '#ec4899', '#0ea5e9'];
function hashColor(key) {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

// Dark or white text, whichever is easier to read on this color
export function readableText(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.62 ? '#18212b' : '#ffffff';
}

// "www.example.com" -> "example.com"
function cleanHost(host) {
  host = host.toLowerCase();
  const stripped = host.replace(/^(www|m|mobile)\./, '');
  return stripped.includes('.') ? stripped : host;
}

// The full address is checked first, then parent domains for "*." entries only
function findApp(host) {
  const exact = EXACT.get(host);
  if (exact) return exact;
  const parts = host.split('.');
  for (let i = 1; i < parts.length - 1; i++) {
    const hit = WILD.get(parts.slice(i).join('.'));
    if (hit) return hit;
  }
  return null;
}

// Turns a page URL into the key we store time under. Returns null for non-web pages.
export function siteKey(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = cleanHost(u.hostname);
  if (!host) return null;
  const app = findApp(host);
  return app ? app.key : host;
}

// What we show: the app's common name, or the web address.
export function siteInfo(key) {
  const app = EXACT.get(key);
  return app ? { key, name: app.name, color: app.color } : { key, name: key, color: hashColor(key) };
}
