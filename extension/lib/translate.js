// Google Translate client (public keyless "gtx" endpoint): detects the source language
// and translates even long texts by splitting them into chunks.
import { normalizeLang } from './languages.js';
import { t } from './i18n.js';

export const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
export const MAX_CHUNK = 4500;
export const MAX_TEXT = 30000;

/** Error with a code to be translated in the UI (errNetwork, errRateLimit, errService, errTooLong). */
export class TranslateError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    this.detail = String(detail);
  }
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
  let res;
  try {
    res = await fetchImpl(`${ENDPOINT}?${params}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams({ q: chunk }).toString(),
      credentials: 'omit',
      signal,
    });
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    throw new TranslateError('errNetwork', e && e.message);
  }
  if (res.status === 429) throw new TranslateError('errRateLimit', '429');
  if (!res.ok) throw new TranslateError('errService', `HTTP ${res.status}`);
  let json;
  try { json = await res.json(); } catch { throw new TranslateError('errService', 'invalid JSON'); }
  return parseResponse(json);
}

/**
 * Translates `text` from `from` ('auto' = detect) to `to`.
 * @returns {Promise<{ text: string, src: string, to: string }>}
 */
export async function translate(text, { from = 'auto', to = 'en', fetchImpl = globalThis.fetch.bind(globalThis), signal } = {}) {
  const src = String(text ?? '');
  if (!src.trim()) return { text: '', src: from === 'auto' ? '' : from, to };
  if (src.length > MAX_TEXT) throw new TranslateError('errTooLong', String(MAX_TEXT));
  const parts = [];
  let detected = '';
  for (const chunk of splitText(src)) {
    // Leading/trailing whitespace and blank lines are kept as in the original (the service strips them)
    const lead = /^\s*/.exec(chunk)[0];
    const trail = chunk.slice(lead.length).match(/\s*$/)[0];
    const core = chunk.slice(lead.length, chunk.length - trail.length);
    if (!core) {
      parts.push(chunk);
      continue;
    }
    const r = await requestChunk(core, from, to, fetchImpl, signal);
    if (!detected && r.src) detected = r.src;
    parts.push(lead + r.text.trim() + trail);
  }
  return { text: parts.join(''), src: from === 'auto' ? detected : from, to };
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
    default: return t('errNetwork');
  }
}
