// End-to-end test in a plain Chromium (headless, temporary profile) with Google Translate mocked by a
// local HTTPS server: popup, the browser's translator (simulated) when Google refuses, voice typing (simulated
// speech recognition and microphone), popover above the selected text, popup fallback, languages.
// In real use the popover is injected thanks to the temporary activeTab permission granted by clicking
// the context menu; that click can't be simulated in headless mode, so the test uses a copy of the
// extension with site access and calls the same click handler.
// Usage: node tests/e2e.test.mjs <work-dir>   (requires Chromium and openssl)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CDP, targets, waitFor, wait, EXT_NAME_EXPR } from './cdp.mjs';
import { readMessages } from './i18n-shim.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC_EXT = path.resolve(here, '..', 'extension');
const work = path.resolve(process.argv[2] || 'test-output');
const BROWSER = findBrowser();
const PORT = 8790;
let nextCdpPort = 9350;
fs.mkdirSync(work, { recursive: true });

/** A Chromium downloaded by Playwright or Puppeteer, or the one in BROWSER_PATH. */
function findBrowser() {
  const folders = [
    [process.env.LOCALAPPDATA || '', 'ms-playwright', /^chromium-/, 'chrome-win/chrome.exe'],
    [os.homedir(), '.cache/ms-playwright', /^chromium-/, 'chrome-linux/chrome'],
    [os.homedir(), '.cache/puppeteer/chrome', /^win64-/, 'chrome-win64/chrome.exe'],
    [os.homedir(), '.cache/puppeteer/chrome', /^linux-/, 'chrome-linux64/chrome'],
  ];
  const found = folders.flatMap(([base, folder, name, file]) => {
    const dir = path.join(base, folder);
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => name.test(x)).map((x) => path.join(dir, x, file)) : [];
  });
  const browser = process.env.BROWSER_PATH || found.find((file) => fs.existsSync(file));
  if (!browser) throw new Error('No Chromium found: run "npx playwright install chromium", or set BROWSER_PATH');
  // a new Edge profile signs in with the Windows account by itself and downloads the data of its user
  if (/edge/i.test(path.basename(browser))) throw new Error('This test never runs in Microsoft Edge, which would sign in to a personal account: use a plain Chromium');
  return browser;
}

