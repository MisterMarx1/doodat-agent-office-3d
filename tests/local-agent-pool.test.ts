import { describe, expect, it } from 'vitest';
import { resolveInitialWorkspace } from '../server/app.ts';
import { buildJobMarkdown } from '../server/local-agent/job-description.ts';
import { qualityGate } from '../server/local-agent/office-chat.ts';
import {
  AgentPool,
  CSUITE_SPECIALTIES,
  DEFAULT_CREW,
  inferSpecialty,
  isCsuiteSpecialty,
} from '../server/local-agent/pool.ts';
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
    expect(cto?.name).toBe('CTO');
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
