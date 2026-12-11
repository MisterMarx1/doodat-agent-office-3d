import { describe, expect, it } from 'vitest';
import { resolveInitialWorkspace } from '../server/app.ts';
import { buildJobMarkdown } from '../server/local-agent/job-description.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendChannelMessage,
  readChannelLog,
  resolveChannelLogPath,
  toChannelLogRecord,
} from '../server/local-agent/company-channel-log.ts';
import {
  chooseEmote,
  GROK_BUILD_RELAY,
  isFaceEmote,
  OfficeChat,
  qualityGate,
  SPEAK_EMOTES,
} from '../server/local-agent/office-chat.ts';
import {
  AgentPool,
  CSUITE_SPECIALTIES,
  DEFAULT_CREW,
  inferSpecialty,
  isCsuiteSpecialty,
} from '../server/local-agent/pool.ts';
import type { WorkMode } from '../server/local-agent/work-mode.ts';
import { DELEGATE_TASK_DEF, TOOL_DEFS, WORKSPACE_TOOL_DEFS, toolDefsForDepth } from '../server/local-agent/tools.ts';
import { inferWorkModeIntent } from '../server/local-agent/work-mode.ts';
import { inferWorkspaceIntent } from '../server/local-agent/workspace-intent.ts';

describe('AgentPool specialty routing', () => {
  it('infers specialty from task text', () => {
    expect(inferSpecialty('review the PR and validate output')).toBe('reviewer');
    expect(inferSpecialty('watch the workspace and list files')).toBe('watcher');
    expect(inferSpecialty('create hello.txt with hi')).toBe('coder');
    expect(inferSpecialty('say hello')).toBe('general');
    expect(inferSpecialty('disk capacity and budget resources')).toBe('cfo');
    expect(inferSpecialty('tune chat quality and announce')).toBe('cmo');
  });

  it('acquires matching idle specialist and marks busy', () => {
    const pool = new AgentPool();
    const a = pool.acquire('reviewer', 'task-1');
    expect(a?.name).toBe('Reviewer');
    expect(a?.status).toBe('busy');
    expect(pool.get('pool-reviewer')?.status).toBe('busy');
    expect(pool.hasIdle()).toBe(true);
  });

  it('excludeId prevents parent from acquiring itself for delegate', () => {
    const pool = new AgentPool();
    const coder = pool.acquire('coder', 'task-parent');
    expect(coder?.id).toBe('pool-coder');
    const child = pool.acquire('coder', 'task-child', 'pool-coder');
    expect(child).not.toBeNull();
    expect(child!.id).not.toBe('pool-coder');
  });

  it('does not hand C-suite to Matthew-facing acquire (fromCos required)', () => {
    const pool = new AgentPool();
    expect(pool.ceo()?.name).toBe('Founder & CEO');
    expect(pool.cos()?.name).toBe('Chief of Staff');
    // Without fromCos, preferred C-suite falls through to hands-on crew only
    const bypass = pool.acquire('cto', 't-direct');
    expect(bypass).not.toBeNull();
    expect(isCsuiteSpecialty(bypass!.specialty)).toBe(false);

    const cto = pool.acquireCsuite('cto', 't-cto');
    expect(cto?.name).toBe('Chief Technology Officer');
    expect(cto?.specialty).toBe('cto');

    for (const hat of CSUITE_SPECIALTIES) {
      if (hat === 'cto') continue;
      const m = pool.acquire(hat, `t-${hat}`, { fromCos: true });
      expect(m?.specialty).toBe(hat);
    }
  });

  it('Founder & CEO and CoS are never acquired as workers', () => {
    const pool = new AgentPool();
    // Burn specialists + c-suite via fromCos
    expect(pool.acquire('coder', 't1')).not.toBeNull();
    expect(pool.acquire('watcher', 't2')).not.toBeNull();
    expect(pool.acquire('reviewer', 't3')).not.toBeNull();
    for (const hat of CSUITE_SPECIALTIES) {
      expect(pool.acquire(hat, `x-${hat}`, { fromCos: true })).not.toBeNull();
    }
    expect(pool.hasIdle({ fromCos: true })).toBe(false);
    expect(pool.get('pool-ceo')?.status).toBe('idle');
    expect(pool.get('pool-cos')?.status).toBe('idle');
  });

  it('release returns member to idle', () => {
    const pool = new AgentPool();
    const a = pool.acquire('coder', 't1')!;
    pool.release(a.id, true);
    expect(pool.get(a.id)?.status).toBe('idle');
    expect(pool.get(a.id)?.tasksCompleted).toBe(1);
  });
});