// Copy of the extension for the test (site access instead of activeTab)
const EXT = path.join(work, 'ext-test');
fs.rmSync(EXT, { recursive: true, force: true });
fs.cpSync(SRC_EXT, EXT, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('<all_urls>');
fs.writeFileSync(path.join(EXT, 'manifest.json'), JSON.stringify(manifest, null, 2));

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

// --------------------------------------------------------------- mock translation service
const keyFile = path.join(work, 'key.pem');
const certFile = path.join(work, 'cert.pem');
if (!fs.existsSync(certFile)) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=translate.googleapis.com',
    '-addext', 'subjectAltName=DNS:translate.googleapis.com,DNS:pages.test', '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
}
const requests = [];
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title>
<style>body{font:16px/1.5 sans-serif;margin:0;padding:8px 24px} #mid{margin-top:480px} .spacer{height:1400px}</style></head>
<body><p id="top">Top of the page</p><p id="mid">Good morning everyone</p><div class="spacer"></div></body></html>`;
const server = https.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, (req, res) => {
  const url = new URL(req.url, 'https://localhost');
  if (url.pathname === '/page.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
    return;
  }
  if (url.pathname !== '/translate_a/single') {
    res.writeHead(404);
    res.end();
    return;
  }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const q = new URLSearchParams(body).get('q') || url.searchParams.get('q') || '';
    const tl = url.searchParams.get('tl');
    requests.push({ method: req.method, q, tl, sl: url.searchParams.get('sl') });
    if (q.includes('RATE')) {
      res.writeHead(429);
      res.end();
      return;
    }
    const src = q.startsWith('DE:') ? 'de' : 'en';
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ sentences: [{ trans: `${tl.toUpperCase()}: ${q}`, orig: q }], src }));
  });
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

// --------------------------------------------------------------- browser (nothing but the mock service can be reached)
async function launch(lang, extraArgs = []) {
  const port = nextCdpPort++;
  const profile = path.join(work, `profile-${lang}${extraArgs.length ? '-extra' : ''}`);
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  const chromium = spawn(BROWSER, [
    '--headless=new', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
    `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
    `--host-resolver-rules=MAP translate.googleapis.com 127.0.0.1:${PORT},MAP pages.test 127.0.0.1:${PORT},MAP * ~NOTFOUND,EXCLUDE 127.0.0.1`,
    '--ignore-certificate-errors', '--disable-quic', '--disable-sync', '--mute-audio', `--lang=${lang}`, '--no-first-run', '--no-default-browser-check', ...extraArgs, 'about:blank',
  ], { stdio: 'ignore' });
  await waitFor(() => fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.ok), { label: 'browser startup' });
  const browser = await CDP.connect((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
  const errors = [];
  browser.on('Runtime.exceptionThrown', (p, sid) => errors.push(`[${sid ? 'page' : 'browser'}] ${p.exceptionDetails.exception ? p.exceptionDetails.exception.description : p.exceptionDetails.text}`));
  const close = async () => {
    try { await browser.send('Browser.close'); } catch { /* already closed */ }
    await new Promise((r) => { chromium.once('exit', r); setTimeout(r, 5000); });
    try { chromium.kill(); } catch { /* already closed */ }
  };
  return { browser, port, errors, close };
}

async function findSw(port, name) {
  return waitFor(async () => {
    for (const tg of (await targets(port)).filter((x) => x.type === 'service_worker')) {
      const c = await CDP.connect(tg.webSocketDebuggerUrl);
      if (await c.eval(EXT_NAME_EXPR).catch(() => '') === name) return { tg, c, extId: new URL(tg.url).host };
      c.close();
    }
    return null;
  }, { label: 'extension service worker' });
}

async function openTab(browser, url, errors) {
  const { targetId } = await browser.send('Target.createTarget', { url });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  await browser.send('Runtime.enable', {}, sessionId);
  // Waits for the requested page (not the tab's initial about:blank) and, for the popup, for the languages to load
  const expr = `location.href.startsWith(${JSON.stringify(url)}) && document.readyState === 'complete'
    && (!location.pathname.endsWith('/popup.html') || document.getElementById('to').options.length > 0)`;
  await waitFor(() => browser.eval(expr, sessionId), { label: url });
  return { targetId, sessionId };
}

/** Opens the popup with a simulated SpeechRecognition (real recognition needs a microphone and a network service). */
const FAKE_SPEECH = `(() => {
  class FakeRecognition {
    constructor() { this.lang = ''; this.continuous = false; this.interimResults = false; }
    start() {
      window.__speech = { lang: this.lang, continuous: this.continuous, interim: this.interimResults, starts: ((window.__speech || {}).starts || 0) + 1 };
      if (window.__speechMode === 'no-speech') {
        setTimeout(() => { this.onerror({ error: 'no-speech' }); this.onend(); }, 50);
        return;
      }
      const result = (text, isFinal) => Object.assign([{ transcript: text }], { isFinal });
      setTimeout(() => this.onresult({ results: [result('Good', false)] }), 50);
      setTimeout(() => this.onresult({ results: [result('Good morning', true)] }), 150);
    }
    stop() { setTimeout(() => this.onend(), 20); }
    abort() { this.stop(); }
  }
  window.SpeechRecognition = FakeRecognition;
  window.webkitSpeechRecognition = FakeRecognition;
})();`;

async function openPopupWithFakeSpeech(browser, extId) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  await browser.send('Runtime.enable', {}, sessionId);
  await browser.send('Page.enable', {}, sessionId);
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_SPEECH }, sessionId);
  const url = `chrome-extension://${extId}/popup.html`;
  await browser.send('Page.navigate', { url }, sessionId);
  await waitFor(() => browser.eval(`location.href.startsWith(${JSON.stringify(url)}) && document.readyState === 'complete' && document.getElementById('to').options.length > 0`, sessionId), { label: 'popup' });
  return { targetId, sessionId };
}

const micState = (browser, sid) => browser.eval(`({ hidden: document.getElementById('btnMic').hidden, on: document.getElementById('btnMic').classList.contains('listening'),
  pressed: document.getElementById('btnMic').getAttribute('aria-pressed'), title: document.getElementById('btnMic').title, hint: document.getElementById('detected').textContent,
  src: document.getElementById('src').value, out: document.getElementById('out').textContent, speech: window.__speech || null })`, sid);

const typeInto = (browser, sid, text) => browser.eval(`(() => { const s = document.getElementById('src'); s.value = ${JSON.stringify(text)}; s.dispatchEvent(new Event('input')); return true; })()`, sid);
const outText = (browser, sid) => browser.eval(`({ text: document.getElementById('out').textContent, cls: document.getElementById('out').className, detected: document.getElementById('detected').textContent, credits: document.getElementById('credits').textContent })`, sid);
const screenshot = async (browser, sid, name) => fs.writeFileSync(path.join(work, name), Buffer.from((await browser.send('Page.captureScreenshot', { format: 'png' }, sid)).data, 'base64'));

