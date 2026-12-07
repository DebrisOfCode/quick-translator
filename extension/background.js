// Service worker: "Show translation" context-menu item, translations for the in-page popover, and
// opening the popup with the selected text when the page doesn't allow the popover.
import { translate, errorText } from './lib/translate.js';
import { targetFor, normalizeLang, languageList, languageName } from './lib/languages.js';
import { t, i18nReady } from './lib/i18n.js';

const MENU_ID = 'qt-show-translation';
const uiLang = () => chrome.i18n.getUILanguage();

async function getPrefs() {
  const { from, to } = await chrome.storage.local.get(['from', 'to']);
  return {
    from: from === 'auto' ? 'auto' : (normalizeLang(from) || 'auto'),
    to: normalizeLang(to) || targetFor(uiLang()),
  };
}

async function handle(msg) {
  await i18nReady;
  switch (msg.type) {
    case 'popover-init': {
      const { to } = await getPrefs();
      return {
        ok: true,
        to,
        languages: languageList(uiLang()),
        strings: {
          translating: t('translating'), copy: t('copy'), copied: t('copied'), copyFailed: t('copyFailed'),
          close: t('close'), targetLang: t('targetLang'), poweredBy: t('poweredBy'), localeCode: t('localeCode'),
        },
      };
    }
    case 'translate': {
      const prefs = await getPrefs();
      const to = normalizeLang(msg.to) || prefs.to;
      const r = await translate(msg.text, { from: msg.from || 'auto', to });
      return { ok: true, ...r, srcName: r.src ? languageName(r.src, uiLang()) : '' };
    }
    case 'set-target': {
      const to = normalizeLang(msg.to);
      if (to) await chrome.storage.local.set({ to });
      return { ok: !!to };
    }
    default:
      return { ok: false };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'qt-bg') return false;
  handle(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: errorText(e) }));
  return true;
});

// ------------------------------------------------------------------ context menu

async function setupMenus() {
  await i18nReady;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_ID, title: t('menuShow'), contexts: ['selection'] });
  });
}
chrome.runtime.onInstalled.addListener(setupMenus);
chrome.runtime.onStartup.addListener(setupMenus);

/** Opens the translator with the text already filled in (for pages where the popover can't be shown). */
async function openPopupWith(text) {
  await chrome.storage.session.set({ pending: text });
  try {
    await chrome.action.openPopup();
    return 'popup';
  } catch { /* unavailable (no active window, browser version) */ }
  await chrome.windows.create({ url: chrome.runtime.getURL('popup.html?window=1'), type: 'popup', width: 700, height: 480 });
  return 'window';
}

/**
 * "Show translation": popover above the selected text. If the selection is in an inaccessible frame,
 * the popover appears in the top-level page; if that isn't accessible either, the translator opens.
 */
async function onMenuClick(info, tab) {
  if (info.menuItemId !== MENU_ID) return '';
  const text = String(info.selectionText || '').trim();
  if (!text) return '';
  if (tab && tab.id >= 0) {
    const frame = info.frameId || 0;
    for (const frameId of [...new Set([frame, 0])]) {
      try {
        const target = { tabId: tab.id, frameIds: [frameId] };
        await chrome.scripting.executeScript({ target, files: ['popover.js'] });
        const [r] = await chrome.scripting.executeScript({
          target,
          func: (selected, anchored) => window.__quickTranslatorShow(selected, anchored),
          args: [text, frameId === frame],
        });
        if (r && r.result) return frameId === frame ? 'popover' : 'popover-top';
      } catch { /* browser page, PDF, web store or cross-site frame */ }
    }
  }
  return openPopupWith(text);
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  onMenuClick(info, tab).catch((e) => console.warn('Quick Translator:', e));
});

// For automated tests (they simulate the menu click)
globalThis.__quickTranslatorMenuClick = onMenuClick;
