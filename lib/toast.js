// The in-page notification card. It is injected into the tab by background.js, so this function
// must stay self-contained (no imports, no outside variables) — Chrome copies it into the page as-is.
export function showToast(o) {
  try { return build(o); } catch (e) { return false; }
  function build(o) {
  const ID = 'pulsar-limit-toast';
  document.getElementById(ID)?.remove(); // replace an older card instead of stacking

  const host = document.createElement('div');
  host.id = ID;
  const root = host.attachShadow({ mode: 'closed' });

  const css = `
    :host { all: initial; }
    .wrap { position: fixed; top: 16px; right: 16px; z-index: 2147483647; width: 270px; max-width: calc(100vw - 32px);
      font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #e7eef3;
      animation: in .28s cubic-bezier(.2,.8,.2,1) both; }
    .wrap.out { animation: out .2s ease-in both; }
    .card { box-sizing: border-box; padding: 10px 12px 12px; border-radius: 12px; background: #131a24;
      border: 1px solid #26323f; box-shadow: 0 8px 24px rgba(0,0,0,.4); }
    .top { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
    .logo { width: 20px; height: 20px; border-radius: 6px; display: grid; place-items: center;
      background: rgba(44,198,220,.14); border: 1px solid rgba(44,198,220,.35); color: #2cc6dc; }
    .logo svg { width: 12px; height: 12px; }
    .name { flex: 1; font-weight: 600; font-size: 12px; color: #9fb0bd; }
    .x { all: unset; cursor: pointer; width: 20px; height: 20px; display: grid; place-items: center;
      border-radius: 6px; color: #8c9eac; font-size: 16px; line-height: 1; }
    .x:hover { background: #1d2833; color: #e7eef3; }
    .title { margin: 0 0 6px; font-size: 14px; font-weight: 700; color: #f3f7fa; }
    .chip { display: inline-flex; align-items: center; gap: 7px; max-width: 100%; box-sizing: border-box;
      padding: 2px 9px 2px 6px; border-radius: 999px; background: rgba(44,198,220,.12);
      border: 1px solid rgba(44,198,220,.35); color: #5fdcec; font: 600 11.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .chip img, .chip svg { width: 12px; height: 12px; border-radius: 4px; flex: none; }
    .chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .text { margin: 6px 0 0; font-size: 12.5px; color: #b4c2cc; }
    .x:focus-visible { outline: 2px solid #5fdcec; outline-offset: 2px; }
    @keyframes in { from { opacity: 0; transform: translateY(-10px) scale(.97); } to { opacity: 1; transform: none; } }
    @keyframes out { to { opacity: 0; transform: translateY(-8px) scale(.97); } }
    @media (prefers-reduced-motion: reduce) { .wrap, .wrap.out { animation: none; } }
  `;
  try {
    const sheet = new CSSStyleSheet(); // constructed sheets are not blocked by a site's CSP
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = css;
    root.appendChild(style);
  }

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const NS = 'http://www.w3.org/2000/svg';
  // built node by node: innerHTML is blocked on sites that enforce Trusted Types (YouTube, Google, ...)
  const svg = (shapes) => {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '2');
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
    for (const [tag, attrs] of shapes) {
      const n = document.createElementNS(NS, tag);
      for (const k in attrs) n.setAttribute(k, attrs[k]);
      s.appendChild(n);
    }
    return s;
  };
  const globe = () => svg([['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18' }]]);

  const wrap = el('div', 'wrap');
  wrap.setAttribute('role', 'alert');
  const card = el('div', 'card');

  const top = el('div', 'top');
  const logo = el('div', 'logo');
  logo.appendChild(svg([['circle', { cx: 12, cy: 12, r: 3.2 }], ['path', { d: 'M5 19l4.5-4.5M14.5 9.5L19 5' }]]));
  const close = el('button', 'x', '×');
  close.setAttribute('aria-label', o.dismiss);
  top.append(logo, el('div', 'name', 'Pulsar'), close);

  const chip = el('div', 'chip');
  if (o.icon && /^(https?:|data:image)/.test(o.icon)) {
    const img = new Image();
    img.alt = '';
    img.onerror = () => img.replaceWith(globe());
    img.src = o.icon;
    chip.appendChild(img);
  } else {
    chip.appendChild(globe());
  }
  chip.appendChild(el('span', '', o.site));

  card.append(top, el('p', 'title', o.title), chip, el('p', 'text', o.text));
  wrap.appendChild(card);
  root.appendChild(wrap);

  let timer;
  const remove = () => {
    clearTimeout(timer);
    wrap.classList.add('out');
    setTimeout(() => host.remove(), 220);
  };
  const arm = () => { clearTimeout(timer); timer = setTimeout(remove, 15000); };
  close.addEventListener('click', remove);
  wrap.addEventListener('mouseenter', () => clearTimeout(timer)); // stay while you read it
  wrap.addEventListener('mouseleave', arm);

  (document.body || document.documentElement).appendChild(host);
  arm();
  return true;
  }
}
