import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveAgentEventsPath } from '../server/local-agent/agent-event-store.ts';
import { resolveChannelLogPath } from '../server/local-agent/company-channel-log.ts';
import { loadRepoEnv } from '../server/core/load-env.ts';
import { fileUrlForLayout, resolveRepoRoot } from '../server/core/repo-root.ts';

const tmpDirs: string[] = [];
const envKeysToRestore: Array<{ key: string; prev: string | undefined }> = [];

function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function stashEnv(key: string, value: string | undefined): void {
  envKeysToRestore.push({ key, prev: process.env[key] });
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const { key, prev } of envKeysToRestore.splice(0).reverse()) {
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveRepoRoot', () => {
  it('prefers AGENT_OFFICE_REPO_ROOT over module layout', () => {
    const root = makeTmp('repo-root-override-');
    const fakeModule = fileUrlForLayout(root, 'dist-server', 'server.mjs');
    const other = makeTmp('repo-root-other-');
    expect(
      resolveRepoRoot({
        moduleUrl: fakeModule,
        env: { AGENT_OFFICE_REPO_ROOT: other },
        cwd: makeTmp('repo-root-cwd-'),
      }),
    ).toBe(path.resolve(other));
  });

  it('maps dist-server bundle paths to the parent of dist-server', () => {
    const root = makeTmp('repo-root-bundle-');
    const serverUrl = fileUrlForLayout(root, 'dist-server', 'server.mjs');
    const hotUrl = fileUrlForLayout(root, 'dist-server', 'local-agent-hot.mjs');
    expect(resolveRepoRoot({ moduleUrl: serverUrl, env: {}, cwd: '/tmp' })).toBe(path.resolve(root));
    expect(resolveRepoRoot({ moduleUrl: hotUrl, env: {}, cwd: '/tmp' })).toBe(path.resolve(root));
  });

  it('maps source server/* modules to the repo root (not parent-of-repo)', () => {
    const root = makeTmp('repo-root-src-');
    const loadEnvUrl = fileUrlForLayout(root, 'server', 'core', 'load-env.ts');
    const channelUrl = fileUrlForLayout(root, 'server', 'local-agent', 'company-channel-log.ts');
    expect(resolveRepoRoot({ moduleUrl: loadEnvUrl, env: {}, cwd: '/tmp' })).toBe(path.resolve(root));
    expect(resolveRepoRoot({ moduleUrl: channelUrl, env: {}, cwd: '/tmp' })).toBe(path.resolve(root));
  });

  it('falls back to cwd when the module path has no server/dist-server marker', () => {
    const cwd = makeTmp('repo-root-cwd-fallback-');
    const orphan = fileUrlForLayout(cwd, 'orphan', 'module.mjs');
    expect(resolveRepoRoot({ moduleUrl: orphan, env: {}, cwd })).toBe(path.resolve(cwd));
  });

  it('smoke: live resolve ends under an expected repo layout', () => {
    const live = resolveRepoRoot();
    expect(fs.existsSync(path.join(live, 'package.json'))).toBe(true);
    const pkg = JSON.parse(fs.readFileSync(path.join(live, 'package.json'), 'utf8')) as { name?: string };
    expect(pkg.name).toMatch(/agent-office|dodat/i);
    // Must not be the parent of the checkout (classic dist-server ../.. bug).
    expect(path.basename(live)).not.toBe('coding');
  });
});

describe('dist-server layout → logs + loadRepoEnv', () => {
  it('resolves channel and agent-events under <repo>/logs for bundled module URL', () => {
    const root = makeTmp('repo-root-dist-logs-');
    const serverUrl = fileUrlForLayout(root, 'dist-server', 'server.mjs');
    const resolved = resolveRepoRoot({ moduleUrl: serverUrl, env: {}, cwd: '/tmp' });
    expect(resolved).toBe(path.resolve(root));
    expect(resolveChannelLogPath(null, resolved)).toBe(path.join(path.resolve(root), 'logs', 'company-channel.jsonl'));
    expect(resolveAgentEventsPath(null, resolved)).toBe(path.join(path.resolve(root), 'logs', 'agent-events.jsonl'));
  });

  it('loadRepoEnv reads .env from AGENT_OFFICE_REPO_ROOT (dist-safe override)', () => {
    const root = makeTmp('repo-root-env-');
    const markerKey = `AGENT_OFFICE_SMOKE_${Date.now().toString(36)}`;
    const markerVal = `seen-${Math.random().toString(36).slice(2, 10)}`;
    fs.writeFileSync(path.join(root, '.env'), `${markerKey}=${markerVal}\n`, 'utf8');
    stashEnv('AGENT_OFFICE_REPO_ROOT', root);
    stashEnv(markerKey, undefined);
    loadRepoEnv();
    expect(process.env[markerKey]).toBe(markerVal);
  });
});
