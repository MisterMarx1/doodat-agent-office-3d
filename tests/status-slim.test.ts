import { describe, expect, it } from 'vitest';
import {
  COMPLETED_TASK_TTL_MS,
  MAX_COMPLETED_TASKS,
  pruneCompletedTasks,
  slimTasksForStatus,
  type SlimTaskRecord,
} from '../server/local-agent/status-slim.ts';

function task(
  id: string,
  phase: SlimTaskRecord['phase'],
  opts: { startedAt?: number; finishedAt?: number; progressLen?: number } = {},
): SlimTaskRecord {
  const progress = Array.from({ length: opts.progressLen ?? 3 }, (_, i) => ({
    ts: (opts.startedAt ?? 1_000) + i,
    event: `e${i}`,
  }));
  return {
    id,
    phase,
    startedAt: opts.startedAt ?? 1_000,
    finishedAt: opts.finishedAt,
    progress,
  };
}

describe('pruneCompletedTasks', () => {
  it('keeps running/queued and keepIds; drops expired completed', () => {
    const now = 1_000_000;
    const map = new Map<string, SlimTaskRecord>([
      ['run', task('run', 'running')],
      ['keep', task('keep', 'done', { finishedAt: now - COMPLETED_TASK_TTL_MS - 1 })],
      ['old', task('old', 'error', { finishedAt: now - COMPLETED_TASK_TTL_MS - 5_000 })],
      ['fresh', task('fresh', 'done', { finishedAt: now - 1_000 })],
    ]);
    const deleted = pruneCompletedTasks(map, { now, keepIds: ['keep'] });
    expect(deleted).toBe(1);
    expect([...map.keys()].sort()).toEqual(['fresh', 'keep', 'run']);
  });

  it('caps completed tasks to the newest N', () => {
    const now = 10_000;
    const map = new Map<string, SlimTaskRecord>();
    for (let i = 0; i < MAX_COMPLETED_TASKS + 5; i++) {
      const id = `t${i}`;
      map.set(id, task(id, 'done', { finishedAt: now - i * 10 }));
    }
    map.set('active', task('active', 'queued'));
    const deleted = pruneCompletedTasks(map, { now, maxCompleted: MAX_COMPLETED_TASKS });
    expect(deleted).toBe(5);
    expect(map.has('active')).toBe(true);
    expect(map.size).toBe(MAX_COMPLETED_TASKS + 1);
    expect(map.has('t0')).toBe(true);
    expect(map.has(`t${MAX_COMPLETED_TASKS + 4}`)).toBe(false);
  });
});

describe('slimTasksForStatus', () => {
  it('keeps progress only for activeTaskId and lastId', () => {
    const map = new Map<string, SlimTaskRecord>([
      ['a', task('a', 'running', { progressLen: 4 })],
      ['b', task('b', 'done', { progressLen: 6 })],
      ['c', task('c', 'error', { progressLen: 2 })],
    ]);
    const slim = slimTasksForStatus(map, 'a', 'b');
    expect(slim.a!.progress).toHaveLength(4);
    expect(slim.b!.progress).toHaveLength(6);
    expect(slim.c!.progress).toEqual([]);
    // Original map untouched.
    expect(map.get('c')!.progress).toHaveLength(2);
  });

  it('omits progress for every list entry when neither active nor last', () => {
    const slim = slimTasksForStatus(
      {
        x: task('x', 'done', { progressLen: 5 }),
        y: task('y', 'queued', { progressLen: 1 }),
      },
      null,
      null,
    );
    expect(slim.x!.progress).toEqual([]);
    expect(slim.y!.progress).toEqual([]);
  });
});
