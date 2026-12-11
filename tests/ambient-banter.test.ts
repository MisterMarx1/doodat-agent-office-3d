import { describe, expect, it } from 'vitest';
import {
  composeAmbientBanter,
  composeSceneChangeReactions,
  looksLikeMetaChatBanter,
} from '../server/local-agent/ambient-banter.ts';
import { AgentPool, DEFAULT_CREW } from '../server/local-agent/pool.ts';
import { OfficeChat } from '../server/local-agent/office-chat.ts';
import type { WorkMode } from '../server/local-agent/work-mode.ts';

describe('ambient banter voice', () => {
  it('spells C-suite titles fully on the crew roster', () => {
    const names = DEFAULT_CREW.map((c) => c.name);
    expect(names).toContain('Chief Financial Officer');
    expect(names).toContain('Chief Operating Officer');
    expect(names).toContain('Chief Technology Officer');
    expect(names).toContain('Chief Information Officer');
    expect(names).toContain('Chief Marketing Officer');
    expect(names).toContain('Chief Human Resources Officer');
    expect(names.some((n) => n === 'CFO' || n === 'COO' || n === 'CTO' || n === 'CIO' || n === 'CMO' || n === 'CHRO')).toBe(
      false,
    );
  });

  it('builds room-aware role lines that are not chat-meta', () => {
    const pool = new AgentPool();
    const coder = pool.list().find((m) => m.id === 'pool-coder')!;
    const line = composeAmbientBanter({
      speaker: coder,
      present: pool.list(),
      workMode: 'repo',
      workspace: String.raw`C:\coding\other-project`,
      emote: '😊',
      rng: () => 0.2,
    });
    expect(line.text.length).toBeGreaterThan(20);
    expect(line.place.length).toBeGreaterThan(0);
    expect(looksLikeMetaChatBanter(line.text)).toBe(false);
    expect(line.text).not.toMatch(/\b(CFO|COO|CTO|CIO|CMO|CHRO)\b/);
  });

  it('Chief Information Officer lines lean info-sec / context', () => {
    const pool = new AgentPool();
    const cio = pool.list().find((m) => m.id === 'pool-cio')!;
    expect(cio.name).toBe('Chief Information Officer');
    const line = composeAmbientBanter({
      speaker: cio,
      present: pool.list(),
      workMode: 'repo',
      workspace: null,
      emote: '🧐',
      rng: () => 0.1,
    });
    expect(line.text).toMatch(/Info-sec|Chief Information Officer|context|privilege|Secrets/i);
  });

  it('tickAmbientBanter posts a composed line for an idle speaker', () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, {
      enqueueTask: async () => ({ id: 't1', agentId: 'pool-coder', agentName: 'Coder' }),
      setWorkspace: (p) => p,
      getWorkspace: () => null,
      setWorkMode: (m: WorkMode) => m,
      getWorkMode: () => 'repo' as WorkMode,
    });
    chat.stopAmbientBanter();
    const msg = chat.tickAmbientBanter(Date.now() + 60_000, () => 0.3);
    expect(msg).not.toBeNull();
    expect(msg!.tags).toContain('banter');
    expect(looksLikeMetaChatBanter(msg!.text)).toBe(false);
    expect(msg!.emote).toBeTruthy();
  });

  it('composeSceneChangeReactions fires a riffing group for doodat / repo / clear', () => {
    const pool = new AgentPool();
    const present = pool.list();
    const rng = () => 0.25;
    for (const kind of ['doodat_on', 'repo_lock', 'repo_clear', 'repo_mode'] as const) {
      const reactions = composeSceneChangeReactions(
        { kind, label: kind === 'repo_lock' ? 'other-project' : null },
        present,
        rng,
      );
      expect(reactions.length).toBeGreaterThanOrEqual(2);
      expect(reactions.every((r) => r.text.length > 10)).toBe(true);
      expect(reactions.some((r) => /doodat|Mission Control|repo|wall|mode/i.test(r.text))).toBe(true);
      // No bare C-suite acronyms in reaction copy
      expect(reactions.every((r) => !/\b(CFO|COO|CTO|CIO|CMO|CHRO)\b/.test(r.text))).toBe(true);
    }
  });

  it('noteSceneChange posts tagged mode banter into the company channel', () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, {
      enqueueTask: async () => ({ id: 't1', agentId: 'pool-coder', agentName: 'Coder' }),
      setWorkspace: (p) => p,
      getWorkspace: () => null,
      setWorkMode: (m: WorkMode) => m,
      getWorkMode: () => 'repo' as WorkMode,
    });
    chat.stopAmbientBanter();
    const posted = chat.noteSceneChange({ kind: 'doodat_on' }, () => 0.4);
    expect(posted.length).toBeGreaterThanOrEqual(2);
    expect(posted.every((m) => m.tags.includes('mode') && m.tags.includes('banter'))).toBe(true);
    expect(posted.some((m) => /doodat/i.test(m.text))).toBe(true);
  });
});
