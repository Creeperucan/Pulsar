import { getData, dateKey } from '../lib/store.js';
import { t, setLang, resolveLang, locale } from '../lib/i18n.js';
import { buildJson, buildCsv, parseImport, countHistory } from '../lib/backup.js';

const $ = (id) => document.getElementById(id);

function showMessage(id, text, isError = false) {
  const node = $(id);
  node.textContent = text;
  node.classList.toggle('err', isError);
}

function applyLang(lang) {
  setLang(resolveLang(lang));
  document.documentElement.lang = locale();
  for (const n of document.querySelectorAll('[data-i18n]')) n.textContent = t(n.dataset.i18n);
}

async function showSummary() {
  const { days } = await getData();
  const { days: dayCount, sites } = countHistory(days);
  $('summary').textContent = dayCount ? t('historySummary', { days: dayCount, sites }) : '';
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

async function exportAs(kind) {
  const { days, meta } = await getData();
  if (!Object.keys(days).length) {
    showMessage('exportMsg', t('exportEmpty'), true);
    return;
  }
  showMessage('exportMsg', '');
  const stamp = dateKey();
  if (kind === 'json') {
    download(`pulsar-history-${stamp}.json`, buildJson(days, meta, chrome.runtime.getManifest().version), 'application/json');
  } else {
    download(`pulsar-history-${stamp}.csv`, buildCsv(days), 'text/csv;charset=utf-8');
  }
}

async function importFile(file) {
  if (!file) return;
  try {
    const { days, icons } = parseImport(await file.text());
    const result = await chrome.runtime.sendMessage({ type: 'import', days, icons });
    if (!result?.ok) throw new Error('import failed');
    showMessage('importMsg', t('importDone', { days: result.days }));
    await showSummary();
  } catch {
    showMessage('importMsg', t('importFail'), true);
  }
}

$('dlJson').addEventListener('click', () => exportAs('json'));
$('dlCsv').addEventListener('click', () => exportAs('csv'));
$('chooseFile').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', async (e) => {
  await importFile(e.target.files[0]);
  e.target.value = ''; // so the same file can be chosen again
});

// drag a file onto the Import card
const zone = $('dropZone');
zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
zone.addEventListener('dragleave', () => zone.classList.remove('over'));
zone.addEventListener('drop', (e) => {
  e.preventDefault();
  zone.classList.remove('over');
  importFile(e.dataTransfer.files[0]);
});

async function init() {
  const { settings } = await chrome.storage.local.get('settings');
  applyLang(settings?.lang);
  await showSummary();
  requestAnimationFrame(() => document.body.classList.add('ready'));
}

init();