/** The translator built into the browser, simulated: with "downloadable", __progress() and __finish() drive the download. */
const setTranslator = (browser, sid, state) => browser.eval(`(() => {
  const translator = { translate: async (line) => 'browser(' + line + ')' };
  globalThis.Translator = ${JSON.stringify(state)} && {
    availability: async () => ${JSON.stringify(state)},
    create: (options) => (${JSON.stringify(state)} === 'available' ? Promise.resolve(translator) : new Promise((resolve) => {
      options.monitor({ addEventListener: (type, fn) => { globalThis.__progress = (loaded) => fn({ loaded, total: 1 }); } });
      globalThis.__finish = () => resolve(translator);
    })),
  };
  return true;
})()`, sid);
const setSelect = (browser, sid, id, value) => browser.eval(`(() => { const s = document.getElementById(${JSON.stringify(id)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change')); return true; })()`, sid);

/** Selects the paragraph and returns its text. */
const selectParagraph = (browser, sid, id) => browser.eval(`(() => {
  const p = document.getElementById(${JSON.stringify(id)});
  p.scrollIntoView({ block: ${JSON.stringify(id === 'top' ? 'start' : 'center')} });
  const r = document.createRange(); r.selectNodeContents(p);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  return p.textContent;
})()`, sid);
const popoverState = (browser, sid, id) => browser.eval(`(() => {
  const h = document.querySelector('[data-quick-translator]');
  if (!h) return { open: false };
  const root = h.shadowRoot; const body = root.querySelector('.body');
  const hr = h.getBoundingClientRect(); const pr = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
  return { open: true, loading: body.classList.contains('loading'), body: body.textContent, src: root.querySelector('.src').textContent,
    to: root.querySelector('.to').value, foot: root.querySelector('.foot').textContent, close: root.querySelector('.close').title,
    above: hr.bottom <= pr.top + 1, below: hr.top >= pr.bottom - 1, inView: hr.left >= 0 && hr.right <= innerWidth };
})()`, sid);

