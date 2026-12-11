import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentEventStore,
  appendAgentEvent,
  badgeCounts,
  createMemoryAgentEventStore,
  queryAgentEvents,
  setAgentEventStore,
} from '../server/local-agent/agent-event-store.ts';

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'agent-events-'));
}

describe('agent-event-store', () => {
  let store: AgentEventStore;
  let dir: string | undefined;

  afterEach(async () => {
    await store?.flush();
    setAgentEventStore(null);
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    dir = undefined;
  });

  async function freshStore(disk = false): Promise<AgentEventStore> {
    if (disk) {
      dir = await tempDir();
      store = new AgentEventStore(dir);
    } else {
      store = createMemoryAgentEventStore();
    }
    setAgentEventStore(store);
    await store.load();
    return store;
  }

  it('appends and filters by agent, type, and time range', async () => {
    await freshStore();
    const t0 = 1_000_000;
    appendAgentEvent({
      type: 'whisper',
      agentId: 'pool-cos',
      fromId: 'pool-cos',
      toId: 'pool-coder',
      text: 'soft nudge',
      mode: 'soft',
      ts: t0,
      id: 'w1',
    });
    appendAgentEvent({
      type: 'banter',
      agentId: 'pool-coder',
      fromId: 'pool-coder',
      toId: 'pool-coder',
      text: 'self aside',
      tags: ['self', 'banter'],
      ts: t0 + 1_000,
      id: 'b1',
    });
    appendAgentEvent({
      type: 'probe',
      agentId: 'pool-sentinel',
      text: '[site health] 200',
      ts: t0 + 2_000,
      id: 'p1',
      finding: {
        url: 'https://dodat.ai/',
        ok: true,
        status: 200,
        focus: 'site health + vitals',
        specialty: 'sentinel',
        severity: null,
        title: 'dodat',
        vitalsSummary: 'scripts=3 imgs=1',
        escalated: false,
      },
    });
    appendAgentEvent({
      type: 'whisper',
      agentId: 'matthew',
      fromId: 'matthew',
      toId: 'pool-cos',
      text: 'blocking',
      mode: 'blocking',
      ts: t0 + 3_000,
      id: 'w2',
    });

    const byAgent = queryAgentEvents({ agentId: 'pool-coder', limit: 50 });
    expect(byAgent.map((e) => e.id).sort()).toEqual(['b1', 'w1']);

    const probes = queryAgentEvents({ type: 'probe' });
    expect(probes).toHaveLength(1);
    expect(probes[0]!.finding?.ok).toBe(true);
    expect(probes[0]!.finding?.focus).toBe('site health + vitals');

    const whispers = queryAgentEvents({ type: ['whisper', 'banter'], order: 'desc' });
    expect(whispers.map((e) => e.id)).toEqual(['w2', 'b1', 'w1']);

    const ranged = queryAgentEvents({ since: t0 + 1_500, until: t0 + 2_500 });
    expect(ranged.map((e) => e.id)).toEqual(['p1']);
  });

  it('sorts by ts desc by default and supports offset/limit', async () => {
    await freshStore();
    for (let i = 0; i < 5; i++) {
      appendAgentEvent({
        type: 'whisper',
        agentId: 'pool-cos',
        fromId: 'pool-cos',
        toId: 'pool-coder',
        text: `m${i}`,
        ts: 1000 + i,
        id: `id-${i}`,
      });
    }
    const page = queryAgentEvents({ limit: 2, offset: 1 });
    expect(page.map((e) => e.id)).toEqual(['id-3', 'id-2']);
  });

  it('badgeCounts and agentsWithRecent respect since/types', async () => {
    await freshStore();
    const now = Date.now();
    appendAgentEvent({
      type: 'probe',
      agentId: 'pool-sentinel',
      text: 'old',
      ts: now - 60 * 60_000,
      id: 'old',
    });
    appendAgentEvent({
      type: 'probe',
      agentId: 'pool-sentinel',
      text: 'new',
      ts: now - 1_000,
      id: 'new-p',
    });
    appendAgentEvent({
      type: 'whisper',
      agentId: 'pool-cos',
      fromId: 'pool-cos',
      toId: 'pool-coder',
      text: 'hi',
      ts: now - 500,
      id: 'new-w',
    });

    const counts = badgeCounts({ since: now - 10_000 });
    expect(counts['pool-sentinel']).toBe(1);
    expect(counts['pool-cos']).toBe(1);
    expect(counts['old']).toBeUndefined();

    const probeOnly = badgeCounts({ since: now - 10_000, types: ['probe'] });
    expect(probeOnly).toEqual({ 'pool-sentinel': 1 });
  });

  it('load-then-append: append before load completes is merged after ready', async () => {
    dir = await tempDir();
    const seed = new AgentEventStore(dir);
    setAgentEventStore(seed);
    await seed.load();
    seed.append({
      type: 'whisper',
      agentId: 'pool-cos',
      fromId: 'pool-cos',
      toId: 'matthew',
      text: 'on disk first',
      ts: 10,
      id: 'disk-1',
    });
    await seed.flush();

    // Fresh store — not loaded yet (boot race: writers may fire before await load).
    const racing = new AgentEventStore(dir);
    setAgentEventStore(racing);
    store = racing;
    expect(racing.isLoaded).toBe(false);

    appendAgentEvent({
      type: 'banter',
      agentId: 'pool-coder',
      fromId: 'pool-coder',
      toId: 'pool-coder',
      text: 'before load',
      ts: 20,
      id: 'race-1',
    });
    // Buffered — must not appear in indexes or falsely mark the store loaded.
    expect(racing.isLoaded).toBe(false);
    expect(queryAgentEvents({ limit: 50 }).map((e) => e.id)).not.toContain('race-1');
    expect(queryAgentEvents({ limit: 50 }).map((e) => e.id)).not.toContain('disk-1');

    await racing.load();
    await racing.whenReady();

    expect(racing.isLoaded).toBe(true);
    const ids = queryAgentEvents({ limit: 10, order: 'asc' }).map((e) => e.id);
    expect(ids).toEqual(['disk-1', 'race-1']);
  });

  it('persists to JSONL and reloads indexes', async () => {
    await freshStore(true);
    appendAgentEvent({
      type: 'whisper',
      agentId: 'pool-cos',
      fromId: 'pool-cos',
      toId: 'matthew',
      text: 'persist me',
      mode: 'soft',
      ts: 42,
      id: 'persist-1',
      emote: '👋',
      tags: ['self'],
    });
    appendAgentEvent({
      type: 'probe',
      agentId: 'pool-quality',
      text: 'probe line',
      ts: 99,
      id: 'persist-2',
      finding: {
        url: 'https://dodat.ai/',
        ok: false,
        status: 503,
        severity: 'critical',
        code: 'site_down',
        escalated: true,
      },
    });
    await store.flush();

    const raw = await fs.readFile(store.path, 'utf8');
    const lines = raw.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!).id).toBe('persist-1');

    const reloaded = new AgentEventStore(dir!);
    const { count } = await reloaded.load();
    expect(count).toBe(2);
    setAgentEventStore(reloaded);
    store = reloaded;

    const all = queryAgentEvents({ limit: 10, order: 'asc' });
    expect(all.map((e) => e.id)).toEqual(['persist-1', 'persist-2']);
    expect(all[1]!.finding?.escalated).toBe(true);
    expect(reloaded.getLatestProbe()?.id).toBe('persist-2');
  });
});
