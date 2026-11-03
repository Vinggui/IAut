// Static SPA server for the built app; independent of the Angular version.
// Usage: node serve.js [port]
const http = require('http');
const fs = require('fs');
const path = require('path');

const base = path.resolve(__dirname, '../dist/local-frontend');
const root = fs.existsSync(path.join(base, 'browser')) ? path.join(base, 'browser') : base;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.map': 'application/json' };

http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  let file = path.join(root, path.normalize(url));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(root, 'index.html'); // SPA fallback
  }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(Number(process.argv[2] || 4300), '127.0.0.1');