// --------------------------------------------------------------- full run in Italian
async function fullRun() {
  const lang = 'it';
  const M = readMessages(lang);
  const { browser, port, errors, close } = await launch(lang);
  try {
    const sw = await findSw(port, M.extName.message);
    check('Extension loaded', true, `${M.extName.message}, id ${sw.extId}`);
    const menu = await waitFor(() => sw.c.eval(`chrome.contextMenus.update('qt-show-translation', {}).then(() => true, () => false)`), { label: 'menu' }).catch(() => false);
    check('"Show translation" item in the context menu (only with selected text)', menu);

    // --- popup
    const pop = await openTab(browser, `chrome-extension://${sw.extId}/popup.html`, errors);
    const init = await browser.eval(`({ from: document.getElementById('from').value, fromLabel: document.getElementById('from').selectedOptions[0].textContent,
      to: document.getElementById('to').value, toLabel: document.getElementById('to').selectedOptions[0].textContent, ph: document.getElementById('src').placeholder })`, pop.sessionId);
    check('Popup: "Detect language" on the left, browser language on the right', init.from === 'auto' && init.fromLabel === M.detectLanguage.message && init.to === 'it' && init.toLabel === 'Italiano',
      `${init.fromLabel} → ${init.toLabel} · "${init.ph}"`);
    await typeInto(browser, pop.sessionId, 'Hello world');
    let out = await waitFor(async () => { const o = await outText(browser, pop.sessionId); return o.text === 'IT: Hello world' ? o : null; }, { label: 'translation in popup' });
    check('Translates while typing, detected language shown', out.detected === 'Rilevata: Inglese', `${out.text} · ${out.detected}`);
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 680, height: 420, deviceScaleFactor: 1, mobile: false }, pop.sessionId);
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, pop.sessionId);
    await wait(200);
    await screenshot(browser, pop.sessionId, 'popup.png');
    check('POST request with sl=auto and tl=it', requests.some((r) => r.method === 'POST' && r.sl === 'auto' && r.tl === 'it' && r.q === 'Hello world'));
    const sent = () => requests.filter((r) => r.q === 'Hello world' && r.tl === 'it').length;
    const sentBefore = sent();
    await browser.eval('location.reload()', pop.sessionId);
    out = await waitFor(async () => { const o = await outText(browser, pop.sessionId); return o.text === 'IT: Hello world' ? o : null; }, { label: 'popup reopened' });
    await wait(300);
    check('Reopened: the last translation is still there, without asking for it again', sent() === sentBefore && out.detected === 'Rilevata: Inglese', `${sent()} request`);
    await setSelect(browser, pop.sessionId, 'to', 'de');
    out = await waitFor(async () => { const o = await outText(browser, pop.sessionId); return o.text === 'DE: Hello world' ? o : null; }, { label: 'language change' });
    const saved = await browser.eval(`chrome.storage.local.get('to').then((s) => s.to)`, pop.sessionId);
    check('Target language change (remembered)', saved === 'de', out.text);
    await browser.eval(`document.getElementById('btnSwap').click()`, pop.sessionId);
    const swapped = await waitFor(async () => {
      const s = await browser.eval(`({ from: document.getElementById('from').value, to: document.getElementById('to').value, src: document.getElementById('src').value, out: document.getElementById('out').textContent })`, pop.sessionId);
      return s.out === 'EN: DE: Hello world' ? s : null;
    }, { label: 'swap' });
    check('Swap languages (and texts)', swapped.from === 'de' && swapped.to === 'en' && swapped.src === 'DE: Hello world', `${swapped.from} → ${swapped.to}`);
    await setSelect(browser, pop.sessionId, 'from', 'auto');
    await setSelect(browser, pop.sessionId, 'to', 'it');
    // --- Google refuses: the browser's translator takes over, or the popup waits
    await setTranslator(browser, pop.sessionId, '');
    await typeInto(browser, pop.sessionId, 'RATE limit test');
    out = await waitFor(async () => { const o = await outText(browser, pop.sessionId); return o.cls.includes('waiting') ? o : null; }, { label: 'refusal' });
    check('Google refuses and the browser has no translator: a calm message in Italian', out.text === M.errRateLimit.message && !out.cls.includes('error'), out.text);
    await setTranslator(browser, pop.sessionId, 'available');
    await typeInto(browser, pop.sessionId, 'Good morning to all of you\n\nRATE limit test');
    out = await waitFor(async () => { const o = await outText(browser, pop.sessionId); return o.text.startsWith('browser(') ? o : null; }, { label: 'browser translator' });
    check('Then the browser translates, line by line, and the credits say so', out.text === 'browser(Good morning to all of you)\n\nbrowser(RATE limit test)'
      && out.cls === 'out' && out.credits === M.poweredByBrowser.message && out.detected === 'Rilevata: Inglese', `${out.credits} · ${out.detected}`);
    check('Meanwhile Google is left alone', !requests.some((r) => r.q.includes('Good morning to all of you')));
    await screenshot(browser, pop.sessionId, 'popup-browser.png');
    const { rest } = await sw.c.eval(`chrome.storage.session.get('rest')`);
    await sw.c.eval(`chrome.storage.session.set({ rest: { ms: ${rest.ms}, until: Date.now() } })`);
    await typeInto(browser, pop.sessionId, 'Hello again');
    out = await waitFor(async () => { const o = await outText(browser, pop.sessionId); return o.text === 'IT: Hello again' ? o : null; }, { label: 'Google again' });
    check('After the pause Google is asked again', rest.ms === 30000 && out.credits === M.poweredBy.message && !(await sw.c.eval(`chrome.storage.session.get('rest').then((s) => 'rest' in s)`)), out.credits);
    // --- default languages and recently used pairs
    const chips = () => browser.eval(`[...document.querySelectorAll('#recents .chip')].map((c) => c.textContent)`, pop.sessionId);
    const pairNow = () => browser.eval(`document.getElementById('from').value + '>' + document.getElementById('to').value`, pop.sessionId);
    const waitOut = (prefix) => waitFor(async () => { const o = await outText(browser, pop.sessionId); return o.text.startsWith(prefix) ? o : null; }, { label: prefix });
    await setSelect(browser, pop.sessionId, 'from', 'it');
    await setSelect(browser, pop.sessionId, 'to', 'fr');
    await typeInto(browser, pop.sessionId, 'Hello everyone');
    await waitOut('FR: Hello');
    await browser.eval(`document.getElementById('btnDefault').click()`, pop.sessionId);
    await waitOut('IT: Hello');
    let c = await chips();
    const defTitle = await browser.eval(`document.getElementById('btnDefault').title`, pop.sessionId);
    check('"Default languages" button: back to Detect language → Italian', (await pairNow()) === 'auto>it' && await browser.eval(`document.getElementById('btnDefault').disabled`, pop.sessionId), defTitle);
    check('After the change, the "it-fr" chip appears', c[0] === 'it-fr', c.join(' '));
    await browser.eval(`[...document.querySelectorAll('#recents .chip')].find((x) => x.textContent === 'it-fr').click()`, pop.sessionId);
    await waitOut('FR: Hello');
    c = await chips();
    check('The "it-fr" chip restores Italian → French (and is hidden while that pair is active)', (await pairNow()) === 'it>fr' && !c.includes('it-fr'), c.join(' '));
    for (const l of ['de', 'es', 'pt', 'ru', 'ja', 'ko', 'nl', 'pl', 'sv', 'tr', 'el', 'cs']) {
      await setSelect(browser, pop.sessionId, 'to', l);
      await waitOut(`${l.toUpperCase()}: Hello`);
    }
    c = await chips();
    check('At most 10 recent pairs, most recent first', c.length === 10 && c[0] === 'it-el' && !c.includes('it-cs'), c.join(' '));
    await browser.eval('location.reload()', pop.sessionId);
    await waitFor(() => browser.eval(`document.readyState === 'complete' && document.querySelectorAll('#recents .chip').length > 0`, pop.sessionId), { label: 'popup reload' });
    const c2 = await chips();
    check('Recent pairs remembered on reopening', c2.join() === c.join(), `${c2.length} chips`);
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 680, height: 420, deviceScaleFactor: 1, mobile: false }, pop.sessionId);
    await wait(300);
    await screenshot(browser, pop.sessionId, 'popup-recents.png');
    await browser.eval(`document.getElementById('btnDefault').click()`, pop.sessionId);

    await typeInto(browser, pop.sessionId, '');
    // a pair that never translated anything doesn't become a chip
    await waitOut(M.resultPlaceholder.message);
    await setSelect(browser, pop.sessionId, 'to', 'ko');
    await wait(300);
    await browser.eval(`document.getElementById('btnDefault').click()`, pop.sessionId);
    await wait(300);
    c = await chips();
    check('Languages changed without translating: back to the defaults, no chip saved', (await pairNow()) === 'auto>it' && !c.includes('auto-ko'), c.slice(0, 3).join(' '));
    // a pair that translated something, even if the text was then deleted and the popup closed, does
    await setSelect(browser, pop.sessionId, 'to', 'uk');
    await typeInto(browser, pop.sessionId, 'Hello');
    await waitOut('UK: Hello');
    await typeInto(browser, pop.sessionId, '');
    await waitOut(M.resultPlaceholder.message);
    await browser.eval('location.reload()', pop.sessionId);
    await waitFor(() => browser.eval(`document.readyState === 'complete' && document.getElementById('to').value === 'uk'`, pop.sessionId), { label: 'popup reopened' });
    await wait(300);
    await browser.eval(`document.getElementById('btnDefault').click()`, pop.sessionId);
    await wait(300);
    c = await chips();
    check('Pair used, text deleted, popup closed and reopened: the chip is saved when leaving it', (await pairNow()) === 'auto>it' && c[0] === 'auto-uk', c.slice(0, 3).join(' '));
    // --- voice typing without microphone permission: an extension tab asks for it
    const mic0 = await micState(browser, pop.sessionId);
    check('Microphone button with the language that will be recognized', !mic0.hidden && mic0.title === M.voiceStart.message.replace('$1', 'Italiano'), mic0.title);
    await browser.send('Browser.setPermission', { permission: { name: 'microphone' }, setting: 'denied' });
    const beforeMic = new Set((await targets(port)).map((x) => x.id));
    await browser.eval(`document.getElementById('btnMic').click()`, pop.sessionId);
    const micTarget = await waitFor(async () => (await targets(port)).find((x) => !beforeMic.has(x.id) && x.url.endsWith('/mic.html')), { label: 'microphone page' });
    const { sessionId: micSid } = await browser.send('Target.attachToTarget', { targetId: micTarget.id, flatten: true });
    const micPage = await waitFor(async () => {
      const m = await browser.eval(`({ title: document.title, state: document.getElementById('state').textContent, settings: !document.getElementById('btnSettings').hidden })`, micSid);
      return m.state === M.micDenied.message ? m : null;
    }, { label: 'microphone page state' });
    const flag = await sw.c.eval(`chrome.storage.session.get('voiceAfterGrant').then((s) => typeof s.voiceAfterGrant)`);
    check('No microphone permission: a translated extension tab asks for it (blocked here, with a link to the settings)',
      micPage.title === M.micTitle.message && micPage.settings && flag === 'number', micPage.state);
    await browser.send('Target.closeTarget', { targetId: micTarget.id });
    await sw.c.eval(`chrome.storage.session.remove('voiceAfterGrant')`);
    await browser.send('Target.closeTarget', { targetId: pop.targetId });

    // --- popover above the selected text
    const page = await openTab(browser, 'https://pages.test/page.html', errors);
    const tabId = await waitFor(() => sw.c.eval(`chrome.tabs.query({}).then((ts) => (ts.find((x) => (x.url || '').includes('pages.test/page.html')) || {}).id)`), { label: 'tab' });
    // languages changed in the popup must not affect the box on the page
    await sw.c.eval(`chrome.storage.local.set({ from: 'auto', to: 'de' })`);
    const sel = await selectParagraph(browser, page.sessionId, 'mid');
    const how = await sw.c.eval(`__quickTranslatorMenuClick({ menuItemId: 'qt-show-translation', selectionText: ${JSON.stringify(sel)}, frameId: 0 }, { id: ${tabId} })`);
    let pv = await waitFor(async () => { const s = await popoverState(browser, page.sessionId, 'mid'); return s.open && !s.loading ? s : null; }, { label: 'popover' });
    check('"Show translation": popover in the default language (not the popup\'s), above the selected text', how === 'popover' && pv.body === 'IT: Good morning everyone' && pv.above && pv.inView,
      `${pv.src} → ${pv.to}: ${pv.body}`);
    check('Popover: detected language, credits and X button', pv.src === 'Inglese' && pv.foot === M.poweredBy.message && pv.close === M.close.message);
    await screenshot(browser, page.sessionId, 'popover.png');
    await browser.eval(`(() => { const s = document.querySelector('[data-quick-translator]').shadowRoot.querySelector('.to'); s.value = 'fr'; s.dispatchEvent(new Event('change')); return true; })()`, page.sessionId);
    pv = await waitFor(async () => { const s = await popoverState(browser, page.sessionId, 'mid'); return s.body === 'FR: Good morning everyone' ? s : null; }, { label: 'language in popover' });
    const prefsAfter = await sw.c.eval(`chrome.storage.local.get('to').then((s) => s.to)`);
    check('Target language changed from the popover, without touching the popup\'s languages', pv.to === 'fr' && prefsAfter === 'de', prefsAfter);
    await browser.eval(`document.querySelector('[data-quick-translator]').shadowRoot.querySelector('.close').click()`, page.sessionId);
    pv = await popoverState(browser, page.sessionId, 'mid');
    check('The popover closes with the X', !pv.open);
    // text at the top of the page: the popover goes below; Esc closes it
    const selTop = await selectParagraph(browser, page.sessionId, 'top');
    await sw.c.eval(`__quickTranslatorMenuClick({ menuItemId: 'qt-show-translation', selectionText: ${JSON.stringify(selTop)}, frameId: 0 }, { id: ${tabId} })`);
    pv = await waitFor(async () => { const s = await popoverState(browser, page.sessionId, 'top'); return s.open && !s.loading ? s : null; }, { label: 'popover at top' });
    check('With no room above, the popover goes below the selection, again in the default language', pv.below && pv.body === 'IT: Top of the page' && pv.to === 'it');
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, page.sessionId);
    await wait(200);
    check('The popover also closes with Esc', !(await popoverState(browser, page.sessionId, 'top')).open);

    // --- Google refuses the text of the popover: the translation goes on in the popup, in the language of the popover
    await browser.eval(`document.getElementById('mid').textContent = 'RATE from the page'`, page.sessionId);
    await sw.c.eval(`globalThis.realOpenPopup = chrome.action.openPopup; chrome.action.openPopup = async () => { throw new Error('no toolbar here'); }; 0`);
    const beforeMove = new Set((await targets(port)).map((x) => x.id));
    const selRate = await selectParagraph(browser, page.sessionId, 'mid');
    await sw.c.eval(`__quickTranslatorMenuClick({ menuItemId: 'qt-show-translation', selectionText: ${JSON.stringify(selRate)}, frameId: 0 }, { id: ${tabId} })`);
    const movedTarget = await waitFor(async () => (await targets(port)).find((x) => !beforeMove.has(x.id) && x.url.includes('/popup.html')), { label: 'popup taking over' });
    const { sessionId: moved } = await browser.send('Target.attachToTarget', { targetId: movedTarget.id, flatten: true });
    await browser.send('Runtime.enable', {}, moved);
    out = await waitFor(async () => { const o = await outText(browser, moved); return o.cls.includes('waiting') || o.cls.includes('error') ? o : null; }, { label: 'popup taking over: message' });
    const movedText = await browser.eval(`({ src: document.getElementById('src').value, pair: document.getElementById('from').value + '>' + document.getElementById('to').value })`, moved);
    check('Refused text of the popover: the popover closes and the popup opens with it', movedText.src === 'RATE from the page' && movedText.pair === 'auto>it'
      && !(await popoverState(browser, page.sessionId, 'mid')).open && !out.cls.includes('error'), `${movedText.pair} · ${out.text}`);
    // the browser downloads its translator only after a click: here a real one, sent by the test
    await setTranslator(browser, moved, 'downloadable');
    await browser.eval(`document.getElementById('src').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true })), true`, moved);
    const button = await waitFor(() => browser.eval(`(() => { const b = document.querySelector('#out .btn'); if (!b) return null;
      const r = b.getBoundingClientRect(); return { text: b.textContent, message: b.previousSibling.textContent, x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`, moved), { label: 'button' });
    check('To download it, the browser needs a click: a message with a button', button.message === M.browserClick.message && button.text === M.browserUse.message, button.text);
    await screenshot(browser, moved, 'popup-click.png');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await browser.send('Input.dispatchMouseEvent', { type, x: button.x, y: button.y, button: 'left', clickCount: 1 }, moved);
    }
    const percent = (n) => M.browserDownload.message.replace('$1', String(n));
    await waitFor(async () => (await outText(browser, moved)).text === percent(0), { label: 'download started' });
    await browser.eval('__progress(0.42), true', moved);
    out = await outText(browser, moved);
    check('The click starts the download, with its progress', out.text === percent(42) && out.cls.includes('waiting') && out.credits === '', out.text);
    await screenshot(browser, moved, 'popup-download.png');
    await browser.eval('__finish(), true', moved);
    out = await waitFor(async () => { const o = await outText(browser, moved); return o.text.startsWith('browser(') ? o : null; }, { label: 'translation after the download' });
    check('And then the translation appears by itself', out.text === 'browser(RATE from the page)' && out.credits === M.poweredByBrowser.message, `${out.text} · ${out.credits}`);
    await browser.send('Target.closeTarget', { targetId: movedTarget.id });
    await sw.c.eval(`chrome.action.openPopup = realOpenPopup; chrome.storage.session.remove('rest')`);

    // --- page where the popover can't be injected: the translator opens with the text
    await browser.send('Target.createTarget', { url: 'chrome://version' });
    // Internal page URLs aren't visible to the extension: it's the newly opened active tab
    await wait(500);
    const internalTab = await waitFor(() => sw.c.eval(`chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([x]) => x && !(x.url || '').includes('pages.test') ? x.id : null)`), { label: 'internal page' });
    const before = new Set((await targets(port)).map((x) => x.id));
    const how2 = await sw.c.eval(`__quickTranslatorMenuClick({ menuItemId: 'qt-show-translation', selectionText: 'Hello everyone', frameId: 0 }, { id: ${internalTab} })`);
    const popupTarget = await waitFor(async () => (await targets(port)).find((x) => !before.has(x.id) && x.url.includes('/popup.html')), { label: 'translator opened' });
    const { sessionId: p2 } = await browser.send('Target.attachToTarget', { targetId: popupTarget.id, flatten: true });
    const r2 = await waitFor(async () => {
      const s = await browser.eval(`({ src: document.getElementById('src').value, out: document.getElementById('out').textContent })`, p2);
      return s.out === 'IT: Hello everyone' ? s : null;
    }, { label: 'text in translator' });
    check('Protected pages: the translator opens with the text, translated into the default language', r2.src === 'Hello everyone', `${how2}: ${r2.out}`);
    check('No JavaScript errors', errors.length === 0, errors.slice(0, 3).join(' / '));
  } catch (e) {
    check('Italian test run', false, e.message);
  } finally {
    await close();
  }
}