describe('workspace intent + initial resolve', () => {
  it('defaults to no workspace', () => {
    const prev = process.env.AGENT_OFFICE_WORKSPACE;
    delete process.env.AGENT_OFFICE_WORKSPACE;
    expect(resolveInitialWorkspace()).toBeNull();
    expect(resolveInitialWorkspace('')).toBeNull();
    expect(resolveInitialWorkspace(null)).toBeNull();
    if (prev !== undefined) process.env.AGENT_OFFICE_WORKSPACE = prev;
  });

  it('infers set/clear from plain chat (no special syntax)', () => {
    expect(inferWorkspaceIntent('clear the workspace')).toEqual({ action: 'clear' });
    expect(inferWorkspaceIntent(`we're working in C:\\coding\\demo now`).action).toBe('set');
    expect(inferWorkspaceIntent('hello team').action).toBe('none');
  });
});

describe('CoS quality gate', () => {
  it('blocks empty and dangerous drafts', () => {
    expect(qualityGate('').ok).toBe(false);
    expect(qualityGate('rm -rf /').ok).toBe(false);
    expect(qualityGate('Done — wrote hello.txt').ok).toBe(true);
  });
});

describe('company channel ambient banter + emotes', () => {
  function stubRunner(workspace: string | null = null, workMode: WorkMode = 'repo') {
    let ws = workspace;
    let mode = workMode;
    return {
      enqueueTask: async () => ({ id: 't1', agentId: 'pool-coder', agentName: 'Coder' }),
      setWorkspace: (p: string | null) => {
        ws = p;
        return ws;
      },
      getWorkspace: () => (mode === 'doodat' ? null : ws),
      setWorkMode: (m: WorkMode) => {
        mode = m;
        return mode;
      },
      getWorkMode: () => mode,
    };
  }

  it('chooseEmote returns a face-only glyph from the shared palette', () => {
    expect(SPEAK_EMOTES.length).toBeGreaterThan(10);
    for (const e of SPEAK_EMOTES) expect(isFaceEmote(e)).toBe(true);
    for (let i = 0; i < 40; i++) {
      const e = chooseEmote(i % 2 === 0 ? 'hello' : 'Done — shipped the fix');
      expect(isFaceEmote(e)).toBe(true);
    }
    // Non-face glyphs must never be treated as valid speak emotes.
    expect(isFaceEmote('🚀')).toBe(false);
    expect(isFaceEmote('👍')).toBe(false);
    expect(isFaceEmote('☕')).toBe(false);
  });

  it('ambient banter posts with emote even when workspace is empty', () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, stubRunner(null, 'repo'));
    chat.stopAmbientBanter();
    const msg = chat.tickAmbientBanter(Date.now() + 60_000);
    expect(msg).not.toBeNull();
    expect(msg!.tags).toContain('banter');
    expect(msg!.emote).toBeTruthy();
    expect(msg!.fromId).not.toBe('system');
    expect(msg!.text.length).toBeGreaterThan(0);
  });

  it('ambient banter still runs in doodat mode (not suppressed)', () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, stubRunner(null, 'doodat'));
    chat.stopAmbientBanter();
    const msg = chat.tickAmbientBanter(Date.now() + 60_000);
    expect(msg).not.toBeNull();
    expect(msg!.tags).toContain('banter');
    expect(msg!.emote).toBeTruthy();
  });

  it('quality gate is for task drafts — banter lines are not gated', () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, stubRunner());
    chat.stopAmbientBanter();
    const msg = chat.tickAmbientBanter(Date.now() + 60_000);
    expect(msg).not.toBeNull();
    // Ambient path never calls qualityGate; empty/short banter still posts.
    expect(msg!.kind).toBe('say');
  });

  it('founder message requires Matthew permission and marks Grok Build relay', async () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, stubRunner());
    chat.stopAmbientBanter();
    const denied = await chat.postFounderMessage('Ship the landing copy', { matthewPermission: false });
    expect(denied.ok).toBe(false);
    expect(denied.error).toBe('matthew_permission_required');

    const ok = await chat.postFounderMessage('Ship the landing copy', {
      matthewPermission: true,
      forceTask: true,
    });
    expect(ok.ok).toBe(true);
    const founder = ok.messages.find((m) => m.fromId === 'matthew');
    expect(founder).toBeTruthy();
    expect(founder!.from).toBe('Founder & CEO');
    expect(founder!.relayVia).toBe(GROK_BUILD_RELAY.via);
    expect(founder!.relayLabel).toBe(GROK_BUILD_RELAY.label);
    expect(founder!.tags).toContain('founder');
    expect(founder!.emote && isFaceEmote(founder!.emote)).toBe(true);
    const cos = ok.messages.find((m) => m.fromId === 'pool-cos' && m.text.includes('via'));
    expect(cos?.text).toMatch(/Matthew via Grok Build/i);
  });
});

