// Google Translate first; when it refuses or can't be reached, the translator built into the browser.
import { translate, TranslateError } from './translate.js';
import { askBrowser } from './browser.js';

// After "too many requests" Google is left alone for a while, longer each time in a row (or as long as it asks)
const FIRST_REST = 30_000;
const LONGEST_REST = 5 * 60_000;
const LONGEST_ASKED = 60 * 60_000;

/**
 * Translates `text`; `by` in the result says who did it ('google' or 'browser'). When nobody can, the error
 * has `retryIn`: the ms after which Google can be asked again. For the other options see browser.js.
 */
export async function translateText(text, { from = 'auto', to = 'en', signal, ...options } = {}) {
  const { rest = { ms: 0, until: 0 } } = await chrome.storage.session.get('rest');
  let error;
  if (Date.now() < rest.until) {
    error = new TranslateError('errRateLimit');
  } else {
    try {
      const r = await translate(text, { from, to, signal });
      if (rest.ms) await chrome.storage.session.remove('rest');
      return { ...r, by: 'google' };
    } catch (e) {
      if (!(e instanceof TranslateError) || e.code === 'errTooLong') throw e;
      error = e;
    }
    if (error.code === 'errRateLimit') {
      const ms = Math.min(rest.ms * 2 || FIRST_REST, LONGEST_REST);
      rest.ms = ms;
      rest.until = Date.now() + Math.max(ms, Math.min(error.retryAfter * 1000, LONGEST_ASKED));
      await chrome.storage.session.set({ rest });
    }
  }
  const resting = error.code === 'errRateLimit';
  try {
    return { ...await askBrowser(text, { ...options, from, to, signal, download: error.code !== 'errNetwork' }), by: 'browser' };
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    if (e && (e.code === 'browserDownload' || e.code === 'browserClick')) error = e;
  }
  error.retryIn = resting ? Math.max(1000, rest.until - Date.now()) : 0;
  throw error;
}
