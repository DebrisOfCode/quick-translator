// Microphone access for voice typing. The popup can't show the browser's permission prompt, so this
// extension tab asks for it once; access granted here is valid for the whole extension.
import { t, i18nReady, localizePage } from './lib/i18n.js';

const $ = (id) => document.getElementById(id);

function show(key, cls = '') {
  const el = $('state');
  el.textContent = key ? t(key) : '';
  el.className = `state ${cls}`.trim();
}

async function granted() {
  show('micGranted', 'ok');
  $('btnAllow').hidden = true;
  $('btnSettings').hidden = true;
  // Reopen the translator: it starts listening right away
  try { await chrome.action.openPopup(); } catch { /* not available: the message says what to do */ }
}

async function ask() {
  $('btnAllow').disabled = true;
  show('micWaiting');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    await granted();
  } catch (e) {
    const denied = !e || e.name === 'NotAllowedError' || e.name === 'SecurityError';
    show(denied ? 'micDenied' : 'voiceNoMic', 'error');
    $('btnSettings').hidden = !denied;
    $('btnAllow').disabled = false;
  }
}

async function init() {
  await i18nReady;
  localizePage();
  $('btnAllow').addEventListener('click', ask);
  $('btnSettings').addEventListener('click', () => {
    chrome.tabs.create({ url: `chrome://settings/content/siteDetails?site=${encodeURIComponent(location.origin)}` }).catch(() => {});
  });
  let state = 'prompt';
  try { state = (await navigator.permissions.query({ name: 'microphone' })).state; } catch { /* not supported */ }
  if (state === 'granted') await granted();
  else ask(); // the browser shows its prompt right away
}

init();
