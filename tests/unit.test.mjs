// Unit tests: text splitting, service response, errors, languages, UI translations.
// Usage: node --test tests/unit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LOCALES_DIR, readMessages, installI18n } from './i18n-shim.mjs';
import { splitText, parseResponse, translate, TranslateError, errorText, googleTranslateUrl, MAX_TEXT } from '../extension/lib/translate.js';
import { LANGS, normalizeLang, targetFor, languageName, languageList, speechLang } from '../extension/lib/languages.js';

installI18n('it');
const EXT = path.dirname(LOCALES_DIR);

/** Fake fetch: responds like the gtx endpoint, "translating" as "<LANG>: text". */
function fakeFetch(log = [], { status = 200, src = 'en' } = {}) {
  return async (url, init) => {
    const u = new URL(url);
    const q = new URLSearchParams(init.body).get('q');
    log.push({ sl: u.searchParams.get('sl'), tl: u.searchParams.get('tl'), q, method: init.method });
    if (status !== 200) return { ok: false, status, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ sentences: [{ trans: `${u.searchParams.get('tl').toUpperCase()}: ${q}`, orig: q }], src }) };
  };
}

test('splitText: chunks within the limit, text reassembled identically', () => {
  const para = 'First sentence. Second sentence! Third sentence? '.repeat(40);
  const text = `${para}\n\n${'x'.repeat(130)}\n${para}`;
  const chunks = splitText(text, 200);
  assert.ok(chunks.length > 5);
  assert.ok(chunks.every((c) => c.length <= 200));
  assert.equal(chunks.join(''), text);
  assert.deepEqual(splitText('short'), ['short']);
  assert.deepEqual(splitText(''), []);
});

test('parseResponse: sentences joined, language normalized', () => {
  const r = parseResponse({ sentences: [{ trans: 'Hallo Welt. ', orig: 'Hello world. ' }, { trans: 'Wie geht es dir?', orig: 'How are you?' }, { translit: 'x' }], src: 'iw' });
  assert.deepEqual(r, { text: 'Hallo Welt. Wie geht es dir?', src: 'he' });
  assert.throws(() => parseResponse({}), TranslateError);
});

test('translate: POST, detection, long text in several requests, leading/trailing whitespace kept', async () => {
  const log = [];
  const r = await translate('  Hello\n', { to: 'it', fetchImpl: fakeFetch(log) });
  assert.deepEqual(r, { text: '  IT: Hello\n', src: 'en', to: 'it' });
  assert.deepEqual(log[0], { sl: 'auto', tl: 'it', q: 'Hello', method: 'POST' });
  const long = `${'A fairly long sentence. '.repeat(200)}\n${'Another line. '.repeat(300)}`;
  const log2 = [];
  const r2 = await translate(long, { from: 'en', to: 'de', fetchImpl: fakeFetch(log2) });
  assert.ok(log2.length >= 2 && log2.every((x) => x.q.length <= 4500 && x.sl === 'en'));
  assert.equal(r2.src, 'en');
  assert.ok(r2.text.startsWith('DE: A fairly'));
  assert.deepEqual(await translate('   ', { to: 'it', fetchImpl: fakeFetch() }), { text: '', src: '', to: 'it' });
});

test('service errors translated for the UI', async () => {
  await assert.rejects(translate('a', { to: 'it', fetchImpl: fakeFetch([], { status: 429 }) }), (e) => e.code === 'errRateLimit');
  await assert.rejects(translate('a', { to: 'it', fetchImpl: fakeFetch([], { status: 500 }) }), (e) => e.code === 'errService' && e.detail === 'HTTP 500');
  await assert.rejects(translate('a', { to: 'it', fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }), (e) => e.code === 'errNetwork');
  await assert.rejects(translate('x'.repeat(MAX_TEXT + 1), { to: 'it', fetchImpl: fakeFetch() }), (e) => e.code === 'errTooLong');
  assert.equal(errorText(new TranslateError('errRateLimit')), 'Troppe richieste al servizio di traduzione: attendi un momento e riprova.');
  assert.equal(errorText(new TranslateError('errService', 'HTTP 500')), 'Il servizio di traduzione ha restituito un errore (HTTP 500).');
  assert.equal(errorText(new Error('unknown')), readMessages('it').errNetwork.message);
});

