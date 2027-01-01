---
applyTo: "site/**"
---

# Reviewing the website and its demo

`site/` is a static website. Its demo is the real web app from `web/`, unchanged, running against a pretend server inside the visitor's browser. There is no backend, no real device and no real account.

## Different on purpose, do not report

- `site/demo/main.js` replaces `fetch`, `XMLHttpRequest`, `localStorage` and `sessionStorage`, and removes `navigator.serviceWorker`. That is how the app runs without a server.
- The visitor is always signed in as an administrator. `web/src/app/core/demo.ts` is on only in the demo, and there the web app disables signing out, the login page, and adding or deleting users. It is not a security check; the server makes those. The token `demo`, the invitation code and every name, device and address in `site/demo/home.js` are made up.
- `site/demo/kernel.js` has no authentication, rate limits, audit log or database. State lives in memory and a reload starts over.
- `site/demo/assistant.js` recognises a few phrases with regular expressions in place of a language model.
- Features that need outside services (speech, Telegram, scan analysis) answer with an error that says so.
- `donations.enabled` is `false` until there is somewhere to donate.

## Still a bug, please report

- The demo behaves differently from the kernel (`internal/`) in something a visitor can see: AI safety levels, confirmations, validation messages, the order in which a rule's blocks run, or settings that are lost after saving.
- Anything leaves the browser, or changes storage that a real IAut on the same address could use.
- Real personal data: addresses, keys, device names, scans or accounts.
- A statement on the website that the code does not support.
- Broken keyboard use, unreadable text, or a page that fails without WebGL.
