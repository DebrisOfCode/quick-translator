// Unit tests: text splitting, service response, number of requests, errors, the browser's translator when Google
// refuses, languages, UI translations.
// Usage: node --test tests/unit.test.mjs
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LOCALES_DIR, readMessages, installI18n } from './i18n-shim.mjs';
import { splitText, parseResponse, translate, TranslateError, errorText, googleTranslateUrl, waitBefore, MAX_TEXT } from '../extension/lib/translate.js';
import { translateText } from '../extension/lib/engines.js';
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
  assert.equal(errorText(new TranslateError('errRateLimit')), 'Troppe richieste al servizio di traduzione: nuovo tentativo tra poco.');
  assert.equal(errorText(new TranslateError('errService', 'HTTP 500')), 'Il servizio di traduzione ha restituito un errore (HTTP 500).');
  assert.equal(errorText(new Error('unknown')), readMessages('it').errNetwork.message);
});

test('fewer requests: in a long text only what changed is sent again', async () => {
  const log = [];
  const options = { to: 'nl', fetchImpl: fakeFetch(log) };
  const long = Array.from({ length: 300 }, (x, i) => `Sentence number ${i} to be translated. `).join('');
  await translate(long, options);
  assert.equal(log.length, 3);
  const r = await translate(`${long}One more.`, options);
  assert.equal(log.length, 4);
  assert.ok(r.text.endsWith('One more.') && r.src === 'en');
  await translate(long, options);
  assert.equal(log.length, 4);
  await translate(long, { ...options, to: 'pl' });
  assert.equal(log.length, 7, 'another language');
});

test('fewer requests: they are kept apart while the user is typing', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 });
  try {
    assert.equal(waitBefore(600), 600);
    await translate('Typing', { to: 'it', fetchImpl: fakeFetch() });
    assert.equal(waitBefore(600), 2000);
    mock.timers.tick(500);
    assert.equal(waitBefore(600), 1500);
    mock.timers.tick(5000);
    assert.equal(waitBefore(600), 600);
  } finally {
    mock.timers.reset();
  }
});

/** What the browser provides: session storage, language detection, user activation, its own translator. */
function fakeBrowser({ state = 'available', detected = 'en', reliable = true, active = true, status = 429, headers = {}, fails = false } = {}) {
  const b = { session: {}, active, status, requests: [], created: [], lines: [] };
  chrome.storage = {
    session: {
      get: async (k) => (k in b.session ? { [k]: structuredClone(b.session[k]) } : {}),
      set: async (o) => { Object.assign(b.session, structuredClone(o)); },
      remove: async (k) => { delete b.session[k]; },
    },
  };
  chrome.i18n.detectLanguage = async () => ({ isReliable: reliable, languages: [{ language: detected, percentage: 90 }] });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { languages: ['it-IT', 'en-US'], userActivation: { get isActive() { return b.active; } } } });
  globalThis.fetch = async (url, init) => {
    if (b.status === 'offline') throw new TypeError('Failed to fetch');
    if (b.status === 'redirect') return { ok: false, status: 0, type: 'opaqueredirect', headers: new Headers() };
    const r = await fakeFetch(b.requests, { status: b.status })(url, init);
    return { ...r, headers: new Headers(headers) };
  };
  globalThis.Translator = state && {
    availability: async () => state,
    create: (o) => {
      b.created.push(o);
      const translator = { translate: async (line) => { b.lines.push(line); return `(${line})`; } };
      if (state === 'available') return Promise.resolve(translator);
      o.monitor({ addEventListener: (type, fn) => { b.progress = (loaded) => fn({ loaded, total: 1 }); } });
      return new Promise((resolve, reject) => { b.finish = () => (fails ? reject(new Error('no space')) : resolve(translator)); });
    },
  };
  return b;
}
const codeOf = (promise) => promise.then(() => 'translated', (e) => e.code);

test('Google refuses: the browser translates, and Google is left alone, longer each time', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 120_000 });
  try {
    const b = fakeBrowser();
    assert.deepEqual(await translateText('Refused', { to: 'da' }), { text: '(Refused)', src: 'en', to: 'da', by: 'browser' });
    assert.deepEqual([b.created[0].sourceLanguage, b.created[0].targetLanguage], ['en', 'da']);
    for (const seconds of [30, 60, 120, 240, 300, 300]) {
      const asked = b.requests.length;
      mock.timers.tick(seconds * 1000 - 1);
      await translateText('Refused', { to: 'da' });
      assert.equal(b.requests.length, asked, `within ${seconds} s`);
      mock.timers.tick(1);
      await translateText('Refused', { to: 'da' });
      assert.equal(b.requests.length, asked + 1, `after ${seconds} s`);
    }
    b.status = 200;
    mock.timers.tick(300_000);
    assert.equal((await translateText('Refused', { to: 'da' })).by, 'google');
    assert.deepEqual(b.session, {});
    // as long as Google asks, and the same for a redirect to the page with the CAPTCHA
    const c = fakeBrowser({ headers: { 'Retry-After': '900' } });
    await translateText('Wait', { to: 'da' });
    assert.equal(c.session.rest.until - Date.now(), 900_000);
    const d = fakeBrowser({ status: 'redirect' });
    assert.equal((await translateText('Moved', { to: 'da' })).by, 'browser');
    assert.equal(d.session.rest.until - Date.now(), 30_000);
  } finally {
    mock.timers.reset();
  }
});

