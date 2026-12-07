// Popup: source text on the left (language auto-detected), translation into the browser's UI
// language on the right. Translates as you type.
import { translate, errorText, googleTranslateUrl } from './lib/translate.js';
import { languageList, languageName, targetFor, normalizeLang } from './lib/languages.js';
import { t, i18nReady, localizePage } from './lib/i18n.js';

const $ = (id) => document.getElementById(id);
const ui = chrome.i18n.getUILanguage();
const state = { from: 'auto', to: 'en', detected: '', result: '', controller: null, seq: 0, timer: null, recents: [], pairUsed: false };
const MAX_RECENTS = 10;
const defaultTo = targetFor(ui);

function setOut(text, cls = '') {
  const out = $('out');
  out.className = `out ${cls}`.trim();
  out.textContent = text;
}

function updateDetected() {
  const auto = state.from === 'auto';
  $('detected').textContent = auto && state.detected ? t('detected', languageName(state.detected, ui)) : '';
  $('btnSwap').disabled = auto && !state.detected;
}

function savePrefs() {
  chrome.storage.local.set({ from: state.from, to: state.to }).catch(() => {});
}

// ------------------------------------------------------------------ default languages and recent pairs

const isDefaultPair = (from, to) => from === 'auto' && to === defaultTo;
const samePair = (a, b) => a.from === b.from && a.to === b.to;
const shortCode = (code) => (code === 'auto' ? 'auto' : code);
const langLabel = (code) => (code === 'auto' ? t('detectLanguage') : languageName(code, ui));

/** Remembers a pair (most recent first, no duplicates, at most 10). */
function rememberPair(pair) {
  if (isDefaultPair(pair.from, pair.to) || pair.from === pair.to) return;
  state.recents = [pair, ...state.recents.filter((p) => !samePair(p, pair))].slice(0, MAX_RECENTS);
  chrome.storage.local.set({ recentPairs: state.recents }).catch(() => {});
}

function renderRecents() {
  const box = $('recents');
  box.replaceChildren(...state.recents
    .filter((p) => !samePair(p, { from: state.from, to: state.to }))
    .map((p) => {
      const b = document.createElement('button');
      b.className = 'chip';
      b.textContent = `${shortCode(p.from)}-${shortCode(p.to)}`;
      b.title = `${langLabel(p.from)} → ${langLabel(p.to)}`;
      b.setAttribute('aria-label', b.title);
      b.addEventListener('click', () => setPair(p.from, p.to));
      return b;
    }));
  const def = $('btnDefault');
  def.disabled = isDefaultPair(state.from, state.to);
  def.title = t('defaultLangs', t('detectLanguage'), languageName(defaultTo, ui));
  def.setAttribute('aria-label', def.title);
}

/**
 * Changes the language pair. The pair being left is added to the recent ones if it was used to translate
 * (or when going back to the defaults with the dedicated button).
 */
function setPair(from, to, { remember = false, translateNow = true } = {}) {
  if (from === state.from && to === state.to) return;
  if (state.pairUsed || remember) rememberPair({ from: state.from, to: state.to });
  state.from = from;
  state.to = to;
  state.pairUsed = false;
  $('from').value = from;
  $('to').value = to;
  savePrefs();
  renderRecents();
  if (translateNow) run();
}