// --------------------------------------------------------------- voice typing with a (fake) microphone
async function voiceRun() {
  const M = readMessages('en');
  const { browser, port, errors, close } = await launch('en-US', ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']);
  try {
    const sw = await findSw(port, M.extName.message);
    // the permission page: access granted
    const micTab = await openTab(browser, `chrome-extension://${sw.extId}/mic.html`, errors);
    const granted = await waitFor(async () => {
      const st = await browser.eval(`document.getElementById('state').textContent`, micTab.sessionId);
      return st === M.micGranted.message ? st : null;
    }, { label: 'microphone granted' });
    check('Permission page: microphone access granted', !!granted, granted);
    await browser.send('Target.closeTarget', { targetId: micTab.targetId });

    const pop = await openPopupWithFakeSpeech(browser, sw.extId);
    let m = await micState(browser, pop.sessionId);
    check('Voice typing: button shown, browser language when the source is "Detect language"', !m.hidden && m.title === 'Voice typing (English)', m.title);
    await browser.eval(`document.getElementById('btnMic').click()`, pop.sessionId);
    m = await waitFor(async () => { const x = await micState(browser, pop.sessionId); return x.src === 'Good morning' && x.out === 'EN: Good morning' ? x : null; }, { label: 'dictated text translated' });
    check('Speaking writes the text and translates it', m.on && m.pressed === 'true' && m.hint === M.voiceListening.message && m.title === M.voiceStop.message
      && m.speech.lang === 'en-US' && m.speech.continuous && m.speech.interim, `${m.src} → ${m.out} · ${m.speech.lang}`);
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 680, height: 420, deviceScaleFactor: 1, mobile: false }, pop.sessionId);
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, pop.sessionId);
    await wait(200);
    await screenshot(browser, pop.sessionId, 'popup-voice.png');
    await browser.eval(`document.getElementById('btnMic').click()`, pop.sessionId);
    m = await waitFor(async () => { const x = await micState(browser, pop.sessionId); return !x.on ? x : null; }, { label: 'voice typing stopped' });
    check('Pressing the button again stops listening', m.pressed === 'false' && (m.hint === '' || m.hint.startsWith('Detected')), m.hint);
    // spoken text is added after the existing text, in the chosen source language
    await setSelect(browser, pop.sessionId, 'from', 'fr');
    await typeInto(browser, pop.sessionId, 'Bonjour');
    await browser.eval(`document.getElementById('btnMic').click()`, pop.sessionId);
    m = await waitFor(async () => { const x = await micState(browser, pop.sessionId); return x.src === 'Bonjour Good morning' ? x : null; }, { label: 'text appended' });
    check('Dictation is appended to the existing text, recognized in the source language', m.speech.lang === 'fr-FR' && m.title === M.voiceStop.message, `${m.src} · ${m.speech.lang}`);
    // typing takes over
    await typeInto(browser, pop.sessionId, 'Typed');
    m = await waitFor(async () => { const x = await micState(browser, pop.sessionId); return !x.on ? x : null; }, { label: 'stopped by typing' });
    check('Typing stops voice typing', m.src === 'Typed');
    // errors are shown in the hint
    await browser.eval(`window.__speechMode = 'no-speech'; document.getElementById('btnMic').click(); true`, pop.sessionId);
    m = await waitFor(async () => { const x = await micState(browser, pop.sessionId); return x.hint === M.voiceNoSpeech.message ? x : null; }, { label: 'no-speech message' });
    check('"No speech" error shown, then the button is off again', !m.on, m.hint);
    await browser.send('Target.closeTarget', { targetId: pop.targetId });
    // just after granting access from the permission page, the translator starts listening on its own
    await sw.c.eval(`chrome.storage.local.set({ from: 'auto' }).then(() => chrome.storage.session.set({ voiceAfterGrant: Date.now(), lastText: '' }))`);
    const pop2 = await openPopupWithFakeSpeech(browser, sw.extId);
    m = await waitFor(async () => { const x = await micState(browser, pop2.sessionId); return x.src === 'Good morning' ? x : null; }, { label: 'automatic start' });
    const flagLeft = await sw.c.eval(`chrome.storage.session.get('voiceAfterGrant').then((s) => 'voiceAfterGrant' in s)`);
    check('After granting access the translator starts listening by itself (once)', m.on && m.speech.starts === 1 && !flagLeft, m.src);
    check('No JavaScript errors (voice typing)', errors.length === 0, errors.slice(0, 3).join(' / '));
  } catch (e) {
    check('Voice typing run', false, e.message);
  } finally {
    await close();
  }
}

