// Compares the requests in the web app's code with the ones demo/kernel.js answers, so that a new
// feature does not go missing from the demo unnoticed. Usage: node test/coverage.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const at = (path) => new URL(path, import.meta.url).pathname;
const web = at('../../web/src/app/');
const ts = createRequire(at('../../web/package.json'))('typescript');
const kernel = readFileSync(at('../demo/kernel.js'), 'utf8');
const skipped = JSON.parse(readFileSync(at('../demo/not-in-demo.json'), 'utf8'));
// kernel.js answers these two outside its table.
const answered = ['* house3d/media', '* house3d/media/*', '* house3d/media/*/*', 'POST house3d/*', 'GET events'];
for (const [, route] of kernel.matchAll(/^ {4}'((?:GET|POST|PUT|PATCH|DELETE) [^']+)':/gm)) answered.push(route);

/** In a call, * may be a device key, which has two parts. */
function same(call, route) {
  if (!call.length || !route.length) return call.length === route.length;
  const fits = call[0] === '*' || route[0] === '*' || call[0] === route[0];
  return fits && (same(call.slice(1), route.slice(1)) || (call[0] === '*' && route[1] === '*' && same(call.slice(1), route.slice(2))));
}
const matches = (call, route) => {
  const [method, path] = call.split(' '), [routeMethod, routePath] = route.split(' ');
  return (routeMethod === '*' || method === routeMethod) && same(path.split('/'), routePath.split('/'));
};

const VERBS = ['get', 'post', 'put', 'patch', 'delete'];
const calls = new Map(), unclear = [];
for (const name of readdirSync(web, { recursive: true })) {
  // reasoning-request.service.ts passes on requests that are read where they are made.
  if (!name.endsWith('.ts') || name.endsWith('.spec.ts') || name.endsWith('reasoning-request.service.ts')) continue;
  const file = ts.createSourceFile(name, readFileSync(web + name, 'utf8'), ts.ScriptTarget.Latest, true);
  const nodes = [];
  (function visit(node) { nodes.push(node); ts.forEachChild(node, visit); })(file);
  const place = (node) => `web/src/app/${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;

  const join = (parts) => parts.reduce((texts, options) => texts.flatMap((text) => options.map((option) => text + option)), ['']);
  const returned = (body) => (ts.isBlock(body) ? nodes.filter((node) => ts.isReturnStatement(node) && node.expression && node.pos >= body.pos && node.end <= body.end).map((node) => node.expression) : [body]);
  /** Every text an expression can be, with * for what only a running app knows. */
  function texts(node, depth = 0) {
    if (!node || depth > 12) return ['*'];
    const next = (other) => texts(other, depth + 1);
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isTemplateExpression(node)) return join([[node.head.text], ...node.templateSpans.flatMap((span) => [next(span.expression), [span.literal.text]])]);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return next(node.expression);
    if (ts.isConditionalExpression(node)) return [...next(node.whenTrue), ...next(node.whenFalse)];
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return join([next(node.left), next(node.right)]);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.ThisKeyword) {
      const member = nodes.find((item) => (ts.isMethodDeclaration(item) || ts.isPropertyDeclaration(item)) && item.name.getText() === node.expression.name.text);
      const made = member?.initializer && ts.isCallExpression(member.initializer) ? member.initializer.arguments[0] : member?.initializer;
      const body = member?.body ?? made?.body;
      return body ? returned(body).flatMap(next) : ['*'];
    }
    if (ts.isIdentifier(node)) {
      for (let scope = node.parent; scope; scope = scope.parent) {
        const inside = (item) => item.pos >= scope.pos && item.end <= scope.end;
        const variable = (ts.isBlock(scope) || ts.isSourceFile(scope)) && nodes.find((item) => ts.isVariableDeclaration(item) && item.name.getText() === node.text && inside(item) && item.pos < node.pos);
        if (variable) return next(variable.initializer);
        const index = scope.parameters?.findIndex((item) => item.name.getText() === node.text) ?? -1;
        if (index < 0) continue;
        // A parameter is whatever the callers in this file pass.
        const own = scope.name?.getText();
        const callers = own ? nodes.filter((item) => ts.isCallExpression(item) && item.expression.getText() === 'this.' + own) : [];
        return callers.length ? callers.flatMap((item) => next(item.arguments[index])) : ['*'];
      }
    }
    return ['*'];
  }

  const read = new Set();
  const add = (methods, urls, node) => {
    for (const url of urls) {
      const path = url.match(/\/api\/v1\/([^?]*)/)?.[1];
      if (path === undefined) { if (!url.startsWith('assets/') && !url.startsWith('/assets/')) unclear.push([place(node), node.getText().split('\n')[0]]); continue; }
      read.add(path);
      for (const method of methods) {
        const call = `${method.toUpperCase()} ${path}`;
        if (!calls.has(call)) calls.set(call, place(node));
      }
    }
  };
  for (const node of nodes) {
    if (!ts.isCallExpression(node)) continue;
    const [first, second] = node.arguments;
    if (ts.isPropertyAccessExpression(node.expression) && /(^|\.)(http|reasoningRequests)$/.test(node.expression.expression.getText())) {
      const verb = node.expression.name.text;
      if (VERBS.includes(verb)) add([verb], texts(first), node);
      else if (verb === 'request') add(texts(first), texts(second), node);
    } else if (node.expression.getText() === 'fetch') {
      const method = second && ts.isObjectLiteralExpression(second) && second.properties.find((item) => item.name?.getText() === 'method');
      const urls = texts(first);
      // house-assets.ts downloads model files whose address comes from an earlier answer.
      if (!urls.every((url) => url === '*')) add(method ? texts(method.initializer) : ['get'], urls, node);
    }
  }
  // Nothing with an address may be left over, or this check would stay silent about it.
  for (const node of nodes) {
    if (!(ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))) continue;
    for (const url of texts(node)) {
      const path = url.match(/\/api\/v1\/([^?]*)/)?.[1];
      if (path && !read.has(path)) unclear.push([place(node), node.getText()]);
    }
  }
}

const problems = [];
if (calls.size < 50) problems.push(['site/test/coverage.mjs:1', `found only ${calls.size} requests in the web app, so this check no longer reads its code correctly`]);
for (const [place, text] of unclear) problems.push([place, `cannot tell which request this is, so the demo cannot be checked for it: ${text}`]);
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
