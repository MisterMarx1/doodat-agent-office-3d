#!/usr/bin/env node
/** Static preview for dist-pages (replaces `vite preview --mode pages`). */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'dist-pages');
const PORT = Number(process.env.PORT) || 4173;
const BASE = '/agent-office-3d';

if (!fs.existsSync(path.join(DIR, 'index.html'))) {
  console.error('dist-pages/index.html missing. Run: npm run build:pages');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const server = http.createServer((req, res) => {
  let url = (req.url || '/').split('?')[0];
  if (url === '/' || url === BASE || url === `${BASE}/`) url = `${BASE}/index.html`;
  if (!url.startsWith(BASE)) {
    res.writeHead(302, { Location: `${BASE}/` });
    return res.end();
  }
  const rel = url.slice(BASE.length).replace(/^\/+/, '') || 'index.html';
  const file = path.resolve(DIR, rel);
  if (!file.startsWith(DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404).end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Pages preview: http://127.0.0.1:${PORT}${BASE}/`);
});