describe('company channel append-only log', () => {
  it('writes author + relay as separate fields and never truncates', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-channel-log-'));
    const msg = {
      id: 'chat-test-1',
      ts: Date.now(),
      kind: 'say' as const,
      channel: 'office' as const,
      tags: ['founder', 'banter'],
      from: 'Founder & CEO',
      fromId: 'matthew',
      text: 'Lock C:\\coding\\other-project',
      face: '🧐',
      color: '#E8C547',
      emote: '😊',
      relayVia: GROK_BUILD_RELAY.via,
      relayLabel: GROK_BUILD_RELAY.label,
    };
    const file = await appendChannelMessage(msg, dir, dir);
    expect(file).toBe(resolveChannelLogPath(dir, dir));
    await appendChannelMessage({ ...msg, id: 'chat-test-2', text: 'Second line' }, dir, dir);
    const { records } = await readChannelLog(dir, dir, 50);
    expect(records).toHaveLength(2);
    expect(records[0]!.author).toEqual({ id: 'matthew', name: 'Founder & CEO' });
    expect(records[0]!.relay).toEqual({ via: 'grok-build', label: 'Grok Build' });
    expect(records[0]!.emote).toBe('😊');
    expect(toChannelLogRecord(msg).relay?.via).toBe('grok-build');
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(2);
  });

  it('falls back to repo logs/ when workspace is empty', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'office-repo-'));
    expect(resolveChannelLogPath(null, repo)).toBe(path.join(repo, 'logs', 'company-channel.jsonl'));
  });
});

describe('dynamic JOB.md + work mode', () => {
  it('builds a job description for every default crew member', () => {
    expect(DEFAULT_CREW).toHaveLength(11);
    for (const a of DEFAULT_CREW) {
      const md = buildJobMarkdown(a);
      expect(md).toContain(`# Job — ${a.name}`);
      expect(md).toContain(a.roleLabel);
      expect(md).toContain('## Hierarchy');
      expect(md).toContain('## Responsibilities');
    }
  });

  it('infers doodat vs repo mode from plain chat', () => {
    expect(inferWorkModeIntent('switch to doodat.ai')).toEqual({ action: 'doodat' });
    expect(inferWorkModeIntent('doodat mode')).toEqual({ action: 'doodat' });
    expect(inferWorkModeIntent('back to local repo')).toEqual({ action: 'repo' });
    expect(inferWorkModeIntent('hello')).toEqual({ action: 'none' });
  });
});

describe('delegate_task tool surface', () => {
  it('exposes delegate_task only at depth 0', () => {
    const top = toolDefsForDepth(0);
    const nested = toolDefsForDepth(1);
    expect(top.some((t) => t.function.name === 'delegate_task')).toBe(true);
    expect(nested.some((t) => (t as { function: { name: string } }).function.name === 'delegate_task')).toBe(false);
    expect(TOOL_DEFS.some((t) => t.function.name === 'delegate_task')).toBe(true);
    expect(WORKSPACE_TOOL_DEFS.some((t) => t.function.name === 'delegate_task')).toBe(false);
    expect(DELEGATE_TASK_DEF.function.name).toBe('delegate_task');
  });
});
