#!/usr/bin/env node
// npm run dev: local service (esbuild watch) + UI (esbuild+HMR).
//   UI: http://127.0.0.1:5173/#/office  (proxies /api and /ws to the service)
//
// Hot reload strategy:
//   - server/local-agent/**  → rebuild local-agent-hot.mjs + POST /api/__dev/reload-agent
//     (HTTP + WebSocket stay up; 3D office does not drop)
//   - other server/**        → graceful full process restart (shell / adapters / app.ts)
// Backend full restarts are deferred while a local-agent task is running.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { missingDependencies } from './lib/preflight.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Load gitignored `.env` into process.env (does not override existing keys). */
function loadDotEnv(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return;
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!key || process.env[key] !== undefined) continue;
    process.env[key] = val;
  }
}
loadDotEnv(path.join(ROOT_DIR, '.env'));

const missing = missingDependencies(ROOT_DIR);
if (missing.length > 0) {
  console.error(
    `\n  Dependencies are not installed (missing: ${missing.join(', ')}).\n` +
      `  Run "npm install" in ${ROOT_DIR}, then "npm run dev" again.\n`,
  );
  process.exit(1);
}

const esbuild = await import('esbuild');
const {
  ROOT,
  SERVER_OUTFILE,
  AGENT_HOT_OUTFILE,
  serverBuildOptions,
  agentHotBuildOptions,
} = await import('./build-server.mjs');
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
let lastShellHash = '';
let lastAgentHash = '';
let pendingRestart = false;
let hotReloadTimer = null;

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

function notifyUi(message) {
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
  req.end(JSON.stringify({ message }));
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

/** In-process hot swap — does not kill the Node process or drop /ws. */
function requestAgentHotReload() {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: servicePort,
        path: '/api/__dev/reload-agent',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': 0 },
        timeout: 8000,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => {
          body += c;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on('error', (err) => resolve({ status: 0, body: String(err.message || err) }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ status: 0, body: 'timeout' });
    });
    req.end();
  });
}

async function hotReloadAgent() {
  if (!server || server.exitCode !== null) {
    log('dev', 'no live service for hot-reload — starting fresh…');
    void restartServer();
    return;
  }
  notifyUi('Local agent updating…');
  const busy = await fetchAgentBusy();
  if (busy) {
    log('dev', 'agent busy — deferring hot-reload until idle…');
    await waitUntilAgentIdle();
  }
  const result = await requestAgentHotReload();
  if (result.status === 200) {
    log('dev', `local-agent hot-reloaded in-process (HTTP/WS kept) · ${result.body}`);
    notifyUi('Local agent updated');
    return;
  }
  if (result.status === 409) {
    log('dev', 'hot-reload deferred (busy) — will retry on next change');
    return;
  }
  log('dev', `hot-reload failed (${result.status}): ${result.body} — falling back to process restart`);
  void restartServer();
}

function scheduleHotReload() {
  clearTimeout(hotReloadTimer);
  hotReloadTimer = setTimeout(() => void hotReloadAgent(), 350);
}

async function restartServer() {
  if (restartQueued) {
    pendingRestart = true;
    return;
  }
  restartQueued = true;
  try {
    await waitUntilAgentIdle();
    notifyUi('Backend updating…');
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

function bundleHash(file) {
  try {
    const buf = fs.readFileSync(file);
    return crypto.createHash('sha1').update(buf).digest('hex');
  } catch {
    return '';
  }
}

let firstShellBuild = true;
let firstAgentBuild = true;

const shellRestartPlugin = {
  name: 'restart-shell-graceful',
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length > 0) {
        log('dev', `service shell build failed (${result.errors.length} error(s)); keeping previous process.`);
        return;
      }
      const hash = bundleHash(SERVER_OUTFILE);
      if (!firstShellBuild && hash && hash === lastShellHash) {
        log('dev', 'service shell rebuild unchanged — skip');
        return;
      }
      lastShellHash = hash;
      if (firstShellBuild) {
        log('dev', 'service shell built; starting…');
        firstShellBuild = false;
        void restartServer();
        return;
      }
      log('dev', 'service shell rebuilt; graceful process restart…');
      scheduleRestart();
    });
  },
};

const agentHotPlugin = {
  name: 'hot-reload-local-agent',
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length > 0) {
        log('dev', `local-agent hot chunk failed (${result.errors.length} error(s)).`);
        return;
      }
      const hash = bundleHash(AGENT_HOT_OUTFILE);
      if (!firstAgentBuild && hash && hash === lastAgentHash) {
        log('dev', 'local-agent hot chunk unchanged — skip');
        return;
      }
      lastAgentHash = hash;
      if (firstAgentBuild) {
        log('dev', 'local-agent hot chunk ready');
        firstAgentBuild = false;
        // First shell start will import it; no need to POST yet.
        return;
      }
      log('dev', 'local-agent changed — in-process hot-reload (office stays up)…');
      scheduleHotReload();
    });
  },
};

fs.mkdirSync(path.dirname(SERVER_OUTFILE), { recursive: true });

const shellCtx = await esbuild.context(
  serverBuildOptions({ sourcemap: 'inline', logLevel: 'error', plugins: [shellRestartPlugin] }),
);
const agentCtx = await esbuild.context(
  agentHotBuildOptions({ logLevel: 'error', plugins: [agentHotPlugin] }),
);

await agentCtx.watch();
await shellCtx.watch();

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

log('dev', 'UI (HMR): http://127.0.0.1:5173/#/office  ·  /api+/ws proxied');
log('dev', 'local-agent edits → in-process hot-reload; shell/core edits → graceful restart');
log('dev', 'Press Ctrl+C to stop both.');

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('dev', 'stopping...');
  clearTimeout(restartTimer);
  clearTimeout(hotReloadTimer);
  try {
    await shellCtx.dispose();
  } catch {
    /* ignore */
  }
  try {
    await agentCtx.dispose();
  } catch {
    /* ignore */
  }
  killTree(server);
  killTree(app);
  process.exit(code);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
if (isWin) process.on('SIGBREAK', () => void shutdown(0));
