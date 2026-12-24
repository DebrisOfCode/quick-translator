// Popup: source text on the left (language auto-detected), translation into the browser's UI
// language on the right. Translates as you type, or as you speak (voice typing).
import { errorText, googleTranslateUrl, waitBefore } from './lib/translate.js';
import { translateText } from './lib/engines.js';
import { languageList, languageName, targetFor, normalizeLang, speechLang } from './lib/languages.js';
import { t, i18nReady, localizePage } from './lib/i18n.js';

const $ = (id) => document.getElementById(id);
const ui = chrome.i18n.getUILanguage();
const state = { from: 'auto', to: 'en', detected: '', result: '', last: null, controller: null, seq: 0, timer: null, recents: [], pairUsed: false };
const MAX_RECENTS = 10;
const defaultTo = targetFor(ui);

function setOut(text, cls = '') {
  const out = $('out');
  out.className = `out ${cls}`.trim();
  out.textContent = text;
}

function updateDetected() {
  const auto = state.from === 'auto';
  const hint = $('detected');
  if (voice.rec || voice.message) {
    hint.textContent = voice.rec ? t('voiceListening') : voice.message;
    hint.classList.add('voice');
  } else {
    hint.textContent = auto && state.detected ? t('detected', languageName(state.detected, ui)) : '';
    hint.classList.remove('voice');
  }
  hint.title = hint.textContent; // long messages are cut off: the full text is in the tooltip
  $('btnSwap').disabled = auto && !state.detected;
}