test('the browser downloads its translator once, only after a click or a key', async () => {
  const b = fakeBrowser({ state: 'downloadable', active: false });
  const percents = [];
  let ready = 0;
  const go = () => translateText('To be downloaded', { to: 'sv', onDownload: (p) => percents.push(p), onReady: () => { ready++; } });
  assert.equal(await codeOf(go()), 'browserClick');
  assert.equal(b.created.length, 0);
  b.active = true;
  assert.equal(await codeOf(go()), 'browserDownload');
  b.progress(0.429);
  await assert.rejects(go(), (e) => e.code === 'browserDownload' && errorText(e).endsWith('42%') && e.retryIn > 0);
  assert.deepEqual([percents, b.created.length, ready], [[42], 1, 0]);
  b.finish();
  await new Promise((r) => { setImmediate(r); });
  assert.equal(ready, 1);
  assert.equal((await go()).text, '(To be downloaded)');
  // a download that fails isn't started again
  const c = fakeBrowser({ state: 'downloadable', fails: true });
  assert.equal(await codeOf(translateText('No space', { to: 'fi' })), 'browserDownload');
  c.finish();
  await new Promise((r) => { setImmediate(r); });
  assert.equal(await codeOf(translateText('No space', { to: 'fi' })), 'errRateLimit');
  assert.equal(c.created.length, 1);
});

test('the browser\'s translator: language of the text, lines, blank space', async () => {
  const srcOf = async (text, options) => (await translateText(text, options)).src;
  let b = fakeBrowser({ detected: 'de', reliable: false }); // an Italian browser, not sure of its guess
  assert.equal(await srcOf('Unsure', { to: 'cs', lastDetected: 'fr' }), 'fr');
  assert.equal(await srcOf('A few words', { to: 'en' }), 'it');
  assert.equal(await srcOf('A few words', { to: 'it' }), 'en');
  assert.equal(await srcOf('A sentence which is long enough', { to: 'it' }), 'de');
  assert.equal(await srcOf('\u8eca\u7ad9\u5728\u54ea\u88e1\u5440\u8acb\u554f', { to: 'it' }), 'de', 'a few Chinese characters are a sentence');
  assert.equal(await srcOf('Chosen', { from: 'es', to: 'cs', lastDetected: 'fr' }), 'es');
  b = fakeBrowser({ detected: 'en', reliable: false });
  assert.equal(await srcOf('A few words', { to: 'cs' }), 'en', 'one of the languages of the user');
  b = fakeBrowser({ detected: 'de' });
  assert.equal(await srcOf('Sure', { to: 'cs', lastDetected: 'fr' }), 'de');
  b = fakeBrowser({ detected: 'cs' });
  assert.deepEqual(await translateText('Same', { to: 'cs', lastDetected: 'fr' }), { text: 'Same', src: 'cs', to: 'cs', by: 'browser' });
  assert.equal(b.created.length, 0);
  b = fakeBrowser({ detected: 'zh-TW' });
  await translateText('Codes', { to: 'tl' });
  assert.deepEqual([b.created[0].sourceLanguage, b.created[0].targetLanguage], ['zh-Hant', 'fil']);
  b = fakeBrowser();
  assert.equal((await translateText('One\n\n  Two \nThree', { to: 'ro' })).text, '(One)\n\n  (Two) \n(Three)');
  await translateText('One\n\n  Two \nThree and more', { to: 'ro' });
  assert.deepEqual(b.lines, ['One', 'Two', 'Three', 'Three and more']);
});

test('nobody can translate: Google\'s error, with the time to wait', async () => {
  fakeBrowser({ state: '' }); // a browser without a translator
  await assert.rejects(translateText('a', { to: 'el' }), (e) => e.code === 'errRateLimit' && e.retryIn > 29_000);
  const u = fakeBrowser({ state: 'unavailable' });
  assert.equal(await codeOf(translateText('b', { to: 'el' })), 'errRateLimit');
  u.session.rest.until = Date.now() + 5; // over before the browser answers: there is always a next time
  await assert.rejects(translateText('b', { to: 'el' }), (e) => e.code === 'errRateLimit' && e.retryIn >= 1000);
  fakeBrowser({ state: '', status: 500 });
  await assert.rejects(translateText('c', { to: 'el' }), (e) => e.code === 'errService' && e.retryIn === 0);
  const b = fakeBrowser({ state: 'downloadable', status: 'offline' });
  assert.equal(await codeOf(translateText('d', { to: 'el' })), 'errNetwork');
  assert.equal(b.created.length, 0, 'nothing can be downloaded');
  fakeBrowser({ status: 'offline' });
  assert.equal((await translateText('e', { to: 'el' })).by, 'browser');
  assert.equal(await codeOf(translateText('x'.repeat(MAX_TEXT + 1), { to: 'el' })), 'errTooLong');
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
  const files = ['background.js', 'popup.js', 'popup.html', 'popover.js', 'mic.html', 'mic.js', 'manifest.json', 'lib/translate.js', 'lib/engines.js', 'lib/browser.js', 'lib/i18n.js'].map((f) => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n');
  const used = new Set();
  for (const re of [/\bt\(\s*'([A-Za-z0-9_]+)'/g, /data-i18n(?:-title|-aria|-placeholder)?="([A-Za-z0-9_]+)"/g, /__MSG_([A-Za-z0-9_]+)__/g, /case '(err[A-Za-z]+)'/g]) {
    for (const m of files.matchAll(re)) used.add(m[1]);
  }
  assert.deepEqual([...used].filter((k) => !(k in en)), []);
  const unused = Object.keys(en).filter((k) => !new RegExp(`['"]${k}['"]|__MSG_${k}__`).test(files));
  assert.deepEqual(unused, []);
});