async function run() {
  clearTimeout(state.timer);
  const text = $('src').value;
  $('btnClear').hidden = !text;
  chrome.storage.session.set({ lastText: text }).catch(() => {});
  if (state.controller) state.controller.abort();
  const seq = ++state.seq;
  if (!text.trim()) {
    state.result = '';
    state.detected = '';
    setOut(t('resultPlaceholder'), 'empty');
    $('btnCopy').disabled = true;
    updateDetected();
    return;
  }
  const ac = new AbortController();
  state.controller = ac;
  // While typing, the previous translation stays visible (dimmed) instead of flickering
  const pending = setTimeout(() => {
    if (seq === state.seq) setOut(state.result || t('translating'), state.result ? 'stale' : 'loading');
  }, 250);
  try {
    const r = await translate(text, { from: state.from, to: state.to, signal: ac.signal });
    if (seq !== state.seq) return;
    state.result = r.text;
    state.detected = state.from === 'auto' ? r.src : '';
    if (r.text) state.pairUsed = true;
    setOut(r.text);
    $('btnCopy').disabled = !r.text;
  } catch (e) {
    if (seq !== state.seq || (e && e.name === 'AbortError')) return;
    state.result = '';
    setOut(errorText(e), 'error');
    $('btnCopy').disabled = true;
  } finally {
    clearTimeout(pending);
  }
  updateDetected();
}

function schedule(ms = 400) {
  clearTimeout(state.timer);
  $('btnClear').hidden = !$('src').value;
  state.timer = setTimeout(run, ms);
}

function bind() {
  $('src').addEventListener('input', () => schedule());
  $('src').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      run();
    }
  });
  $('from').addEventListener('change', () => setPair($('from').value, state.to));
  $('to').addEventListener('change', () => setPair(state.from, $('to').value));
  $('btnSwap').addEventListener('click', () => {
    const newTo = state.from === 'auto' ? state.detected : state.from;
    if (!newTo) return;
    if (state.result) $('src').value = state.result;
    setPair(state.to, newTo);
  });
  $('btnDefault').addEventListener('click', () => setPair('auto', defaultTo, { remember: true }));
  // mouse wheel: scrolls the recent pairs horizontally
  $('recents').addEventListener('wheel', (e) => {
    if (!e.deltaY) return;
    e.preventDefault();
    $('recents').scrollLeft += e.deltaY;
  }, { passive: false });
  $('btnClear').addEventListener('click', () => {
    $('src').value = '';
    run();
    $('src').focus();
  });
  $('btnCopy').addEventListener('click', async () => {
    const btn = $('btnCopy');
    let ok = true;
    try { await navigator.clipboard.writeText(state.result); } catch { ok = false; }
    $('status').textContent = ok ? t('copied') : t('copyFailed');
    btn.classList.toggle('ok', ok);
    setTimeout(() => { $('status').textContent = ''; btn.classList.remove('ok'); }, 1500);
  });
  $('btnGoogle').addEventListener('click', () => {
    chrome.tabs.create({ url: googleTranslateUrl($('src').value, state.from, state.to) });
  });
}

async function init() {
  await i18nReady;
  localizePage();
  if (new URLSearchParams(location.search).has('window')) document.body.classList.add('window');
  for (const l of languageList(ui)) {
    $('from').append(new Option(l.name, l.code));
    $('to').append(new Option(l.name, l.code));
  }
  const { from, to, recentPairs } = await chrome.storage.local.get(['from', 'to', 'recentPairs']);
  state.from = from && from !== 'auto' && normalizeLang(from) ? normalizeLang(from) : 'auto';
  state.to = normalizeLang(to) || defaultTo;
  state.recents = (Array.isArray(recentPairs) ? recentPairs : [])
    .map((p) => ({ from: p && p.from === 'auto' ? 'auto' : normalizeLang(p && p.from), to: normalizeLang(p && p.to) }))
    .filter((p) => p.from && p.to)
    .slice(0, MAX_RECENTS);
  $('from').value = state.from;
  $('to').value = state.to;
  // Text from "Show translation" (pages without the popover), or the last text typed
  const { pending, lastText } = await chrome.storage.session.get(['pending', 'lastText']);
  if (pending) await chrome.storage.session.remove('pending');
  const text = pending || lastText || '';
  $('src').value = text;
  bind();
  renderRecents();
  updateDetected();
  setOut(t('resultPlaceholder'), 'empty');
  if (text.trim()) run();
  else $('btnClear').hidden = true;
  $('src').focus();
}

init();
