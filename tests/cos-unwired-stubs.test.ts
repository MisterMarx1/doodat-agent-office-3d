/**
 * Documents that CoS dispatcher / board-sync are not production-wired.
 * Standby runProtected is wired (mode protected) — see cos-standby-sync.test.ts.
 * Flip the boolean flags when runner/office-chat import these modules for real.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isBoardSyncWired } from '../server/local-agent/board-sync.ts';
import { isCosDispatcherWired } from '../server/local-agent/cos-dispatcher.ts';
import { isCosStandbyProtectedWired } from '../server/local-agent/cos-standby.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Live paths that must not pull in unwired stub modules. */
const LIVE_SOURCES = [
  'server/local-agent/runner.ts',
  'server/local-agent/office-chat.ts',
] as const;

const STUB_MARKERS = [
  'cos-dispatcher',
  'board-sync',
  'getCosDispatcher',
  'BoardSync',
  'CosPendingDispatcher',
] as const;

describe('CoS experimental stubs (unwired)', () => {
  it('exports isCosDispatcherWired = false', () => {
    expect(isCosDispatcherWired).toBe(false);
  });

  it('exports isBoardSyncWired = false', () => {
    expect(isBoardSyncWired).toBe(false);
  });

  it('documents quarantine in stubs/README.md', () => {
    const readme = fs.readFileSync(path.join(repoRoot, 'server/local-agent/stubs/README.md'), 'utf8');
    expect(readme).toMatch(/unwired/i);
    expect(readme).toMatch(/isCosDispatcherWired/);
    expect(readme).toMatch(/isBoardSyncWired/);
    expect(readme).toMatch(/isCosDispatcherWired = false/);
    expect(readme).toMatch(/isBoardSyncWired = false/);
  });

  it('does not import cos-dispatcher or board-sync from runner or office-chat', () => {
    for (const rel of LIVE_SOURCES) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      for (const marker of STUB_MARKERS) {
        expect(src, `${rel} must not reference ${marker}`).not.toMatch(new RegExp(marker));
      }
    }
  });

  it('standby protected wiring is live (not a visual-only stub)', () => {
    expect(isCosStandbyProtectedWired).toBe(true);
    const chatSrc = fs.readFileSync(path.join(repoRoot, 'server/local-agent/office-chat.ts'), 'utf8');
    expect(chatSrc).toMatch(/standby\.runProtected/);
  });
});
