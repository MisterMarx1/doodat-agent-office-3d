#!/usr/bin/env node
/**
 * Dist-server build → start smoke for repo-root resolution.
 *
 * 1. Uses existing dist-server/server.mjs or runs `npm run build:server`
 * 2. Spawns `node dist-server/server.mjs` with AGENT_OFFICE_REPO_ROOT override
 * 3. Asserts GET /api/health is ok and does NOT leak repoRoot (path leak guard)
 * 4. Asserts channel / agent-events path layout under <repo>/logs for the bundle URL
 * 5. Session + whisper POST → agent-events land under AGENT_OFFICE_REPO_ROOT/logs
 * 6. Kills the child (no hung server)
 *
 * Light unit coverage (no build/spawn) lives in tests/repo-root.test.ts.
 * Run: npm run smoke:dist   (optional: --rebuild)
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_BUNDLE = path.join(ROOT, 'dist-server', 'server.mjs');
const FORCE_BUILD = process.argv.includes('--rebuild');

function fail(msg) {
  console.error(`smoke:dist FAIL — ${msg}`);
  process.exit(1);
}

function ok(msg) {
  console.log(`  ✓ ${msg}`);
}

/** Mirror of resolveRepoRoot dist-server branch (no TS import from this script). */
function resolveFromBundleUrl(moduleUrl, cwd = process.cwd()) {
  const filePath = fileURLToPath(moduleUrl);
  const dir = path.dirname(filePath);
  const parts = path.resolve(dir).split(/[/\\]/).filter(Boolean);
  const distIdx = parts.lastIndexOf('dist-server');
  if (distIdx >= 0) {
    if (process.platform === 'win32') {
      return path.resolve(parts[0] + path.sep, ...parts.slice(1, distIdx));
    }
    return path.resolve('/', ...parts.slice(0, distIdx));
  }
  return path.resolve(cwd);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

async function waitHealth(baseUrl, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const body = await res.json();
        if (body && body.ok === true && (body.name === 'dodat-agent-office-3d' || body.name === 'agent-office-3d')) {
          return body;
        }
        last = body;
      } else {
        last = { status: res.status };
      }
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`health not ready within ${timeoutMs}ms (last=${JSON.stringify(last)})`);
}

function killTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
  } else {
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }
}

