import { describe, expect, it } from 'vitest';
import { clampAgentText, LOCAL_AGENT_TEXT_MAX_CHARS } from '../server/core/input-limits.ts';
import { isAllowedOrigin } from '../server/core/security.ts';
import { isDeniedStaticPath, resolveSafePath } from '../server/core/static.ts';
import { safeResolve } from '../server/local-agent/tools.ts';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

describe('Origin policy (negative)', () => {
  const port = 4317;
  it('rejects Origin: null and empty', () => {
    expect(isAllowedOrigin('null', port)).toBe(false);
    expect(isAllowedOrigin(' NULL ', port)).toBe(false);
    expect(isAllowedOrigin('', port)).toBe(false);
  });

  it('rejects foreign origins', () => {
    expect(isAllowedOrigin('https://evil.example', port)).toBe(false);
    expect(isAllowedOrigin('http://evil.example:4317', port)).toBe(false);
  });

  it('allows missing Origin (hooks) and loopback SPA', () => {
    expect(isAllowedOrigin(undefined, port)).toBe(true);
    expect(isAllowedOrigin(`http://127.0.0.1:${port}`, port)).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:5173', port, { devMode: true })).toBe(true);
  });
});

describe('static denylist (secrets / logs)', () => {
  it('denies .env, logs, jsonl, keys', () => {
    expect(isDeniedStaticPath('.env')).toBe(true);
    expect(isDeniedStaticPath('.env.local')).toBe(true);
    expect(isDeniedStaticPath('logs/company-channel.jsonl')).toBe(true);
    expect(isDeniedStaticPath('logs/agent-events.jsonl')).toBe(true);
    expect(isDeniedStaticPath('secret.pem')).toBe(true);
    expect(isDeniedStaticPath('assets/index.js')).toBe(false);
  });

  it('resolveSafePath returns null for denied names under a fake root', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-static-'));
    try {
      expect(resolveSafePath(root, '/.env')).toBeNull();
      expect(resolveSafePath(root, '/logs/agent-events.jsonl')).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('workspace sandbox safeResolve', () => {
  it('rejects traversal and absolute Windows paths', () => {
    const root = path.join(os.tmpdir(), 'ao-ws-sandbox');
    fs.mkdirSync(root, { recursive: true });
    expect(() => safeResolve(root, '../outside.txt')).toThrow(/path escape/);
    expect(() => safeResolve(root, 'foo/../../etc/passwd')).toThrow(/path escape/);
    expect(() => safeResolve(root, 'C:\\Windows\\System32')).toThrow(/path escape/);
    expect(safeResolve(root, 'notes/a.txt')).toBe(path.resolve(root, 'notes/a.txt'));
  });
});

describe('input limits', () => {
  it('clamps oversized chat text', () => {
    expect(clampAgentText('')).toBeNull();
    expect(clampAgentText(1)).toBeNull();
    const big = 'x'.repeat(LOCAL_AGENT_TEXT_MAX_CHARS + 50);
    expect(clampAgentText(big)?.length).toBe(LOCAL_AGENT_TEXT_MAX_CHARS);
  });
});
