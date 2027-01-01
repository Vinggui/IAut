// Loaded in the demo's page before the IAut web app. Requests to /api/ are answered by kernel.js
// instead of the network, and the visitor is already signed in as the administrator.
import { createKernel } from './kernel.js';

// Tells the web app to switch off signing out and adding or deleting users (web/src/app/core/demo.ts).
document.documentElement.dataset.iautDemo = '';

const baseUrl = new URL('.', document.baseURI);
const kernel = createKernel({ baseUrl });
/** The web app loads its texts from /assets/, but here it lives in a folder. */
const inFolder = (url) => url.origin === location.origin && url.pathname.startsWith('/assets/') ? new URL(url.pathname.slice(1), baseUrl) : url;
const isApi = (url) => url.origin === location.origin && url.pathname.startsWith('/api/');

// The demo must not install IAut's offline support on this site's address.
delete Navigator.prototype.serviceWorker;

/** The demo's own browser storage, gone after a reload. The real one may hold a hosted IAut's sign-ins for this address. */
function memoryStorage() {
  const items = new Map();
  return {
    getItem: (key) => items.get(String(key)) ?? null, setItem: (key, value) => { items.set(String(key), String(value)); }, removeItem: (key) => { items.delete(String(key)); },
    clear: () => items.clear(), key: (index) => [...items.keys()][index] ?? null, get length() { return items.size; },
  };
}
for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { value: memoryStorage(), configurable: true });

const store = (key, value) => localStorage.setItem(key, value);
store('iaut.systems', JSON.stringify([{ id: 'demo', name: 'Maple Street', url: '', token: 'demo', userName: 'demo' }]));
store('iaut.activeSystem', JSON.stringify('demo'));
store('iaut.embedded', '1');
store('iaut.house3d.view.demo', '3d');

// 404.html sends deep links here, because a static host only knows the demo's first page.
const route = new URLSearchParams(location.search).get('route');
if (route && /^[\w/?=&%.-]*$/.test(route)) history.replaceState(null, '', new URL(route.replace(/^\/+/, ''), baseUrl));

const networkFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : input, document.baseURI);
  if (!isApi(url)) return networkFetch(input, init);
  if (url.pathname.endsWith('/events')) return new Response(kernel.events(init.signal), { headers: { 'content-type': 'text/event-stream' } });
  const { status, body } = await kernel.handle(init.method ?? 'GET', url, init.body ? JSON.parse(init.body) : null);
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
};

const NetworkRequest = window.XMLHttpRequest;
window.XMLHttpRequest = class extends NetworkRequest {
  open(method, address, ...rest) {
    const url = new URL(address, document.baseURI);
    this.demo = isApi(url) ? { method, url, headers: {}, aborted: false } : null;
    if (!this.demo) return super.open(method, inFolder(url).href, ...rest);
    for (const [name, value] of Object.entries({ readyState: 1, status: 0, statusText: '', response: null, responseText: '', responseURL: url.href, responseType: '', timeout: 0 })) this.show(name, value);
  }
  show(name, value) { Object.defineProperty(this, name, { value, configurable: true, writable: true }); }
  setRequestHeader(name, value) { this.demo ? this.demo.headers[name.toLowerCase()] = value : super.setRequestHeader(name, value); }
  getAllResponseHeaders() { return this.demo ? 'content-type: application/json\r\n' : super.getAllResponseHeaders(); }
  getResponseHeader(name) { return this.demo ? (name.toLowerCase() === 'content-type' ? 'application/json' : null) : super.getResponseHeader(name); }
  abort() {
    if (!this.demo) return super.abort();
    this.demo.aborted = true;
  }
  send(data) {
    if (!this.demo) return super.send(data);
    const request = this.demo;
    const size = data instanceof Blob ? data.size : 0;
    void (async () => {
      const [answer] = await Promise.all([
        kernel.handle(request.method, request.url, typeof data === 'string' ? JSON.parse(data) : data ?? null, request.headers['content-type']),
        new Promise((resolve) => setTimeout(resolve, 60 + Math.random() * 90)),
      ]);
      if (request.aborted) return;
      if (size) this.upload.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded: size, total: size }));
      const text = answer.body === null || answer.body instanceof Blob ? '' : JSON.stringify(answer.body);
      this.show('status', answer.status);
      this.show('statusText', 'OK');
      this.show('responseText', text);
      this.show('response', answer.body instanceof Blob ? answer.body
        : this.responseType === 'blob' ? new Blob([text]) : text);
      this.show('readyState', 4);
      for (const type of ['readystatechange', 'load', 'loadend']) this.dispatchEvent(new ProgressEvent(type));
    })();
  }
};

addEventListener('DOMContentLoaded', () => {
  const note = document.createElement('div');
  note.id = 'demo-note';
  note.setAttribute('role', 'note');
  note.innerHTML = `<span><strong>Demo.</strong> A made-up home in this tab only.<span class="more"> Reload to start over.</span></span>
    <a href="${new URL('../', baseUrl).href}">About IAut</a><button type="button" aria-label="Hide this note">✕</button>`;
  note.querySelector('button').onclick = () => note.remove();
  document.body.prepend(note);
});
