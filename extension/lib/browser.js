// The translator built into the browser (Edge 148+, Chrome 138+). It works on this computer: it has no
// limits and sends nothing. The first time, the browser downloads what it needs for each pair of languages.
import { normalizeLang, tagOf, targetFor } from './languages.js';
import { TranslateError, inPieces, remembered } from './translate.js';

// 'en>it' -> { part } while it is being downloaded, { translator } when it's ready, { failed } if it can't be had
const pairs = new Map();

/**
 * Language of the text. With a few words the browser often guesses wrong ("Hello" looks Serbian to it): unless it is
 * sure, `lastDetected` comes first, and a text of less than 20 bytes is in one of the user's languages, or in English.
 */
async function languageOf(text, to, lastDetected) {
  const { isReliable, languages } = await chrome.i18n.detectLanguage(text);
  const guess = languages.map((l) => normalizeLang(l.language)).find(Boolean) || '';
  if (guess && isReliable) return guess;
  if (lastDetected) return lastDetected;
  const likely = [...navigator.languages.map(targetFor), 'en'];
  if (guess && (likely.includes(guess) || new Blob([text]).size >= 20)) return guess;
  return likely.find((l) => l !== to) || guess;
}

async function translatorFor(from, to, { download, onDownload, onReady }) {
  const key = `${from}>${to}`;
  const known = pairs.get(key);
  if (known) {
    if (known.translator) return known.translator;
    throw known.failed ? new TranslateError('errBrowser') : new TranslateError('browserDownload', known.part);
  }
  const options = { sourceLanguage: tagOf(from), targetLanguage: tagOf(to) };
  const state = await Translator.availability(options);
  if (state === 'available') {
    const translator = await Translator.create(options);
    pairs.set(key, { translator });
    return translator;
  }
  if (state === 'unavailable' || !download) throw new TranslateError('errBrowser');
  // Browsers start this download only right after a click or a key
  if (!navigator.userActivation?.isActive) throw new TranslateError('browserClick');
  const pair = { part: 0 };
  pairs.set(key, pair);
  const monitor = (m) => m.addEventListener('downloadprogress', (e) => {
    pair.part = Math.floor((e.loaded / (e.total || 1)) * 100);
    onDownload(pair.part);
  });
  Translator.create({ ...options, monitor })
    .then((translator) => pairs.set(key, { translator }), () => pairs.set(key, { failed: true }))
    .then(onReady);
  throw new TranslateError('browserDownload', 0);
}

/**
 * Translates `text` with the browser's translator, line by line. `lastDetected` is the language Google detected for
 * the beginning of the same text.
 * Throws browserDownload while what it needs is being downloaded (onReady is called at the end), browserClick
 * if the user has to start that download, errBrowser if there is no translator for these languages.
 */
export async function askBrowser(text, { from = 'auto', to = 'en', lastDetected = '', download = true, onDownload = () => {}, onReady = () => {}, signal } = {}) {
  if (!globalThis.Translator) throw new TranslateError('errBrowser');
  const src = from === 'auto' ? await languageOf(text, to, lastDetected) : from;
  if (!src) throw new TranslateError('errBrowser');
  if (src === to) return { text, src, to };
  const translator = await translatorFor(src, to, { download, onDownload, onReady });
  const r = await inPieces(text.match(/[^\n]*\n|[^\n]+$/g), (line) => remembered(`browser ${src}>${to} ${line}`,
    async () => ({ text: await translator.translate(line, { signal }) })));
  return { text: r.text, src, to };
}
