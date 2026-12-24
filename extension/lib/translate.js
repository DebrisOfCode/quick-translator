// Google Translate client (public keyless "gtx" endpoint): detects the source language
// and translates even long texts by splitting them into chunks.
import { normalizeLang } from './languages.js';
import { t } from './i18n.js';

export const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
export const MAX_CHUNK = 4500;
export const MAX_TEXT = 30000;
const APART = 2000; // ms between two requests while the user is typing: the service refuses too many
const REMEMBERED = 500; // pieces of text

/** Error with a code to be translated in the UI (see errorText). */
export class TranslateError extends Error {
  constructor(code, detail = '', retryAfter = 0) {
    super(detail === '' ? code : `${code}: ${detail}`);
    this.code = code;
    this.detail = String(detail);
    this.retryAfter = retryAfter; // seconds, when the service asks to wait
  }
}

let lastRequest = -Infinity;

/** How long to wait before translating what is being typed: `ms`, or more if the last request was just sent. */
export const waitBefore = (ms) => Math.max(ms, lastRequest + APART - Date.now());

const memory = new Map();

/** Runs `make` only if its result isn't among the last ones: in a long text, only what changed is sent again. */
export async function remembered(key, make) {
  const r = memory.get(key) || await make();
  memory.delete(key); // back among the most recent ones
  memory.set(key, r);
  if (memory.size > REMEMBERED) memory.delete(memory.keys().next().value);
  return r;
}

/**
 * Splits the text into chunks of at most `max` characters, preferably at line or sentence ends.
 * Concatenating the chunks gives back exactly the original text.
 */
export function splitText(text, max = MAX_CHUNK) {
  const src = String(text);
  if (src.length <= max) return src ? [src] : [];
  const pieces = [];
  for (const line of src.match(/[^\n]*\n|[^\n]+$/g) || []) {
    if (line.length <= max) {
      pieces.push(line);
      continue;
    }
    for (const sentence of line.match(/[^.!?。！？]+[.!?。！？]*\s*|[.!?。！？]+\s*/g) || [line]) {
      for (let i = 0; i < sentence.length; i += max) pieces.push(sentence.slice(i, i + max));
    }
  }
  const chunks = [];
  let cur = '';
  for (const p of pieces) {
    if (cur && cur.length + p.length > max) {
      chunks.push(cur);
      cur = '';
    }
    cur += p;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

/** Extracts the translated text and detected language from the JSON response (dj=1 parameter). */
export function parseResponse(json) {
  if (!json || !Array.isArray(json.sentences)) throw new TranslateError('errService', 'unexpected response');
  const text = json.sentences.map((s) => (typeof s.trans === 'string' ? s.trans : '')).join('');
  const src = normalizeLang(json.src || (json.ld_result && json.ld_result.srclangs && json.ld_result.srclangs[0]) || '');
  return { text, src };
}

async function requestChunk(chunk, from, to, fetchImpl, signal) {
  const params = new URLSearchParams({ client: 'gtx', sl: from || 'auto', tl: to, dt: 't', dj: '1', ie: 'UTF-8', oe: 'UTF-8' });
  lastRequest = Date.now();
  let res;
  try {
    res = await fetchImpl(`${ENDPOINT}?${params}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams({ q: chunk }).toString(),
      credentials: 'omit',
      redirect: 'manual',
      signal,
    });
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    throw new TranslateError('errNetwork', e && e.message);
  }
  // Too many requests: the answer is 429, or a redirect to a page that asks for a CAPTCHA
  if (res.status === 429 || res.type === 'opaqueredirect') {
    throw new TranslateError('errRateLimit', res.status, Number(res.headers?.get('Retry-After')) || 0);
  }
  if (!res.ok) throw new TranslateError('errService', `HTTP ${res.status}`);
  let json;
  try { json = await res.json(); } catch { throw new TranslateError('errService', 'invalid JSON'); }
  return parseResponse(json);
}

/** Translates the pieces of a text in order. The blank space around each one is kept as in the original. */
export async function inPieces(pieces, translatePiece) {
  const parts = [];
  let src = '';
  for (const piece of pieces) {
    const lead = /^\s*/.exec(piece)[0];
    const trail = piece.slice(lead.length).match(/\s*$/)[0];
    const core = piece.slice(lead.length, piece.length - trail.length);
    if (!core) {
      parts.push(piece);
      continue;
    }
    const r = await translatePiece(core);
    if (!src && r.src) src = r.src;
    parts.push(lead + r.text.trim() + trail);
  }
  return { text: parts.join(''), src };
}

/**
 * Translates `text` from `from` ('auto' = detect) to `to`.
 * @returns {Promise<{ text: string, src: string, to: string }>}
 */
export async function translate(text, { from = 'auto', to = 'en', fetchImpl = globalThis.fetch.bind(globalThis), signal } = {}) {
  const src = String(text ?? '');
  if (!src.trim()) return { text: '', src: from === 'auto' ? '' : from, to };
  if (src.length > MAX_TEXT) throw new TranslateError('errTooLong', String(MAX_TEXT));
  const r = await inPieces(splitText(src), (chunk) => remembered(`google ${from}>${to} ${chunk}`,
    () => requestChunk(chunk, from, to, fetchImpl, signal)));
  return { text: r.text, src: from === 'auto' ? r.src : from, to };
}

/** Link to the Google Translate page with the same text and languages. */
export function googleTranslateUrl(text, from, to) {
  const p = new URLSearchParams({ sl: from || 'auto', tl: to, text: String(text || '').slice(0, 5000), op: 'translate' });
  return `https://translate.google.com/?${p}`;
}

/** Error text in the UI language. */
export function errorText(e) {
  switch (e && e.code) {
    case 'errService': return t('errService', e.detail || '');
    case 'errTooLong': return t('errTooLong', e.detail || '');
    case 'errRateLimit': return t('errRateLimit');
    case 'browserDownload': return t('browserDownload', e.detail);
    case 'browserClick': return t('browserClick');
    default: return t('errNetwork');
  }
}
