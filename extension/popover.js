// Popover with the translation of the selected text, shown above the selection.
// Injected into the page only when "Show translation" is chosen (activeTab permission).
(() => {
  if (window.__quickTranslatorShow) return;

  const send = (msg) => chrome.runtime.sendMessage({ target: 'qt-bg', ...msg });
  let host = null;
  let anchor = null; // selection rectangle in document coordinates (null = top right)
  let request = 0;
  let current = { text: '', to: '', result: '' };

  const ICONS = {
    copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  };

  const CSS = `
    :host { all: initial; }
    .qt {
      box-sizing: border-box; width: max-content; min-width: 240px; max-width: min(400px, calc(100vw - 16px));
      font: 14px/1.45 "Segoe UI", system-ui, -apple-system, sans-serif; color: #111827; background: #fff;
      border: 1px solid #e5e7eb; border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,.22), 0 2px 6px rgba(0,0,0,.08);
      overflow: hidden; animation: qt-in .12s ease-out;
    }
    @keyframes qt-in { from { opacity: 0; transform: translateY(4px); } }
    .head { display: flex; align-items: center; gap: 6px; padding: 6px 6px 6px 12px; border-bottom: 1px solid #eef0f3; background: #f9fafb; }
    .langs { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; color: #6b7280; font-size: 12px; white-space: nowrap; }
    .src { overflow: hidden; text-overflow: ellipsis; }
    select { font: inherit; font-size: 12px; color: #111827; background: #fff; border: 1px solid #d1d5db; border-radius: 6px; padding: 2px 4px; max-width: 150px; }
    button { all: unset; box-sizing: border-box; width: 28px; height: 28px; border-radius: 7px; display: grid; place-items: center; cursor: pointer; color: #6b7280; }
    button:hover { background: #e5e7eb; color: #111827; }
    button:focus-visible { outline: 2px solid #2563eb; }
    svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .body { padding: 10px 12px; max-height: 260px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
    .body.loading { color: #6b7280; font-style: italic; }
    .body.error { color: #b91c1c; }
    .foot { padding: 0 12px 7px; color: #9ca3af; font-size: 11px; }
    button.ok { color: #16a34a; }
    @media (prefers-color-scheme: dark) {
      .qt { color: #f4f4f5; background: #1f1f23; border-color: #34343a; }
      .head { background: #26262b; border-color: #34343a; }
      .langs, button { color: #a1a1aa; }
      select { color: #f4f4f5; background: #18181b; border-color: #3f3f46; }
      button:hover { background: #34343a; color: #f4f4f5; }
      .body.loading { color: #a1a1aa; }
      .body.error { color: #f87171; }
      .foot { color: #71717a; }
    }
  `;

  function close() {
    request++;
    if (host) host.remove();
    host = null;
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', place);
  }

  function onKey(e) {
    if (e.key === 'Escape' && host) {
      e.stopPropagation();
      close();
    }
  }

  /** Above the selection if there's room, otherwise below; always within the visible width. */
  function place() {
    if (!host) return;
    const box = host.shadowRoot.querySelector('.qt');
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    if (!anchor) {
      Object.assign(host.style, { position: 'fixed', top: '12px', left: `${Math.max(8, vw - w - 16)}px` });
      return;
    }
    const top = anchor.top - h - 8 >= window.scrollY + 4 ? anchor.top - h - 8 : anchor.bottom + 8;
    const left = Math.min(Math.max(anchor.left, window.scrollX + 8), window.scrollX + vw - w - 8);
    Object.assign(host.style, { position: 'absolute', top: `${Math.round(top)}px`, left: `${Math.round(Math.max(window.scrollX + 8, left))}px` });
  }

  async function copyText(text, btn, strings) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // Insecure pages (http): copy via a temporary textarea
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
      host.shadowRoot.append(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
    }
    btn.title = ok ? strings.copied : strings.copyFailed;
    btn.classList.toggle('ok', ok);
    setTimeout(() => { btn.title = strings.copy; btn.classList.remove('ok'); }, 1500);
  }

  async function run(root, strings) {
    const id = ++request;
    const body = root.querySelector('.body');
    const src = root.querySelector('.src');
    body.className = 'body loading';
    body.textContent = strings.translating;
    place();
    let r;
    try {
      r = await send({ type: 'translate', text: current.text, to: current.to });
    } catch (e) {
      r = { ok: false, error: (e && e.message) || 'error' };
    }
    if (id !== request || !host) return;
    if (r && r.moved) { // the translation goes on in the popup
      close();
      return;
    }
    if (r && r.ok) {
      current.result = r.text;
      body.className = 'body';
      body.textContent = r.text;
      src.textContent = r.srcName || '';
      src.hidden = !r.srcName;
      root.querySelector('.foot').textContent = r.credits;
    } else {
      current.result = '';
      body.className = 'body error';
      body.textContent = (r && r.error) || 'Error';
    }
    place();
  }

  /** Shows the popover. `anchored` = the selection is in this frame (otherwise top right). */
  window.__quickTranslatorShow = (fallbackText, anchored = true) => {
    const sel = window.getSelection();
    let text = anchored && sel ? sel.toString().trim() : '';
    let rect = null;
    if (text && sel.rangeCount) {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      if (r.width || r.height) rect = r;
    }
    if (!text) text = String(fallbackText || '').trim();
    if (!text) return false;
    close();
    anchor = rect ? { top: rect.top + window.scrollY, bottom: rect.bottom + window.scrollY, left: rect.left + window.scrollX } : null;
    current = { text, to: '', result: '' };

    host = document.createElement('div');
    host.setAttribute('data-quick-translator', '');
    host.style.cssText = 'all: initial; position: absolute; top: 0; left: 0; z-index: 2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style>
      <div class="qt" role="dialog">
        <div class="head">
          <span class="langs"><span class="src" hidden></span><span aria-hidden="true">→</span><select class="to"></select></span>
          <button class="copy">${ICONS.copy}</button>
          <button class="close">${ICONS.close}</button>
        </div>
        <div class="body loading" dir="auto"></div>
        <div class="foot"></div>
      </div>`;
    document.documentElement.append(host);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);

    send({ type: 'popover-init' }).then((init) => {
      if (!host || !init || !init.ok) return;
      const s = init.strings;
      root.querySelector('.qt').setAttribute('lang', s.localeCode || 'en');
      root.querySelector('.qt').setAttribute('aria-label', s.poweredBy);
      const select = root.querySelector('.to');
      select.title = s.targetLang;
      select.setAttribute('aria-label', s.targetLang);
      for (const l of init.languages) select.append(new Option(l.name, l.code));
      select.value = init.to;
      current.to = init.to;
      select.addEventListener('change', () => {
        current.to = select.value; // only for this box: the next one opens in the default language again
        run(root, s);
      });
      const copy = root.querySelector('.copy');
      copy.title = s.copy;
      copy.setAttribute('aria-label', s.copy);
      copy.addEventListener('click', () => { if (current.result) copyText(current.result, copy, s); });
      const x = root.querySelector('.close');
      x.title = s.close;
      x.setAttribute('aria-label', s.close);
      root.querySelector('.foot').textContent = s.poweredBy;
      run(root, s);
    }).catch(() => close());
    root.querySelector('.close').addEventListener('click', close);
    place();
    return true;
  };
})();
