import { describe, expect, it, vi } from 'vitest';
import {
  classifyPatrolFinding,
  DODAT_PATROL_SPECS,
  DodatPatrolScheduler,
  formatPatrolAside,
  patrolCoversDefaultCrew,
  patrolUrlFor,
} from '../server/local-agent/dodat-patrol.ts';
import type { DodatProbeResult } from '../server/local-agent/browse-dodat.ts';
import { OfficeChat } from '../server/local-agent/office-chat.ts';
import { AgentPool, DEFAULT_CREW } from '../server/local-agent/pool.ts';
import { dodatPatrolEnabled, type WorkMode } from '../server/local-agent/work-mode.ts';

function okProbe(url: string): DodatProbeResult {
  return {
    ok: true,
    url,
    status: 200,
    title: 'dodat',
    vitals: {
      scriptTags: 3,
      imgTags: 1,
      stylesheetLinks: 2,
      hasViewportMeta: true,
      consoleHints: [],
    },
    vitalsHint: 'ok',
    probedAt: Date.now(),
  };
}

function failProbe(url: string): DodatProbeResult {
  return {
    ok: false,
    url,
    status: 503,
    error: 'upstream down',
    vitals: {
      scriptTags: 0,
      imgTags: 0,
      stylesheetLinks: 0,
      hasViewportMeta: false,
      consoleHints: [],
    },
    vitalsHint: 'fail',
    probedAt: Date.now(),
  };
}