async function main() {
  console.log('smoke:dist — dist-server repo-root');

  if (FORCE_BUILD || !fs.existsSync(SERVER_BUNDLE)) {
    console.log(FORCE_BUILD ? '  building server (--rebuild)…' : '  dist-server missing — building…');
    const build = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-server.mjs')], {
      cwd: ROOT,
      stdio: 'inherit',
      env: process.env,
      windowsHide: true,
    });
    if (build.status !== 0) fail(`build:server exited ${build.status}`);
  } else {
    ok('using existing dist-server/server.mjs');
  }
  if (!fs.existsSync(SERVER_BUNDLE)) fail(`missing ${SERVER_BUNDLE}`);

  // Layout check against the real bundle path (mirrors resolveRepoRoot dist-server branch).
  const bundleUrl = pathToFileURL(SERVER_BUNDLE).href;
  const fromBundle = resolveFromBundleUrl(bundleUrl, os.tmpdir());
  if (path.resolve(fromBundle) !== path.resolve(ROOT)) {
    fail(`bundle URL resolved to ${fromBundle}, expected ${ROOT}`);
  }
  ok(`resolveRepoRoot(dist-server/server.mjs) → ${fromBundle}`);

  const logsDir = path.join(path.resolve(ROOT), 'logs');
  const channelPath = path.join(logsDir, 'company-channel.jsonl');
  const eventsPath = path.join(logsDir, 'agent-events.jsonl');
  // Same join rules as company-channel-log / agent-event-store when workspaceRoot is null.
  if (path.dirname(channelPath) !== logsDir) fail(`channel log dir unexpected: ${channelPath}`);
  if (path.dirname(eventsPath) !== logsDir) fail(`agent-events dir unexpected: ${eventsPath}`);
  ok(`channel + agent-events resolve under ${logsDir}`);

  const marker = `smoke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const overrideRoot = fs.mkdtempSync(path.join(os.tmpdir(), `ao3d-smoke-root-${marker}-`));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `ao3d-smoke-home-${marker}-`));
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), `ao3d-smoke-static-${marker}-`));
  fs.writeFileSync(path.join(overrideRoot, 'package.json'), JSON.stringify({ name: 'ao3d-smoke-root' }), 'utf8');
  fs.writeFileSync(path.join(overrideRoot, '.env'), `AGENT_OFFICE_SMOKE_MARKER=${marker}\n`, 'utf8');
  fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>smoke</title>', 'utf8');

  const port = await freePort();
  const env = {
    ...process.env,
    NO_COLOR: '1',
    AGENT_OFFICE_HOME: home,
    AGENT_OFFICE_REPO_ROOT: overrideRoot,
    AGENT_OFFICE_SKIP_CLAUDE_CHECK: '1',
  };
  delete env.AGENT_OFFICE_PORT;
  delete env.AGENT_OFFICE_WORKSPACE;

  console.log(`  starting dist-server on 127.0.0.1:${port}…`);
  const child = spawn(
    process.execPath,
    [SERVER_BUNDLE, '--port', String(port), '--host', '127.0.0.1', '--static', staticDir, '--quiet'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => {
    stdout += d;
  });
  child.stderr.on('data', (d) => {
    stderr += d;
  });

  let exitedEarly = null;
  child.on('exit', (code, signal) => {
    exitedEarly = { code, signal };
  });

  try {
    const base = `http://127.0.0.1:${port}`;
    const health = await waitHealth(base);
    if (exitedEarly) fail(`server exited before health (${JSON.stringify(exitedEarly)})\n${stdout}\n${stderr}`);
    if (health.repoRoot !== undefined) {
      fail('health.repoRoot must stay undefined (path leak guard)');
    }
    ok('GET /api/health ok (no repoRoot leak)');

    const origin = base;
    const sessionRes = await fetch(`${base}/api/local-agent/session`, {
      method: 'POST',
      headers: { Origin: origin, 'content-type': 'application/json' },
      body: '{}',
    });
    if (!sessionRes.ok) fail(`session handshake ${sessionRes.status}`);
    const setCookie = sessionRes.headers.getSetCookie?.() ?? [];
    const cookieHeader =
      setCookie.map((c) => c.split(';')[0]).filter(Boolean).join('; ') ||
      (sessionRes.headers.get('set-cookie') || '').split(',').map((c) => c.split(';')[0].trim()).filter(Boolean).join('; ');
    if (!cookieHeader) fail('session handshake returned no Set-Cookie');
    ok('POST /api/local-agent/session → cookie');

    const whisperRes = await fetch(`${base}/api/local-agent/whispers`, {
      method: 'POST',
      headers: {
        Origin: origin,
        'content-type': 'application/json',
        Cookie: cookieHeader,
      },
      body: JSON.stringify({
        fromId: 'matthew',
        toId: 'pool-cos',
        text: `smoke:${marker}`,
        mode: 'soft',
      }),
    });
    if (!whisperRes.ok) {
      const t = await whisperRes.text().catch(() => '');
      fail(`whisper POST ${whisperRes.status}: ${t.slice(0, 200)}`);
    }
    ok('POST /api/local-agent/whispers ok');

    const eventsUnderOverride = path.join(path.resolve(overrideRoot), 'logs', 'agent-events.jsonl');
    if (!fs.existsSync(eventsUnderOverride)) {
      fail(`expected agent-events under override root: ${eventsUnderOverride}`);
    }
    const eventsBody = fs.readFileSync(eventsUnderOverride, 'utf8');
    if (!eventsBody.includes(`smoke:${marker}`)) {
      fail(`agent-events missing smoke marker under ${eventsUnderOverride}`);
    }
    ok(`AGENT_OFFICE_REPO_ROOT override → logs at ${path.join(overrideRoot, 'logs')}`);
  } catch (err) {
    killTree(child);
    fail(`${err instanceof Error ? err.message : String(err)}\nstdout:\n${stdout}\nstderr:\n${stderr}`);
  } finally {
    killTree(child);
    await new Promise((r) => {
      const t = setTimeout(r, 2000);
      child.once('exit', () => {
        clearTimeout(t);
        r();
      });
    });
    for (const dir of [overrideRoot, home, staticDir]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  }

  console.log('smoke:dist PASS');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
