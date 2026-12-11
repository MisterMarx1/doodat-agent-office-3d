/**
 * Status payload helpers — prune finished tasks in the runner Map and slim
 * list payloads so clients don't re-download every progress line every poll.
 */

export const COMPLETED_TASK_TTL_MS = 5 * 60_000;
export const MAX_COMPLETED_TASKS = 24;

export type SlimTaskPhase = 'queued' | 'running' | 'done' | 'error';

export type SlimTaskProgressEntry = {
  ts: number;
  event: string;
  detail?: string;
};

/** Minimal task shape shared by prune + slim (avoids circular import with runner). */
export type SlimTaskRecord = {
  id: string;
  phase: SlimTaskPhase;
  startedAt: number;
  finishedAt?: number;
  progress: SlimTaskProgressEntry[];
};

export type PruneCompletedOpts = {
  now?: number;
  ttlMs?: number;
  maxCompleted?: number;
  /** Never delete these ids (active + last). */
  keepIds?: Iterable<string>;
};

/** True when the task has left the live queue. */
export function isCompletedPhase(phase: SlimTaskPhase): boolean {
  return phase === 'done' || phase === 'error';
}

/**
 * Drop old completed tasks from the runner Map. Keeps all queued/running,
 * plus `keepIds`, then the newest `maxCompleted` finished records within TTL.
 * Returns the number of deleted entries.
 */
export function pruneCompletedTasks<T extends SlimTaskRecord>(
  tasks: Map<string, T>,
  opts: PruneCompletedOpts = {},
): number {
  const now = opts.now ?? Date.now();
  const ttlMs = opts.ttlMs ?? COMPLETED_TASK_TTL_MS;
  const maxCompleted = opts.maxCompleted ?? MAX_COMPLETED_TASKS;
  const keep = new Set(opts.keepIds ?? []);

  const completed: T[] = [];
  for (const t of tasks.values()) {
    if (keep.has(t.id)) continue;
    if (!isCompletedPhase(t.phase)) continue;
    completed.push(t);
  }

  completed.sort((a, b) => {
    const af = a.finishedAt ?? a.startedAt;
    const bf = b.finishedAt ?? b.startedAt;
    return bf - af;
  });

  let deleted = 0;
  for (let i = 0; i < completed.length; i++) {
    const t = completed[i]!;
    const finishedAt = t.finishedAt ?? t.startedAt;
    const expired = now - finishedAt > ttlMs;
    const overCap = i >= maxCompleted;
    if (expired || overCap) {
      if (tasks.delete(t.id)) deleted += 1;
    }
  }
  return deleted;
}

/**
 * Build the status `tasks` object: full record (incl. progress) only for
 * `activeTaskId` and `lastId`; every other task ships with `progress: []`.
 */
export function slimTasksForStatus<T extends SlimTaskRecord>(
  tasks: Iterable<[string, T]> | Map<string, T> | Record<string, T>,
  activeTaskId: string | null,
  lastId?: string | null,
): Record<string, T> {
  const keepProgress = new Set<string>();
  if (activeTaskId) keepProgress.add(activeTaskId);
  if (lastId) keepProgress.add(lastId);

  const entries: Array<[string, T]> =
    tasks instanceof Map
      ? [...tasks.entries()]
      : Array.isArray(tasks)
        ? (tasks as Array<[string, T]>)
        : Object.entries(tasks);

  const out: Record<string, T> = {};
  for (const [id, rec] of entries) {
    if (keepProgress.has(id)) {
      out[id] = rec;
      continue;
    }
    if (!rec.progress.length) {
      out[id] = rec;
      continue;
    }
    out[id] = { ...rec, progress: [] };
  }
  return out;
}