describe('dodat patrol schedule', () => {
  it('covers every default crew seat with unique phase offsets', () => {
    expect(patrolCoversDefaultCrew()).toBe(true);
    expect(DODAT_PATROL_SPECS).toHaveLength(DEFAULT_CREW.length);
    const phases = new Set(DODAT_PATROL_SPECS.map((s) => s.phaseMs));
    expect(phases.size).toBe(DODAT_PATROL_SPECS.length);
    const intervals = DODAT_PATROL_SPECS.map((s) => s.intervalMs);
    expect(Math.min(...intervals)).toBeLessThan(Math.max(...intervals));
  });

  it('only runs in dodat mode', () => {
    expect(dodatPatrolEnabled('dodat')).toBe(true);
    expect(dodatPatrolEnabled('repo')).toBe(false);
  });

  it('nextDueByAgent covers every patrol spec', () => {
    const started = 5_000_000;
    const sched = new DodatPatrolScheduler(started);
    const map = sched.nextDueByAgent(started);
    expect(Object.keys(map).sort()).toEqual([...DODAT_PATROL_SPECS.map((s) => s.agentId)].sort());
    for (const spec of DODAT_PATROL_SPECS) {
      expect(map[spec.agentId]).toBe(started + spec.phaseMs);
    }
  });

  it('builds role URLs off the live site', () => {
    const coder = DODAT_PATROL_SPECS.find((s) => s.agentId === 'pool-coder')!;
    expect(patrolUrlFor(coder)).toMatch(/\/docs$/);
  });

  it('fires at most one due idle agent per tick, respecting phase stagger', async () => {
    const pool = new AgentPool();
    const started = 1_000_000;
    const sched = new DodatPatrolScheduler(started);
    const probe = vi.fn(async (url: string) => okProbe(url));

    // Before any phase elapses — nothing due.
    let fired = await sched.tick({
      workMode: 'dodat',
      now: started + 1_000,
      getAgent: (id) => pool.get(id),
      probe,
    });
    expect(fired).toHaveLength(0);

    // First phase (sentinel @ 3s) — one fire.
    fired = await sched.tick({
      workMode: 'dodat',
      now: started + 3_500,
      getAgent: (id) => pool.get(id),
      probe,
    });
    expect(fired).toHaveLength(1);
    expect(fired[0]!.agentId).toBe('pool-sentinel');
    expect(probe).toHaveBeenCalledTimes(1);

    // Same tick window again — already recorded lastRun, not due until interval.
    fired = await sched.tick({
      workMode: 'dodat',
      now: started + 4_000,
      getAgent: (id) => pool.get(id),
      probe,
    });
    expect(fired).toHaveLength(0);

    // Quality phase @ 8s — next due role.
    fired = await sched.tick({
      workMode: 'dodat',
      now: started + 8_500,
      getAgent: (id) => pool.get(id),
      probe,
    });
    expect(fired).toHaveLength(1);
    expect(fired[0]!.agentId).toBe('pool-quality');

    // Repo mode — silent.
    fired = await sched.tick({
      workMode: 'repo',
      now: started + 20_000,
      getAgent: (id) => pool.get(id),
      probe,
    });
    expect(fired).toHaveLength(0);
  });

  it('skips busy agents', async () => {
    const pool = new AgentPool();
    // Watch Officer is not specialty-acquired via acquire(); mark via release-after-fake.
    // Use coder busy + advance to coder's phase instead — acquire is the public busy API.
    expect(pool.acquire('coder', 't1')).not.toBeNull();
    const coder = DODAT_PATROL_SPECS.find((s) => s.agentId === 'pool-coder')!;
    const started = 1_000_000;
    const sched = new DodatPatrolScheduler(started);
    const probe = vi.fn(async (url: string) => okProbe(url));
    // Jump past earlier phases so coder is next; busy coder must be skipped → reviewer fires.
    const fired = await sched.tick({
      workMode: 'dodat',
      now: started + coder.phaseMs + 500,
      getAgent: (id) => pool.get(id),
      probe,
    });
    expect(fired.every((f) => f.agentId !== 'pool-coder')).toBe(true);
    expect(fired[0]?.agentId).not.toBe('pool-coder');
  });

  it('formats a short patrol aside', () => {
    const spec = DODAT_PATROL_SPECS[0]!;
    const line = formatPatrolAside(spec, okProbe('https://dodat.ai/'));
    expect(line).toMatch(/site health/);
    expect(line).toMatch(/200/);
  });

  it('fires postAside with the probe line (whisper path upstream; not channel)', async () => {
    const pool = new AgentPool();
    const started = 1_000_000;
    const sched = new DodatPatrolScheduler(started);
    const postAside = vi.fn();
    const probe = vi.fn(async (url: string) => okProbe(url));
    const fired = await sched.tick({
      workMode: 'dodat',
      now: started + 3_500,
      getAgent: (id) => pool.get(id),
      probe,
      postAside,
    });
    expect(fired).toHaveLength(1);
    expect(fired[0]!.agentId).toBe('pool-sentinel');
    expect(postAside).toHaveBeenCalledTimes(1);
    expect(postAside).toHaveBeenCalledWith(
      'pool-sentinel',
      expect.stringMatching(/site health/),
    );
  });

  it('probe self-whispers stay off company channel; escalations still announce there', async () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, {
      enqueueTask: async () => ({ id: 't1', agentId: 'pool-sentinel', agentName: 'Chief Watch Officer' }),
      setWorkspace: (p: string | null) => p,
      getWorkspace: () => null,
      setWorkMode: (m: WorkMode) => m,
      getWorkMode: () => 'dodat' as WorkMode,
    });
    chat.stopAmbientBanter();
    const started = 1_000_000;
    const sched = new DodatPatrolScheduler(started);
    await sched.tick({
      workMode: 'dodat',
      now: started + 3_500,
      getAgent: (id) => pool.get(id),
      probe: async (url) => okProbe(url),
      postAside: (agentId, text) => {
        chat.postSelfAside(agentId, text, { tags: ['self', 'patrol'] });
      },
    });
    const whispers = chat.listWhispers();
    expect(whispers.some((w) => w.tags?.includes('patrol'))).toBe(true);
    expect(chat.list(100, 'office').every((m) => !m.tags.includes('aside'))).toBe(true);

    const esc = chat.announcePatrolEscalation({
      fromAgentId: 'pool-sentinel',
      findingSummary: 'Live site probe failed',
      severity: 'critical',
      agentId: 'pool-quality',
      agentName: 'Chief Quality Officer',
      taskId: 'task-1',
      taskPreview: 'Investigate site health',
    });
    expect(esc.kind).toBe('task');
    expect(esc.tags).toEqual(expect.arrayContaining(['task', 'patrol']));
    expect(chat.list(100, 'office').some((m) => m.id === esc.id)).toBe(true);
  });

  it('classifies site-down → Watch, console noise → Quality, docs 404 → coder', () => {
    const watch = DODAT_PATROL_SPECS.find((s) => s.agentId === 'pool-sentinel')!;
    const quality = DODAT_PATROL_SPECS.find((s) => s.agentId === 'pool-quality')!;
    const coder = DODAT_PATROL_SPECS.find((s) => s.agentId === 'pool-coder')!;

    const down = classifyPatrolFinding(watch, failProbe('https://dodat.ai/'));
    expect(down.kind).toBe('issue');
    if (down.kind === 'issue') expect(down.specialty).toBe('sentinel');

    const noisy = classifyPatrolFinding(quality, {
      ...okProbe('https://dodat.ai/'),
      vitals: {
        scriptTags: 1,
        imgTags: 0,
        stylesheetLinks: 0,
        hasViewportMeta: true,
        consoleHints: ['Uncaught TypeError', 'failed to fetch'],
      },
    });
    expect(noisy.kind).toBe('issue');
    if (noisy.kind === 'issue') expect(noisy.specialty).toBe('quality');

    const docs = classifyPatrolFinding(coder, {
      ...okProbe('https://dodat.ai/docs'),
      ok: true,
      status: 404,
    });
    expect(docs.kind).toBe('issue');
    if (docs.kind === 'issue') expect(docs.specialty).toBe('coder');
  });

  it('escalates an off finding once (cooldown), and CoS officers are acquirable', async () => {
    const pool = new AgentPool();
    expect(pool.acquire('sentinel', 'esc-1', { fromCos: true })?.id).toBe('pool-sentinel');
    pool.release('pool-sentinel', true);
    expect(pool.hasIdle({ fromCos: true, forSpecialty: 'sentinel' })).toBe(true);

    const started = 1_000_000;
    const sched = new DodatPatrolScheduler(started);
    const escalate = vi.fn(async () => {});
    const probe = vi.fn(async (url: string) => failProbe(url));

    const first = await sched.tick({
      workMode: 'dodat',
      now: started + 3_500,
      getAgent: (id) => pool.get(id),
      probe,
      escalate,
    });
    expect(first[0]?.escalated).toBe(true);
    expect(escalate).toHaveBeenCalledTimes(1);
    expect(escalate.mock.calls[0]![0].specialty).toBe('sentinel');

    // Quality phase with console noise → separate specialty/code → escalates.
    probe.mockImplementation(async (url: string) => ({
      ...okProbe(url),
      vitals: {
        scriptTags: 1,
        imgTags: 0,
        stylesheetLinks: 0,
        hasViewportMeta: true,
        consoleHints: ['boom'],
      },
    }));
    const second = await sched.tick({
      workMode: 'dodat',
      now: started + 8_500,
      getAgent: (id) => pool.get(id),
      probe,
      escalate,
    });
    expect(second[0]?.agentId).toBe('pool-quality');
    expect(second[0]?.escalated).toBe(true);
    expect(escalate.mock.calls[1]![0].specialty).toBe('quality');

    // Same site_down again within cooldown — no second Watch escalate.
    const again = new DodatPatrolScheduler(started);
    const escalate2 = vi.fn(async () => {});
    const down = vi.fn(async (url: string) => failProbe(url));
    await again.tick({
      workMode: 'dodat',
      now: started + 3_500,
      getAgent: (id) => pool.get(id),
      probe: down,
      escalate: escalate2,
    });
    expect(escalate2).toHaveBeenCalledTimes(1);
    await again.tick({
      workMode: 'dodat',
      now: started + 3_500 + 45_000,
      getAgent: (id) => pool.get(id),
      probe: down,
      escalate: escalate2,
    });
    expect(escalate2).toHaveBeenCalledTimes(1);
  });
});
