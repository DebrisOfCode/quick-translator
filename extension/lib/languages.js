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

// Service codes -> BCP 47 codes for Intl.DisplayNames
const DISPLAY_CODE = { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant', gom: 'kok', lus: 'lus', tl: 'fil' };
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
    const n = dn.of(DISPLAY_CODE[code] || code);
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

/**
 * BCP 47 tag for speech recognition. When the language is the browser's own, the browser's full tag is
 * used (e.g. "pt-BR" rather than "pt"); with no language, the browser's language.
 */
export function speechLang(code, uiLanguage = 'en') {
  const ui = String(uiLanguage || 'en').replace('_', '-');
  if (!code || code === 'auto') return ui;
  const base = (c) => String(c).split('-')[0].toLowerCase();
  if (!code.includes('-') && base(code) === base(ui)) return ui;
  return code === 'tl' ? 'fil' : code; // the service calls Filipino "tl"
}
