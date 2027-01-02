// Builds the website into dist/: the front page, and the demo made from the real web app.
// Usage: node build.mjs [--keep-app]   (--keep-app reuses the web app from the last build)
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const here = (path) => new URL(path, import.meta.url).pathname;
const read = (path) => readFileSync(here(path), 'utf8');
const data = (path) => JSON.parse(read(path));
const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const html = (text) => ({ html: text });

const out = here('dist/'), app = here('../web/dist/local-frontend/browser/');
if (!process.argv.includes('--keep-app') || !existsSync(app)) {
  execFileSync('npx', ['ng', 'build', '--configuration', 'production'], { cwd: here('../web'), stdio: 'inherit' });
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out + 'demo', { recursive: true });

// Front page
const site = data('content/site.json'), house = data('house/house.json'), { drivers } = data('content/registry.json');
const groups = { bundled: 'Built in', official: 'By IAut', experimental: 'Experimental', community: 'Community' };
for (const driver of drivers) {
  if (!groups[driver.group]) throw new Error(`registry.json: "${driver.name}" has an unknown group`);
  for (const key of ['name', 'repository', 'summary', 'checked']) if (!driver[key]) throw new Error(`registry.json: "${driver.name}" has no ${key}`);
}
const registry = drivers.map((driver) => {
  const place = escape(driver.repository + (driver.path ? '/' + driver.path : ''));
  const url = `https://github.com/${driver.repository}${driver.path ? '/tree/main/' + driver.path : ''}`;
  return { ...driver, groupName: groups[driver.group], licenseText: driver.license ? ' · ' + driver.license : '',
    link: html(driver.public ? `<a href="${escape(url)}">${place}</a>` : `<span>${place}</span><small>Private repository</small>`) };
});
const screens = data('content/screens.json').map((screen, i) => ({ ...screen, selected: i === 0, tabindex: i ? -1 : 0, hidden: html(i ? ' hidden' : '') }));
const flows = data('content/flows.json').map((flow, i) => ({ ...flow, selected: i === 0, tabindex: i ? -1 : 0, hidden: html(i ? ' hidden' : ''),
  steps: html(flow.steps.map(([at, text]) => `<li data-at="${at}">${escape(text)}</li>`).join('')) }));
// Community always has its button, to invite the first one.
const shownGroups = Object.entries(groups).filter(([id]) => id === 'community' || drivers.some((driver) => driver.group === id)).map(([id, name]) => ({ id, name }));
const lists = { screens, registry, flows, groups: shownGroups, ready: drivers.filter((driver) => driver.ready),
  features: data('content/features.json').map((feature) => ({ ...feature, items: html(feature.items.map((item) => `<li>${escape(item)}</li>`).join('')) })) };
const flags = { repositoryPublic: site.repositoryPublic, donations: site.donations.enabled };
const values = { repository: site.repository, donationUrl: site.donations.url, logo: html(read('src/logo.svg')),
  codeGo: read('content/examples/go/main.go').trim(), codePython: read('content/examples/python/driver.py').trim(),
  communityHidden: html(drivers.some((driver) => driver.group === 'community') ? ' hidden' : '') };
const fill = (text, from) => text.replace(/{{(\w+)}}/g, (_, key) => {
  if (!(key in from)) throw new Error(`page: nothing called "${key}"`);
  return from[key]?.html ?? escape(from[key]);
});
for (const [name, own] of Object.entries({ 'index.html': { home: '', here: '' }, 'architecture.html': { home: './', here: html(' aria-current="page"') } })) {
  const text = read('src/' + name).replace(/{{(header|footer)}}\n/g, (_, part) => read(`src/${part}.html`));
  writeFileSync(out + name, fill(text
    .replace(/{{#each (\w+)}}([\s\S]*?){{\/each}}/g, (_, list, body) => lists[list].map((item) => fill(body, { ...values, ...own, ...item })).join('\n'))
    .replace(/{{#(\w+)}}([\s\S]*?){{\/\1}}/g, (_, flag, body) => (flags[flag] ? body : '')), { ...values, ...own }));
}
cpSync(here('src/404.html'), out + '404.html');
cpSync(here('src/screens'), out + 'screens', { recursive: true });
cpSync(here('../web/src/favicon.ico'), out + 'favicon.ico');
cpSync(here('house/' + house.model), out + house.model);
writeFileSync(out + '.nojekyll', '');

const options = { bundle: true, minify: true, target: 'es2022', logLevel: 'warning' };
await build({ ...options, entryPoints: { site: here('src/site.js'), architecture: here('src/architecture.js') }, outdir: out, loader: { '.svg': 'text' }, format: 'esm', splitting: true, chunkNames: 'chunk-[hash]' });
await build({ ...options, entryPoints: { site: here('src/site.css') }, outdir: out, loader: { '.woff2': 'file' }, external: ['poster.webp'] });
cpSync(here('src/poster.webp'), out + 'poster.webp');

// Demo: the built web app, with its server replaced by demo/kernel.js
cpSync(app, out + 'demo', { recursive: true });
for (const file of readdirSync(out + 'demo')) if (/^(ngsw|safety-worker|worker-basic|manifest)/.test(file)) rmSync(out + 'demo/' + file);
await build({ ...options, entryPoints: { kernel: here('demo/main.js') }, outdir: out + 'demo', format: 'iife' });
cpSync(here('demo/demo.css'), out + 'demo/demo.css');
cpSync(here('house/' + house.model), out + 'demo/' + house.model);
const index = readFileSync(out + 'demo/index.html', 'utf8');
const replace = (text, from, to) => { if (!text.match(from)) throw new Error(`demo: ${from} not found in the web app's page`); return text.replace(from, to); };
let demo = replace(index, /<base href="[^"]*">/, `<base href="./">
  <script>document.querySelector('base').href = new URL('.', location.href).href</script>
  <script src="kernel.js"></script>
  <link rel="stylesheet" href="demo.css">`);
demo = replace(demo, /\s*<link rel="manifest"[^>]*>/, '');
demo = replace(demo, /<title>[^<]*<\/title>/, '<title>IAut demo</title>\n  <meta name="robots" content="noindex">');
writeFileSync(out + 'demo/index.html', demo);
console.log('Built site/dist');