test('languages: codes, default target language, names', () => {
  assert.equal(normalizeLang('iw'), 'he');
  assert.equal(normalizeLang('ZH-tw'), 'zh-TW');
  assert.equal(normalizeLang('xx'), '');
  assert.equal(targetFor('it-IT'), 'it');
  assert.equal(targetFor('pt-BR'), 'pt');
  assert.equal(targetFor('zh-HK'), 'zh-TW');
  assert.equal(targetFor('zh-CN'), 'zh-CN');
  assert.equal(targetFor('nb'), 'no');
  assert.equal(targetFor('xx-YY'), 'en');
  assert.equal(languageName('en', 'it'), 'Inglese');
  assert.equal(languageName('de', 'en'), 'German');
  const list = languageList('it');
  assert.equal(list.length, LANGS.length);
  // sorted by name in the UI language: "Inglese" (English) before "Tedesco" (German)
  assert.ok(list.findIndex((l) => l.code === 'en') < list.findIndex((l) => l.code === 'de'));
});

test('Google Translate link', () => {
  assert.equal(googleTranslateUrl('bonjour le monde', 'auto', 'en'), 'https://translate.google.com/?sl=auto&tl=en&text=bonjour+le+monde&op=translate');
});

test('speechLang: always language-REGION (Edge rejects bare codes), browser region preferred', () => {
  assert.equal(speechLang('auto', 'it'), 'it-IT');
  assert.equal(speechLang('', 'it', ['it-CH', 'en-US']), 'it-CH');
  assert.equal(speechLang('auto', 'pt-BR'), 'pt-BR');
  assert.equal(speechLang('pt', 'en-US', ['pt-PT']), 'pt-PT');
  assert.equal(speechLang('pt', 'en-US'), 'pt-BR');
  assert.equal(speechLang('fr', 'en-US'), 'fr-FR');
  assert.equal(speechLang('en', 'it', ['it-IT', 'en-GB']), 'en-GB');
  assert.equal(speechLang('zh-TW', 'zh-CN'), 'zh-TW');
  assert.equal(speechLang('tl', 'en-US'), 'fil-PH');
  assert.equal(speechLang('no', 'en-US'), 'nb-NO');
  const bare = LANGS.filter((c) => !/^[a-z]{2,3}-([A-Z]{2}|\d{3})$/.test(speechLang(c, 'en-US')));
  assert.deepEqual(bare, []);
});

test('UI translations: same keys and placeholders in every language, all used keys exist', () => {
  const langs = fs.readdirSync(LOCALES_DIR).sort();
  const en = readMessages('en');
  const nums = (s) => [...new Set(s.match(/\$[1-9]/g) || [])].sort().join(',');
  for (const l of langs) {
    const m = readMessages(l);
    assert.deepEqual(Object.keys(m).sort(), Object.keys(en).sort(), l);
    for (const k of Object.keys(en)) assert.equal(nums(m[k].message), nums(en[k].message), `${l}.${k}`);
  }
  const files = ['background.js', 'popup.js', 'popup.html', 'popover.js', 'mic.html', 'mic.js', 'manifest.json', 'lib/translate.js', 'lib/i18n.js'].map((f) => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n');
  const used = new Set();
  for (const re of [/\bt\(\s*'([A-Za-z0-9_]+)'/g, /data-i18n(?:-title|-aria|-placeholder)?="([A-Za-z0-9_]+)"/g, /__MSG_([A-Za-z0-9_]+)__/g, /case '(err[A-Za-z]+)'/g]) {
    for (const m of files.matchAll(re)) used.add(m[1]);
  }
  assert.deepEqual([...used].filter((k) => !(k in en)), []);
  const unused = Object.keys(en).filter((k) => !new RegExp(`['"]${k}['"]|__MSG_${k}__`).test(files));
  assert.deepEqual(unused, []);
});
