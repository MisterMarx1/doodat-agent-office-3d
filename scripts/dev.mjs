#!/usr/bin/env node
// npm run dev: local service (esbuild watch + graceful restart) and UI (esbuild+HMR).
//   UI: http://127.0.0.1:5173/#/office  (proxies /api and /ws to the service)
// Backend restarts are deferred while a local-agent task is running.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { missingDependencies } from './lib/preflight.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const missing = missingDependencies(ROOT_DIR);
if (missing.length > 0) {
  console.error(
    `\n  Dependencies are not installed (missing: ${missing.join(', ')}).\n` +
      `  Run "npm install" in ${ROOT_DIR}, then "npm run dev" again.\n`,
  );
  process.exit(1);
}

const esbuild = await import('esbuild');
const { ROOT, SERVER_OUTFILE, serverBuildOptions } = await import('./build-server.mjs');
const { servicePortForDev } = await import('./lib/app-config.mjs');

const isWin = process.platform === 'win32';
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const PREFIX = { server: paint('32', '[server]'), app: paint('36', '[app]   '), dev: paint('35', '[dev]   ') };

const log = (who, line) => process.stdout.write(`${PREFIX[who]} ${line}\n`);

function pipeLines(stream, who) {
  if (!stream) return;
  readline.createInterface({ input: stream }).on('line', (line) => log(who, line));
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.pid === undefined) return;
  if (isWin) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }
}

const serverArgs = process.argv.slice(2);

function servicePortArg(args) {
  for (let i = 0; i < args.length; i++) {
    const v = args[i] === '--port' ? args[i + 1] : args[i].startsWith('--port=') ? args[i].slice(7) : undefined;
    if (v !== undefined && /^\d+$/.test(v) && Number(v) > 0 && Number(v) < 65536) return v;
  }
  return undefined;
}
const portOverride = servicePortArg(serverArgs);
const servicePort = portOverride ? Number(portOverride) : servicePortForDev();

let server = null;
let shuttingDown = false;
let restartQueued = false;
let restartTimer = null;
let lastBundleHash = '';
let pendingRestart = false;

function startServer() {
  server = spawn(process.execPath, ['--enable-source-maps', SERVER_OUTFILE, '--dev', ...serverArgs], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !isWin,
  });
  pipeLines(server.stdout, 'server');
  pipeLines(server.stderr, 'server');
  const self = server;
  self.on('exit', (code, signal) => {
    if (server === self) server = null;
    if (!shuttingDown && !restartQueued) log('dev', `service exited (${signal ?? `code ${code}`}); waiting for changes...`);
  });
}

function notifyUiBackendUpdating() {
  const req = http.request(
    {
      hostname: '127.0.0.1',
      port: 5173,
      path: '/__hmr/notify',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      timeout: 800,
    },
    (res) => {
      res.resume();
    },
  );
  req.on('error', () => {});
  req.end(JSON.stringify({ message: 'Backend updating…' }));
}

function fetchAgentBusy() {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port: servicePort,
        path: '/api/local-agent/status',
        timeout: 1200,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => {
          body += c;
        });
        res.on('end', () => {
          try {
            const json = JSON.parse(body);
            resolve(Boolean(json.busy));
          } catch {
            resolve(false);
          }
        });
      },
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitUntilAgentIdle(maxMs = 180_000) {
  const start = Date.now();
  let warned = false;
  for (;;) {
    const busy = await fetchAgentBusy();
    if (!busy) return true;
    if (!warned) {
      log('dev', 'local-agent task running — deferring backend restart until it finishes…');
      warned = true;
    }
    if (Date.now() - start > maxMs) {
      log('dev', 'agent still busy after wait — restarting anyway');
      return false;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

async function restartServer() {
  if (restartQueued) {
    pendingRestart = true;
    return;
  }
  restartQueued = true;
  try {
    await waitUntilAgentIdle();
    notifyUiBackendUpdating();
    await new Promise((r) => setTimeout(r, 200));
    const old = server;
    if (old && old.exitCode === null) {
      const exited = new Promise((r) => old.once('exit', r));
      killTree(old);
      await Promise.race([exited, new Promise((r) => setTimeout(r, 4000))]);
    }
    if (!shuttingDown) startServer();
  } finally {
    restartQueued = false;
    if (pendingRestart && !shuttingDown) {
      pendingRestart = false;
      scheduleRestart();
    }
  }
}

function scheduleRestart() {
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => void restartServer(), 450);
}

function bundleHash() {
  try {
    const buf = fs.readFileSync(SERVER_OUTFILE);
    return crypto.createHash('sha1').update(buf).digest('hex');
  } catch {
    return '';
  }
}

let firstBuild = true;
const restartPlugin = {
  name: 'restart-service-graceful',
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length > 0) {
        log('dev', `service build failed (${result.errors.length} error(s)); keeping the previous process.`);
        return;
      }
      const hash = bundleHash();
      if (!firstBuild && hash && hash === lastBundleHash) {
        log('dev', 'service rebuild unchanged — skip restart');
        return;
      }
      lastBundleHash = hash;
      if (firstBuild) {
        log('dev', 'service built; starting...');
        firstBuild = false;
        void restartServer();
        return;
      }
      log('dev', 'service rebuilt; scheduling graceful restart…');
      scheduleRestart();
    });
  },
};

const ctx = await esbuild.context(
  serverBuildOptions({ sourcemap: 'inline', logLevel: 'error', plugins: [restartPlugin] }),
);
await ctx.watch();

const APP_BIN = path.join(ROOT, 'scripts', 'dev-app.mjs');
const app = spawn(process.execPath, [APP_BIN], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: !isWin,
  env: {
    ...process.env,
    FORCE_COLOR: useColor ? '1' : '0',
    ...(portOverride ? { AGENT_OFFICE_PORT: portOverride } : {}),
  },
});
pipeLines(app.stdout, 'app');
pipeLines(app.stderr, 'app');
app.on('exit', (code) => {
  if (!shuttingDown) {
    log('dev', `app exited (code ${code}); stopping.`);
    void shutdown(code ?? 1);
  }
});

log('dev', 'UI (HMR): http://127.0.0.1:5173/#/office  ·  service API proxied; backend restarts wait for idle agent');
log('dev', 'Press Ctrl+C to stop both.');

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('dev', 'stopping...');
  clearTimeout(restartTimer);
  try {
    await ctx.dispose();
  } catch {
    // ignore
  }
  killTree(server);
  killTree(app);
  process.exit(code);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
if (isWin) process.on('SIGBREAK', () => void shutdown(0));
