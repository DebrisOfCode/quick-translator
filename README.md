# Quick Translator

A small **Microsoft Edge** extension (it should also work in other Chromium-based browsers, Chrome 116+)
for translating text without leaving the page.

- **Popup translator**: type or paste text on the left (the language is detected automatically) and read the
  translation on the right, in your browser's language by default. It translates as you type; you can change
  both languages, swap them, copy the result or open the same text in Google Translate.
  A button next to the Google Translate one restores the default languages (*Detect language* → your
  browser's language), and the last 10 language pairs you translated with appear beside it as buttons
  (e.g. `it-fr`) to switch back with one click. A pair is added when you leave it, and only if it translated
  something (even if you deleted the text or closed the popup in between).
- **Voice typing**: press the microphone button under the source text and speak; the words appear as you
  talk and are translated like typed text. Speech is recognized in the source language (or, with
  *Detect language*, in the last detected language or your browser's language). The first time, a tab asks
  for microphone access; once granted, the translator reopens and starts listening.
- **“Show translation”**: select text on any page, right-click and choose *Show translation*. A small box with
  the translation appears right above the selection (below it when there's no room), with the detected
  language, a menu to change the target language, a copy button and an **×** to close it (Esc works too).
  It always translates into your browser's language: the languages chosen in the popup don't change it, and a
  language picked in the box applies to that box only. On pages where extensions can't add anything (browser
  pages, the extension store, PDFs), the translator opens instead, with the selected text already filled in and
  the default languages selected.
- **When Google refuses**: its free service accepts a limited number of requests. The extension sends as few as it
  can, and when Google refuses anyway, or can't be reached, the translator built into the browser (Edge 148+,
  Chrome 138+) takes over; the line at the bottom says who translated. The first time, the browser downloads what
  it needs for each pair of languages. It may mistake the language of just a few words: if so, choose it in the menu
  on the left. Google is asked again after a while: from 30 seconds to 5 minutes, or later if it says so. In older
  browsers the translation resumes by itself as soon as Google accepts it. From the box on the page, the
  translation goes on in the popup.
- **Languages**: the interface is in English, Italian, Spanish, French and German; any other browser language
  falls back to English. More than 130 languages can be translated.

## Installation

1. Download the zip of the latest version from [Releases](https://github.com/DebrisOfCode/quick-translator/releases)
   and extract it (right-click → *Extract All…*) into a folder you'll keep: the browser loads the extension
   from there. You can also clone this repository and use its `extension` folder.
2. Open `edge://extensions` (in Chrome: `chrome://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and select the extracted folder (the one that contains `manifest.json`).
4. Optional: pin **Quick Translator** to the toolbar from the extensions menu.

To update, replace the files in that folder and press **Reload** on the extension's card.

## Privacy

Translations are made by **Google Translate**: the text you translate (and only that text) is sent to
`translate.googleapis.com`. When the browser's own translator is used instead, the text stays on your computer.
The extension has no access to the pages you visit until you choose *Show translation* (it uses the `activeTab`
permission, valid only for that tab and that click). The chosen languages are stored in the browser's extension
storage; the last text typed in the popup, with its translation, is kept there only until you close the browser.

Voice typing uses the browser's built-in speech recognition (the Web Speech API): while the microphone
button is on, the browser sends the audio to its speech service (Google's in Chrome, Microsoft's in Edge) and
the extension only receives the recognized text. The microphone is never used otherwise, and access can be
revoked at any time from the browser's site settings.

| Permission | Used for |
|---|---|
| `contextMenus` | The *Show translation* entry when text is selected |
| `activeTab`, `scripting` | Showing the translation box on the page you clicked, only when you ask for it |
| `storage` | Remembering the languages and the last text |
| `translate.googleapis.com` | Sending the text to translate |
| Microphone (asked by the browser, not in the manifest) | Voice typing, only while the microphone button is on |

## Translations

The interface texts live in `extension/_locales/<language>/messages.json` and are loaded with `chrome.i18n`;
English (`en`) is the default and the fallback for missing languages and missing strings.

To add a language, copy `extension/_locales/en/messages.json` to `extension/_locales/<code>/messages.json`
(for example `pt_BR`), translate the `message` values and keep the placeholders (`$1`, `$2`).
`npm run test:unit` checks that every language has the same keys and placeholders as English, and
`npm run test:e2e` loads the extension in Chromium with several interface languages.

## Development

Requirements: **Node.js 22+**; the end-to-end test also needs `openssl` and a plain **Chromium**
(`npx playwright install chromium`, or set `BROWSER_PATH`). It never runs in Microsoft Edge, where a new profile
signs in with the Windows account by itself. There are no npm dependencies.

```
npm run test:unit   # requests, service responses, errors, the browser's translator, languages, translations of the interface
npm run test:e2e    # headless Chromium with a simulated translation service: popup, refusals, voice typing, page box, languages
npm run icons       # regenerates the icons
```

## Disclaimer

This project is not affiliated with Google or Microsoft. Translations are provided by Google Translate's public
web endpoint, which may change or limit requests at any time.

## License

[MIT](LICENSE) © 2026 DebrisOfCode
