import { describe, expect, it } from 'vitest';
import {
  assertEgressUrl,
  isBlockedResolvedAddress,
  isDeniedAgentBasename,
} from '../server/core/egress.ts';
import { INTENDED_ENV_KEYS } from '../server/core/env-surface.ts';
import { probeDodatSite } from '../server/local-agent/browse-dodat.ts';
import { TOOL_DEFS, WORKSPACE_TOOL_DEFS, runTool, safeResolve } from '../server/local-agent/tools.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('egress allowlist (SSRF)', () => {
  it('allows dodat/dodat probe hosts and rejects metadata SSRF', () => {
    expect(assertEgressUrl('https://dodat.ai/docs', 'dodat_probe').ok).toBe(true);
    expect(assertEgressUrl('https://dodat.ai/', 'dodat_probe').ok).toBe(true);
    expect(assertEgressUrl('http://169.254.169.254/latest/meta-data/', 'dodat_probe').ok).toBe(false);
    expect(assertEgressUrl('http://127.0.0.1:8080/', 'dodat_probe').ok).toBe(false);
    expect(assertEgressUrl('https://evil.example/steal', 'dodat_probe').ok).toBe(false);
  });

  it('allows only loopback Ollama and Slack hooks host', () => {
    expect(assertEgressUrl('http://127.0.0.1:11434/api/tags', 'ollama').ok).toBe(true);
    expect(assertEgressUrl('http://localhost:11434/api/chat', 'ollama').ok).toBe(true);
    expect(assertEgressUrl('http://8.8.8.8:11434/api/tags', 'ollama').ok).toBe(false);
    expect(assertEgressUrl('https://hooks.slack.com/services/T/B/x', 'slack_webhook').ok).toBe(true);
    expect(assertEgressUrl('https://evil.slack.com/services/T/B/x', 'slack_webhook').ok).toBe(false);
  });

  it('blocks private/metadata resolved addresses', () => {
    expect(isBlockedResolvedAddress('169.254.169.254')).toBe(true);
    expect(isBlockedResolvedAddress('10.0.0.1')).toBe(true);
    expect(isBlockedResolvedAddress('192.168.0.1')).toBe(true);
    expect(isBlockedResolvedAddress('8.8.8.8')).toBe(false);
  });
});

describe('sandbox escape attempts (agent tools)', () => {
  it('blocks .env and key reads via safeResolve', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-esc-'));
    try {
      fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
      expect(() => safeResolve(root, '.env')).toThrow(/secret path denied/);
      expect(() => safeResolve(root, '../.env')).toThrow(/path escape/);
      expect(isDeniedAgentBasename(path.join(root, '.env.local'))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('probe_dodat refuses non-allowlisted URLs without fetching them', async () => {
    const r = await probeDodatSite('http://127.0.0.1:9/admin');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/egress blocked/i);
  });

  it('agent tool surface has no shell/exec/env tools', async () => {
    const { toolDefsForLoop } = await import('../server/local-agent/tools.ts');
    const names = toolDefsForLoop(0, 'dodat').map(
      (t) => (t as { function?: { name?: string } }).function?.name ?? '',
    );
    expect(names.some((n) => /shell|exec|spawn|env|process|curl|bash|cmd/i.test(n))).toBe(false);
    expect(names).toContain('probe_dodat');
    expect(names).toEqual(expect.arrayContaining([...WORKSPACE_TOOL_DEFS.map((t) => t.function.name)]));
    void TOOL_DEFS;
  });

  it('runTool rejects unknown shell-like tool names', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-tool-'));
    try {
      const r = await runTool(root, 'run_shell', { command: 'whoami' });
      expect(r.ok).toBe(false);
      expect(r.result).toMatch(/unknown tool/i);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('documents intended env surface (no agent env dump)', () => {
    expect(INTENDED_ENV_KEYS).toContain('AGENT_OFFICE_SLACK_WEBHOOK_URL');
    expect(INTENDED_ENV_KEYS).not.toContain('AWS_SECRET_ACCESS_KEY');
  });
});
