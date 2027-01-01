// Compares the requests in the web app's code with the ones demo/kernel.js answers, so that a new
// feature does not go missing from the demo unnoticed. Usage: node test/coverage.mjs
import { readFileSync, readdirSync } from 'node:fs';

const at = (path) => new URL(path, import.meta.url).pathname;
const web = at('../../web/src/app/');
const kernel = readFileSync(at('../demo/kernel.js'), 'utf8');
const skipped = JSON.parse(readFileSync(at('../demo/not-in-demo.json'), 'utf8'));
// kernel.js answers these two outside its table.
const answered = ['* house3d/media', '* house3d/media/*', '* house3d/media/*/*', 'POST house3d/*', 'GET events'];
for (const [, route] of kernel.matchAll(/^ {4}'((?:GET|POST|PUT|PATCH|DELETE) [^']+)':/gm)) answered.push(route);

/** Reads a path from the code after /api/v1/, with * for every ${…}. */
function readPath(text, start) {
  let path = '';
  for (let i = start; i < text.length; i++) {
    if (text[i] === '$' && text[i + 1] === '{') {
      let depth = 0;
      for (i++; i < text.length; i++) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}' && --depth === 0) break;
      }
      path += '*';
    } else if (/['"`?\s]/.test(text[i])) break;
    else path += text[i];
  }
  return path;
}

/** In a call, * may be a device key, which has two parts. */
function same(call, route) {
  if (!call.length || !route.length) return call.length === route.length;
  const fits = call[0] === '*' || route[0] === '*' || call[0] === route[0];
  return fits && (same(call.slice(1), route.slice(1)) || (call[0] === '*' && route[1] === '*' && same(call.slice(1), route.slice(2))));
}
const matches = (call, route) => {
  const [method, path] = call.split(' '), [routeMethod, routePath] = route.split(' ');
  return (method === '*' || routeMethod === '*' || method === routeMethod) && same(path.split('/'), routePath.split('/'));
};

const calls = new Map();
for (const file of readdirSync(web, { recursive: true })) {
  if (!file.endsWith('.ts') || file.endsWith('.spec.ts')) continue;
  const text = readFileSync(web + file, 'utf8');
  for (const { index } of text.matchAll(/\/api\/v1\//g)) {
    const path = readPath(text, index + 8);
    if (!path) continue;
    const method = text.slice(Math.max(0, index - 250), index).match(/http\s*\.(get|post|put|patch|delete)(?:<[^;]*>)?\(\s*['"`][^'"`\s]*$/)?.[1].toUpperCase() ?? '*';
    const call = `${method} ${path}`;
    if (!calls.has(call)) calls.set(call, `web/src/app/${file}:${text.slice(0, index).split('\n').length}`);
  }
}

const problems = [];
if (calls.size < 50) problems.push(['site/test/coverage.mjs:1', `found only ${calls.size} requests in the web app, so this check no longer reads its code correctly`]);
for (const [call, place] of calls) {
  if (answered.some((route) => matches(call, route)) || Object.keys(skipped).some((route) => matches(call, route))) continue;
  problems.push([place, `the demo does not answer "${call}". Add it to site/demo/kernel.js, or to site/demo/not-in-demo.json with the reason`]);
}
for (const route of Object.keys(skipped)) {
  if (![...calls.keys()].some((call) => matches(call, route))) problems.push(['site/demo/not-in-demo.json:1', `the web app no longer sends "${route}"; remove it from the list`]);
}
for (const [place, text] of problems) {
  const [file, line] = place.split(':');
  console.error(process.env.GITHUB_ACTIONS ? `::error file=${file},line=${line},title=Missing from the demo::${text}` : `${place}: ${text}`);
}
console.log(problems.length ? `${problems.length} to look at` : `The demo answers the web app's ${calls.size} requests, or says why not`);
process.exit(problems.length ? 1 : 0);
