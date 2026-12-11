#!/usr/bin/env node
/**
 * Dev UI server on :5173 — esbuild watch + static + /api|/ws proxy + /__hmr.
 * CSS updates hot-swap; JS updates toast then soft reload (keeps hash + TaskIntake draft).
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import {
  APP_DEV_PORT,
  PUBLIC_DIR,
  ROOT,
  resolveAppConfig,
  servicePortForDev,
} from './lib/app-config.mjs';
import { appBuildOptions, esbuild, writeIndexHtml } from './lib/app-esbuild.mjs';

const DEV_OUT = path.join(ROOT, 'node_modules', '.cache', 'doodat-app-dev');
const ASSETS = path.join(DEV_OUT, 'assets');

const cfg = resolveAppConfig('local', { command: 'serve' });
const servicePort = servicePortForDev();

fs.rmSync(DEV_OUT, { recursive: true, force: true });
fs.mkdirSync(ASSETS, { recursive: true });

/** @type {Map<string, { buf: Buffer; hash: string }>} */
const memory = new Map();
/** @type {Set<import('ws').WebSocket>} */
const hmrClients = new Set();

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const c of hmrClients) {
    if (c.readyState === 1) c.send(data);
  }
}

async function refreshIndex() {
  await writeIndexHtml({
    outDir: DEV_OUT,
    base: '/',
    cssHref: memory.has('assets/app.css') || fs.existsSync(path.join(ASSETS, 'app.css')) ? 'assets/app.css' : '',
    jsHref: 'assets/app.js',
    hmr: true,
  });
  // Also expose hmr client from public/
  const hmrSrc = path.join(PUBLIC_DIR, 'hmr-client.js');
  if (fs.existsSync(hmrSrc)) {
    fs.copyFileSync(hmrSrc, path.join(DEV_OUT, 'hmr-client.js'));
  }
}

function loadIntoMemory() {
  const changed = { css: false, js: false };
  for (const name of ['app.js', 'app.css', 'app.js.map', 'app.css.map']) {
    const disk = path.join(ASSETS, name);
    if (!fs.existsSync(disk)) continue;
    const buf = fs.readFileSync(disk);
    const hash = crypto.createHash('sha1').update(buf).digest('hex');
    const key = `assets/${name}`;
    const prev = memory.get(key);
    if (!prev || prev.hash !== hash) {
      memory.set(key, { buf, hash });
      if (name === 'app.css') changed.css = true;
      if (name === 'app.js') changed.js = true;
    }
  }
  return changed;
}

let firstEmit = true;
const indexPlugin = {
  name: 'hmr-emit',
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length) return;
      void (async () => {
        const changed = loadIntoMemory();
        await refreshIndex();
        if (firstEmit) {
          firstEmit = false;
          return;
        }
        if (changed.css && !changed.js) broadcast({ type: 'css' });
        else if (changed.js || changed.css) broadcast({ type: 'js' });
      })();
    });
  },
};

const opts = appBuildOptions({
  mode: 'local',
  command: 'serve',
  outdir: ASSETS,
  write: true,
});
opts.plugins = [...(opts.plugins || []), indexPlugin];

const ctx = await esbuild.context(opts);
await ctx.rebuild();
loadIntoMemory();
await refreshIndex();
await ctx.watch();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.map': 'application/json',
};

function safeJoin(root, reqPath) {
  const cleaned = decodeURIComponent(reqPath.split('?')[0]).replace(/^\/+/, '');
  const full = path.resolve(root, cleaned);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}

function sendBuf(res, buf, ext) {
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    'Content-Length': buf.length,
  });
  res.end(buf);
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(filePath).pipe(res);
}

function proxyHttp(req, res) {
  const headers = { ...req.headers, host: `127.0.0.1:${servicePort}` };
  const upstream = http.request(
    {
      hostname: '127.0.0.1',
      port: servicePort,
      path: req.url,
      method: req.method,
      headers,
    },
    (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'local service unavailable', port: servicePort }));
  });
  req.pipe(upstream);
}

/** Allow the service supervisor to ping HMR clients before a backend restart. */
function handleHmrNotify(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405).end();
    return;
  }
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > 2000) req.destroy();
  });
  req.on('end', () => {
    try {
      const msg = JSON.parse(body || '{}');
      broadcast({ type: 'server', message: msg.message || 'Backend updating…' });
    } catch {
      broadcast({ type: 'server', message: 'Backend updating…' });
    }
    res.writeHead(204).end();
  });
}

const server = http.createServer((req, res) => {
  const url = req.url || '/';
  const pathname = url.split('?')[0];

  if (pathname === '/__hmr/notify') return handleHmrNotify(req, res);
  if (url.startsWith('/api/')) return proxyHttp(req, res);

  // Prefer complete in-memory assets (avoids reading half-written esbuild output)
  const memKey = pathname.replace(/^\/+/, '');
  if (memory.has(memKey)) {
    const ext = path.extname(memKey).toLowerCase();
    return sendBuf(res, memory.get(memKey).buf, ext);
  }

  const candidates = [];
  if (pathname === '/' || pathname === '') {
    candidates.push(path.join(DEV_OUT, 'index.html'));
  } else {
    const pub = safeJoin(PUBLIC_DIR, pathname);
    const built = safeJoin(DEV_OUT, pathname);
    if (pub) candidates.push(pub);
    if (built) candidates.push(built);
  }

  for (const file of candidates) {
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return sendFile(res, file);
    }
  }

  return sendFile(res, path.join(DEV_OUT, 'index.html'));
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const pathname = (req.url || '').split('?')[0];
  if (pathname === '/__hmr') {
    wss.handleUpgrade(req, socket, head, (ws) => {
      hmrClients.add(ws);
      ws.on('close', () => hmrClients.delete(ws));
    });
    return;
  }
  if (!pathname.startsWith('/ws')) {
    socket.destroy();
    return;
  }
  const upstream = net.connect(servicePort, '127.0.0.1', () => {
    const reqLines = [
      `${req.method} ${req.url} HTTP/1.1`,
      ...Object.entries(req.headers).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`),
      '',
      '',
    ].join('\r\n');
    upstream.write(reqLines);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

await new Promise((resolve, reject) => {
  server.listen(APP_DEV_PORT, '127.0.0.1', (err) => (err ? reject(err) : resolve()));
});

console.log(`[app]  UI (esbuild+HMR): http://127.0.0.1:${APP_DEV_PORT}/#/office`);
console.log(`[app]  proxy /api /ws → http://127.0.0.1:${servicePort}`);

async function shutdown() {
  try {
    await ctx.dispose();
  } catch {
    /* ignore */
  }
  for (const c of hmrClients) {
    try {
      c.close();
    } catch {
      /* ignore */
    }
  }
  server.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
if (process.platform === 'win32') process.on('SIGBREAK', () => void shutdown());

await new Promise(() => {});
