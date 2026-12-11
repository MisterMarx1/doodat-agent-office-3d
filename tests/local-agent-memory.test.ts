import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendAgentMemory, loadAgentMemory } from '../server/local-agent/memory.ts';
import { ensureTaskBoard, readTaskBoard, upsertTaskCard } from '../server/local-agent/tasks-board.ts';

describe('OpenHarness-style MEMORY.md', () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  it('loads empty memory when files are missing', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ao-mem-'));
    const m = await loadAgentMemory(dir, 'pool-coder');
    expect(m.combined).toBe('');
  });

  it('appends personal memory and seeds shared MEMORY.md', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ao-mem-'));
    await appendAgentMemory(dir, 'pool-coder', {
      task: 'create hello.txt',
      summary: 'wrote hi',
      ok: true,
    });
    const m = await loadAgentMemory(dir, 'pool-coder');
    expect(m.personal).toContain('create hello.txt');
    expect(m.personal).toContain('wrote hi');
    expect(m.combined).toContain('personal memory');
    const shared = await fs.readFile(path.join(dir, 'MEMORY.md'), 'utf8');
    expect(shared).toContain('Crew memory');
  });
});

describe('TASKS.md kanban board', () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  it('creates empty lanes and moves cards between them', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ao-tasks-'));
    await ensureTaskBoard(dir);
    await upsertTaskCard(dir, { lane: 'in-progress', agent: 'Coder', task: 'ship labels' });
    let board = await readTaskBoard(dir);
    expect(board).toMatch(/## in-progress[\s\S]*Coder[\s\S]*ship labels/);

    await upsertTaskCard(dir, { lane: 'done', agent: 'Coder', task: 'ship labels' });
    board = await readTaskBoard(dir);
    expect(board).toMatch(/## done[\s\S]*Coder[\s\S]*ship labels/);
    const inProgress = board.split('## in-progress')[1]?.split('##')[0] ?? '';
    expect(inProgress).not.toContain('ship labels');
  });
});
