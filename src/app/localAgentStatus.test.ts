/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  __resetLocalAgentStatusForTests,
  ensureLocalAgentSession,
  officeChatStatusFingerprint,
  rosterStatusFingerprint,
  subscribeLocalAgentStatus,
  type LocalAgentStatusPayload,
} from './localAgentStatus.ts';

afterEach(() => {
  __resetLocalAgentStatusForTests();
  vi.unstubAllGlobals();
});

describe('rosterStatusFingerprint', () => {
  it('changes when pool status or task phase changes', () => {
    const a = rosterStatusFingerprint(
      [{ id: 'pool-coder', name: 'Coder', specialty: 'coder', roleLabel: 'r', status: 'idle' }],
      { t1: { agentId: 'pool-coder', phase: 'running' } },
    );
    const b = rosterStatusFingerprint(
      [{ id: 'pool-coder', name: 'Coder', specialty: 'coder', roleLabel: 'r', status: 'busy' }],
      { t1: { agentId: 'pool-coder', phase: 'running' } },
    );
    const c = rosterStatusFingerprint(
      [{ id: 'pool-coder', name: 'Coder', specialty: 'coder', roleLabel: 'r', status: 'busy' }],
      { t1: { agentId: 'pool-coder', phase: 'done' } },
    );
    expect(a).not.toBe(b);
    expect(b).not.toBe(c);
    expect(a).not.toBe(c);
  });

  it('is stable for identical pool + phases', () => {
    const pool = [{ id: 'pool-cos', name: 'CoS', specialty: 'cos', roleLabel: 'r', status: 'idle', face: '◈' }];
    const tasks = { t: { agentId: 'pool-cos', phase: 'queued' } };
    expect(rosterStatusFingerprint(pool, tasks)).toBe(rosterStatusFingerprint(pool, tasks));
  });
});

describe('officeChatStatusFingerprint', () => {
  it('includes live progress so TaskIntake/OfficeChat update mid-run', () => {
    const base: LocalAgentStatusPayload = {
      busy: true,
      activeTaskId: 't1',
      tasks: {
        t1: {
          id: 't1',
          phase: 'running',
          progress: [{ ts: 1, event: 'loop.start' }],
        },
      },
      pool: [],
    };
    const next: LocalAgentStatusPayload = {
      ...base,
      tasks: {
        t1: {
          id: 't1',
          phase: 'running',
          progress: [
            { ts: 1, event: 'loop.start' },
            { ts: 2, event: 'tool.ok' },
          ],
        },
      },
    };
    expect(officeChatStatusFingerprint(base)).not.toBe(officeChatStatusFingerprint(next));
  });
});

describe('ensureLocalAgentSession', () => {
  it('POSTs /api/local-agent/session once', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/session')) return Response.json({ ok: true });
      return Response.json({});
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await ensureLocalAgentSession()).toBe(true);
    expect(await ensureLocalAgentSession()).toBe(true);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/session'))).toHaveLength(1);
  });
});

describe('subscribeLocalAgentStatus', () => {
  it('fans one status fetch out to multiple listeners (after handshake)', async () => {
    const payload: LocalAgentStatusPayload = {
      busy: false,
      pool: [{ id: 'pool-coder', name: 'Coder', specialty: 'coder', roleLabel: 'r', status: 'idle' }],
      tasks: {},
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/session')) return Response.json({ ok: true });
      return Response.json(payload);
    });
    vi.stubGlobal('fetch', fetchMock);

    const a: LocalAgentStatusPayload[] = [];
    const b: LocalAgentStatusPayload[] = [];
    const offA = subscribeLocalAgentStatus((s) => {
      if (s) a.push(s);
    });
    const offB = subscribeLocalAgentStatus((s) => {
      if (s) b.push(s);
    });

    await vi.waitFor(() => {
      expect(a.length).toBeGreaterThan(0);
      expect(b.length).toBeGreaterThan(0);
    });
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/session'))).toHaveLength(1);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/status'))).toHaveLength(1);
    expect(a[0]?.pool?.[0]?.id).toBe('pool-coder');
    expect(b[0]?.pool?.[0]?.id).toBe('pool-coder');

    offA();
    offB();
  });
});
