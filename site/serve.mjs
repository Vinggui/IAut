// Shows dist/ the way GitHub Pages does, under a project path. Usage: node serve.mjs [port]
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const root = new URL('dist/', import.meta.url).pathname, base = '/IAut/', port = Number(process.argv[2] || 4400);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary' };
createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  if (path === '/') return response.writeHead(302, { location: base }).end();
  let file = join(root, normalize('/' + path.slice(base.length)));
  if (path.startsWith(base) && existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  const found = path.startsWith(base) && existsSync(file);
  if (!found) file = join(root, '404.html');
  response.writeHead(found ? 200 : 404, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}${base}`));