// --------------------------------------------------------------- other UI languages
// Browser language -> expected UI translation (English if missing) and default target language
async function languagesRun() {
  for (const [lang, locale, target] of [['en-US', 'en', 'en'], ['es', 'es', 'es'], ['fr', 'fr', 'fr'], ['de', 'de', 'de'], ['ja', 'en', 'ja'], ['pt-BR', 'en', 'pt']]) {
    const M = readMessages(locale);
    const { browser, port, close } = await launch(lang);
    try {
      const sw = await findSw(port, M.extName.message);
      const pop = await openTab(browser, `chrome-extension://${sw.extId}/popup.html`, []);
      const s = await browser.eval(`({ title: document.title, auto: document.getElementById('from').options[0].textContent, to: document.getElementById('to').value, ph: document.getElementById('src').placeholder, lang: document.documentElement.lang })`, pop.sessionId);
      await typeInto(browser, pop.sessionId, 'Hello world');
      const out = await waitFor(async () => { const o = await outText(browser, pop.sessionId); return o.text.endsWith(': Hello world') ? o : null; }, { label: 'translation' });
      check(`[${lang}] UI in "${locale}", target language "${target}"`, s.title === M.extName.message && s.auto === M.detectLanguage.message
        && s.ph === M.sourcePlaceholder.message && s.lang === locale && s.to === target && out.text === `${target.toUpperCase()}: Hello world`,
      `${s.auto} → ${s.to} · ${out.text}`);
    } catch (e) {
      check(`[${lang}] run`, false, e.message);
    } finally {
      await close();
    }
  }
}

await Promise.all([fullRun(), voiceRun(), languagesRun()]);
server.close();
const failed = checks.filter((c) => !c.ok).length;
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
