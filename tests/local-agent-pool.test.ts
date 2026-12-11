import { describe, expect, it } from 'vitest';
import { AgentPool, inferSpecialty } from '../server/local-agent/pool.ts';
import { DELEGATE_TASK_DEF, TOOL_DEFS, WORKSPACE_TOOL_DEFS, toolDefsForDepth } from '../server/local-agent/tools.ts';

describe('AgentPool specialty routing', () => {
  it('infers specialty from task text', () => {
    expect(inferSpecialty('review the PR and validate output')).toBe('reviewer');
    expect(inferSpecialty('watch the workspace and list files')).toBe('watcher');
    expect(inferSpecialty('create hello.txt with hi')).toBe('coder');
    expect(inferSpecialty('say hello')).toBe('general');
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

  it('returns null when no idle workers remain (CEO is not a worker)', () => {
    const pool = new AgentPool();
    expect(pool.ceo()?.name).toBe('CEO');
    expect(pool.acquire('coder', 't1')).not.toBeNull();
    expect(pool.acquire('watcher', 't2')).not.toBeNull();
    expect(pool.acquire('reviewer', 't3')).not.toBeNull();
    expect(pool.acquire('general', 't4')).toBeNull();
    expect(pool.hasIdle()).toBe(false);
    // CEO stays idle — Matthew's avatar is never acquired for specialty work
    expect(pool.get('pool-ceo')?.status).toBe('idle');
  });

  it('release returns member to idle', () => {
    const pool = new AgentPool();
    const a = pool.acquire('coder', 't1')!;
    pool.release(a.id, true);
    expect(pool.get(a.id)?.status).toBe('idle');
    expect(pool.get(a.id)?.tasksCompleted).toBe(1);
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