/** Saves the languages, and whether that pair has translated something (it survives closing the popup). */
function savePrefs() {
  chrome.storage.local.set({ from: state.from, to: state.to, pairUsed: state.pairUsed }).catch(() => {});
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
 * Changes the language pair. The pair being left is added to the recent ones only if it was used to
 * translate something, even if that text has since been deleted or the popup was closed in between.
 */
function setPair(from, to, { translateNow = true } = {}) {
  if (from === state.from && to === state.to) return;
  stopVoice();
  if (state.pairUsed) rememberPair({ from: state.from, to: state.to });
  state.from = from;
  state.to = to;
  state.pairUsed = false;
  $('from').value = from;
  $('to').value = to;
  savePrefs();
  renderRecents();
  updateMic();
  if (translateNow) run();
}

/** Shows a translation, and who made it. */
function show(r) {
  if (r.text && !state.pairUsed) {
    state.pairUsed = true;
    savePrefs();
  }
  state.result = r.text;
  state.detected = state.from === 'auto' ? r.src : '';
  setOut(r.text);
  $('btnCopy').disabled = !r.text;
  $('credits').textContent = t(r.by === 'browser' ? 'poweredByBrowser' : 'poweredBy');
  updateDetected();
}

/** Shows why there is no translation yet, and goes on by itself when it can. */
function showProblem(e) {
  const waiting = e.retryIn > 0 || e.code === 'browserDownload' || e.code === 'browserClick';
  state.result = '';
  setOut(errorText(e), waiting ? `waiting ${e.code}` : 'error');
  $('btnCopy').disabled = true;
  $('credits').textContent = '';
  if (e.code === 'browserClick') {
    const button = document.createElement('button');
    button.className = 'btn';
    button.textContent = t('browserUse');
    button.addEventListener('click', () => run());
    $('out').append(button);
  }
  if (e.retryIn > 0) state.timer = setTimeout(run, e.retryIn);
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
  // Same text and languages as Google's last translation, for example when the popup is opened again: nothing to ask
  const { last } = state;
  if (last && last.source === text && last.from === state.from && last.to === state.to) {
    show(last);
    return;
  }
  const ac = new AbortController();
  state.controller = ac;
  // While typing, the previous translation stays visible (dimmed) instead of flickering
  const pending = setTimeout(() => {
    if (seq === state.seq) setOut(state.result || t('translating'), state.result ? 'stale' : 'loading');
  }, 250);
  try {
    const r = await translateText(text, {
      from: state.from,
      to: state.to,
      lastDetected: last && text.startsWith(last.source.slice(0, 5)) ? last.src : '', // still the same text
      signal: ac.signal,
      onDownload: (percent) => {
        if ($('out').classList.contains('browserDownload')) $('out').textContent = t('browserDownload', percent);
      },
      onReady: () => run(),
    });
    if (seq !== state.seq) return;
    if (r.by === 'google') {
      state.last = { ...r, source: text, from: state.from };
      chrome.storage.session.set({ last: state.last }).catch(() => {});
    }
    show(r);
  } catch (e) {
    if (seq !== state.seq || (e && e.name === 'AbortError')) return;
    showProblem(e);
    updateDetected();
  } finally {
    clearTimeout(pending);
  }
}

// ------------------------------------------------------------------ voice typing
// Speech recognition is provided by the browser (in Chrome it uses Google's speech service). The spoken
// text is written into the source box and translated like typed text.

const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
const VOICE_ERRORS = { 'no-speech': 'voiceNoSpeech', 'audio-capture': 'voiceNoMic' };
const voice = { rec: null, base: '', message: '', error: '', timer: 0 };

/** Language spoken: the source language, else the detected one, else the browser's language. */
const voiceLanguage = () => (state.from === 'auto' ? state.detected : state.from) || targetFor(ui);

function updateMic() {
  const btn = $('btnMic');
  const on = !!voice.rec;
  btn.classList.toggle('listening', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on ? t('voiceStop') : t('voiceStart', languageName(voiceLanguage(), ui));
  btn.setAttribute('aria-label', btn.title);
}

function voiceMessage(text) {
  clearTimeout(voice.timer);
  voice.message = text;
  updateDetected();
  if (text) voice.timer = setTimeout(() => voiceMessage(''), 6000);
}

async function micPermission() {
  try { return (await navigator.permissions.query({ name: 'microphone' })).state; } catch { return 'prompt'; }
}

/**
 * The popup can't show the browser's permission prompt, so an extension tab asks for microphone access
 * once; when it is granted, the translator reopens and starts listening.
 */
function askMicPermission() {
  chrome.storage.session.set({ voiceAfterGrant: Date.now() }).catch(() => {});
  chrome.tabs.create({ url: chrome.runtime.getURL('mic.html') });
}

async function startVoice() {
  if (voice.rec || !Recognition) return;
  if (await micPermission() !== 'granted') {
    askMicPermission();
    return;
  }
  const rec = new Recognition();
  rec.lang = speechLang(voiceLanguage(), ui, navigator.languages);
  rec.continuous = true;
  rec.interimResults = true;
  const current = $('src').value;
  voice.base = current && !/\s$/.test(current) ? `${current} ` : current;
  voice.error = '';
  rec.onresult = (e) => {
    let final = '';
    let interim = '';
    for (const r of e.results) {
      if (r.isFinal) final += r[0].transcript;
      else interim += r[0].transcript;
    }
    const src = $('src');
    src.value = voice.base + final + interim;
    src.scrollTop = src.scrollHeight;
    schedule(300);
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed') askMicPermission();
    else if (e.error === 'language-not-supported') voice.error = t('voiceLangUnsupported', languageName(voiceLanguage(), ui));
    // Edge's service also answers "network" for languages it can't recognize
    else if (e.error === 'network') voice.error = t('voiceNetwork', languageName(voiceLanguage(), ui));
    else if (e.error !== 'aborted') voice.error = VOICE_ERRORS[e.error] ? t(VOICE_ERRORS[e.error]) : t('voiceError', e.error);
  };
  rec.onend = () => {
    if (voice.rec !== rec) return;
    voice.rec = null;
    updateMic();
    voiceMessage(voice.error);
    run();
  };
  voice.rec = rec;
  voiceMessage('');
  updateMic();
  try {
    rec.start();
  } catch {
    voice.rec = null;
    updateMic();
    updateDetected();
  }
}

function stopVoice() {
  if (voice.rec) voice.rec.stop();
}

/** Translates once the user stops for `ms`. */
function schedule(ms = 600) {
  clearTimeout(state.timer);
  $('btnClear').hidden = !$('src').value;
  state.timer = setTimeout(run, waitBefore(ms));
}

function bind() {
  $('src').addEventListener('input', () => {
    stopVoice(); // typing takes over from voice typing
    schedule();
  });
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
  $('btnDefault').addEventListener('click', () => setPair('auto', defaultTo));
  // mouse wheel: scrolls the recent pairs horizontally
  $('recents').addEventListener('wheel', (e) => {
    if (!e.deltaY) return;
    e.preventDefault();
    $('recents').scrollLeft += e.deltaY;
  }, { passive: false });
  $('btnMic').addEventListener('click', () => (voice.rec ? stopVoice() : startVoice()));
  $('btnClear').addEventListener('click', () => {
    stopVoice();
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
  const { from, to, recentPairs, pairUsed } = await chrome.storage.local.get(['from', 'to', 'recentPairs', 'pairUsed']);
  state.from = from && from !== 'auto' && normalizeLang(from) ? normalizeLang(from) : 'auto';
  state.to = normalizeLang(to) || defaultTo;
  state.pairUsed = pairUsed === true;
  state.recents = (Array.isArray(recentPairs) ? recentPairs : [])
    .map((p) => ({ from: p && p.from === 'auto' ? 'auto' : normalizeLang(p && p.from), to: normalizeLang(p && p.to) }))
    .filter((p) => p.from && p.to)
    .slice(0, MAX_RECENTS);
  $('from').value = state.from;
  $('to').value = state.to;
  // Text from "Show translation" (when the popover can't be used), or the last text typed
  const { pending, lastText, last } = await chrome.storage.session.get(['pending', 'lastText', 'last']);
  if (pending) await chrome.storage.session.remove('pending');
  const text = pending ? pending.text : lastText || '';
  state.last = last || null;
  $('src').value = text;
  $('btnMic').hidden = !Recognition;
  bind();
  // "Show translation" uses the default languages, or the one that was chosen in the box on the page
  if (pending) setPair('auto', pending.to || defaultTo, { translateNow: false });
  renderRecents();
  updateMic();
  updateDetected();
  setOut(t('resultPlaceholder'), 'empty');
  if (text.trim()) run();
  else $('btnClear').hidden = true;
  $('src').focus();
  // Microphone access just granted from the extension tab: start listening right away
  const { voiceAfterGrant } = await chrome.storage.session.get('voiceAfterGrant');
  if (voiceAfterGrant) {
    await chrome.storage.session.remove('voiceAfterGrant');
    if (Date.now() - voiceAfterGrant < 5 * 60 * 1000 && Recognition && await micPermission() === 'granted') startVoice();
  }
}

init();
