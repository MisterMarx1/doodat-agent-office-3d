import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OfficeEngine } from '../shared/engine.ts';
import { LocalAgentRunner } from '../server/local-agent/runner.ts';
import { resetHierarchyFacade } from '../server/local-agent/hierarchy.ts';
import { COMPLETED_TASK_TTL_MS } from '../server/local-agent/status-slim.ts';

vi.mock('../server/local-agent/detect.ts', () => ({
  detectOllama: vi.fn(async () => ({
    ok: true,
    baseUrl: 'http://127.0.0.1:11434',
    model: 'test-model',
    models: ['test-model'],
    chatModels: ['test-model'],
    chatModelDetails: [],
  })),
}));

vi.mock('../server/local-agent/runtimes/lookatmyquant.ts', () => ({
  detectLookAtMyQuant: vi.fn(async () => ({
    available: false,
    cli: null,
    version: null,
    note: 'not installed',
  })),
}));

describe('runner status slim + prune', () => {
  let runner: LocalAgentRunner | null = null;

  beforeEach(() => {
    resetHierarchyFacade();
  });

  afterEach(() => {
    runner?.chat.stopAmbientBanter();
    runner = null;
    resetHierarchyFacade();
  });

  it('omits progress on non-active tasks in status payload', async () => {
    runner = new LocalAgentRunner(new OfficeEngine(), null);
    runner.chat.stopAmbientBanter();

    const tasks = (runner as unknown as { tasks: Map<string, { id: string; phase: string; startedAt: number; finishedAt?: number; progress: unknown[] }> }).tasks;
    tasks.set('old', {
      id: 'old',
      phase: 'done',
      startedAt: Date.now() - 1_000,
      finishedAt: Date.now() - 500,
      progress: [{ ts: 1, event: 'done' }, { ts: 2, event: 'x' }],
    });
    tasks.set('live', {
      id: 'live',
      phase: 'running',
      startedAt: Date.now(),
      progress: [{ ts: 3, event: 'running' }, { ts: 4, event: 'tool.ok' }],
    });
    (runner as unknown as { activeTaskId: string }).activeTaskId = 'live';
    (runner as unknown as { last: { id: string } }).last = { id: 'old' } as never;

    const status = await runner.status();
    expect(status.tasks.live!.progress).toHaveLength(2);
    expect(status.tasks.old!.progress).toHaveLength(2); // last keeps progress
    // Inject a third completed task — should ship empty progress.
    tasks.set('other', {
      id: 'other',
      phase: 'error',
      startedAt: Date.now() - 200,
      finishedAt: Date.now() - 100,
      progress: [{ ts: 9, event: 'error' }],
    });
    const again = await runner.status();
    expect(again.tasks.other!.progress).toEqual([]);
  });

  it('pruneTaskMap drops expired completed tasks', () => {
    runner = new LocalAgentRunner(new OfficeEngine(), null);
    runner.chat.stopAmbientBanter();
    const now = Date.now();
    const tasks = (runner as unknown as { tasks: Map<string, { id: string; phase: string; startedAt: number; finishedAt?: number; progress: unknown[] }> }).tasks;
    tasks.set('ancient', {
      id: 'ancient',
      phase: 'done',
      startedAt: now - COMPLETED_TASK_TTL_MS - 10_000,
      finishedAt: now - COMPLETED_TASK_TTL_MS - 5_000,
      progress: [],
    });
    tasks.set('keep-run', {
      id: 'keep-run',
      phase: 'running',
      startedAt: now,
      progress: [],
    });
    const deleted = runner.pruneTaskMap(now);
    expect(deleted).toBe(1);
    expect(tasks.has('ancient')).toBe(false);
    expect(tasks.has('keep-run')).toBe(true);
  });

  it('status includes eventStoreLoaded and patrol.nextDueByAgent', async () => {
    runner = new LocalAgentRunner(new OfficeEngine(), null);
    runner.chat.stopAmbientBanter();
    const status = await runner.status();
    expect(status).toHaveProperty('eventStoreLoaded');
    expect(typeof status.eventStoreLoaded).toBe('boolean');
    expect(status.patrol).toBeDefined();
    expect(status.patrol!.nextDueByAgent).toBeDefined();
    const dues = status.patrol!.nextDueByAgent!;
    expect(Object.keys(dues).length).toBeGreaterThan(0);
    for (const ts of Object.values(dues)) {
      expect(typeof ts).toBe('number');
      expect(Number.isFinite(ts)).toBe(true);
    }
  });
});
