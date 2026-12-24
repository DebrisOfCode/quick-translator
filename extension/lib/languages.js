// Google Translate languages (codes used by the service) and their names in the UI language.

export const LANGS = [
  'af', 'sq', 'am', 'ar', 'hy', 'as', 'ay', 'az', 'bm', 'eu', 'be', 'bn', 'bho', 'bs', 'bg', 'ca', 'ceb', 'ny',
  'zh-CN', 'zh-TW', 'co', 'hr', 'cs', 'da', 'dv', 'doi', 'nl', 'en', 'eo', 'et', 'ee', 'tl', 'fi', 'fr', 'fy', 'gl',
  'ka', 'de', 'el', 'gn', 'gu', 'ht', 'ha', 'haw', 'he', 'hi', 'hmn', 'hu', 'is', 'ig', 'ilo', 'id', 'ga', 'it', 'ja',
  'jv', 'kn', 'kk', 'km', 'rw', 'gom', 'ko', 'kri', 'ku', 'ckb', 'ky', 'lo', 'la', 'lv', 'ln', 'lt', 'lg', 'lb', 'mk',
  'mai', 'mg', 'ms', 'ml', 'mt', 'mi', 'mr', 'lus', 'mn', 'my', 'ne', 'no', 'or', 'om', 'ps', 'fa', 'pl', 'pt', 'pa',
  'qu', 'ro', 'ru', 'sm', 'sa', 'gd', 'nso', 'sr', 'st', 'sn', 'sd', 'si', 'sk', 'sl', 'so', 'es', 'su', 'sw', 'sv',
  'tg', 'ta', 'tt', 'te', 'th', 'ti', 'ts', 'tr', 'tk', 'ak', 'uk', 'ur', 'ug', 'uz', 'vi', 'cy', 'xh', 'yi', 'yo', 'zu',
];

// Service codes -> BCP 47 codes, for the browser (Intl.DisplayNames, Translator)
const TAGS = { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant', gom: 'kok', lus: 'lus', tl: 'fil' };
export const tagOf = (code) => TAGS[code] || code;
// Legacy codes returned by the service
const ALIASES = { iw: 'he', jw: 'jv', 'zh': 'zh-CN', 'zh-cn': 'zh-CN', 'zh-tw': 'zh-TW', fil: 'tl', nb: 'no', nn: 'no' };

/** Normalizes a service or browser language code to one of LANGS (or '' if unknown). */
export function normalizeLang(code) {
  const c = String(code || '').trim();
  if (!c) return '';
  if (LANGS.includes(c)) return c;
  const lower = c.toLowerCase().replace('_', '-');
  if (ALIASES[lower]) return ALIASES[lower];
  const found = LANGS.find((l) => l.toLowerCase() === lower);
  return found || '';
}

/** Default target language: the browser's UI language (English if unsupported). */
export function targetFor(uiLanguage) {
  const ui = String(uiLanguage || 'en').replace('_', '-');
  const [base] = ui.split('-');
  const b = base.toLowerCase();
  if (b === 'zh') return /-(TW|HK|MO)\b|Hant/i.test(ui) ? 'zh-TW' : 'zh-CN';
  return normalizeLang(b) || 'en';
}

const namesCache = new Map();

/** Language name in the UI language, capitalized ("English", "Englisch"…). */
export function languageName(code, uiLanguage = 'en') {
  const key = `${uiLanguage}|${code}`;
  if (namesCache.has(key)) return namesCache.get(key);
  let name = code;
  try {
    const dn = new Intl.DisplayNames([uiLanguage, 'en'], { type: 'language', fallback: 'none' });
    const n = dn.of(tagOf(code));
    if (n) name = n.charAt(0).toLocaleUpperCase(uiLanguage) + n.slice(1);
  } catch { /* code not recognized by Intl */ }
  namesCache.set(key, name);
  return name;
}

/** List of [{ code, name }] sorted by name in the UI language. */
export function languageList(uiLanguage = 'en') {
  const coll = new Intl.Collator(uiLanguage);
  return LANGS.map((code) => ({ code, name: languageName(code, uiLanguage) })).sort((a, b) => coll.compare(a.name, b.name));
}

// Service codes whose speech-recognition locale differs from what Intl would suggest
const SPEECH_CODE = { tl: 'fil-PH', no: 'nb-NO' };

/**
 * Language-REGION tag for speech recognition (with no language: the browser's language). The region is
 * required: Edge's speech service rejects bare codes like "it" (it reports a "network" error).
 * A region from the browser's languages is preferred (e.g. "pt-PT"), otherwise the most likely one
 * ("it" → "it-IT", "pt" → "pt-BR").
 */
export function speechLang(code, uiLanguage = 'en', browserLanguages = []) {
  const clean = (c) => String(c || '').trim().replace(/_/g, '-');
  const target = !code || code === 'auto' ? clean(uiLanguage) || 'en' : clean(code);
  if (SPEECH_CODE[target]) return SPEECH_CODE[target];
  const hasRegion = (tag) => /^[a-z]{2,3}-([A-Z]{2}|\d{3})$/i.test(tag);
  if (hasRegion(target)) return target;
  const base = (tag) => tag.split('-')[0].toLowerCase();
  const fromBrowser = [uiLanguage, ...browserLanguages].map(clean).find((tag) => hasRegion(tag) && base(tag) === base(target));
  if (fromBrowser) return fromBrowser;
  try {
    const l = new Intl.Locale(target).maximize();
    if (l.region) return `${l.language}-${l.region}`;
  } catch { /* not a valid tag */ }
  return target;
}
