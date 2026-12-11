import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OfficeEngine } from '../shared/engine.ts';
import {
  cosStandbyClientState,
  CosStandbySupervisor,
  COS_PRIMARY_ID,
  isCosStandbyProtectedWired,
} from '../server/local-agent/cos-standby.ts';
import { getHierarchyFacade, resetHierarchyFacade } from '../server/local-agent/hierarchy.ts';
import { LocalAgentRunner } from '../server/local-agent/runner.ts';
import { AgentPool } from '../server/local-agent/pool.ts';
import { buildWatchOfficerAlert, computeOfficeHealth } from '../server/local-agent/office-health.ts';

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

const LEASE_MS = 8_000;

describe('CoS standby supervisor → client closet', () => {
  it('promotes the first numbered replica and restores the primary', () => {
    const sup = new CosStandbySupervisor({ now: () => 1_000_000 });
    const failed = cosStandbyClientState(sup.notePrimaryHealth(false, 'health_check_failed'));
    expect(failed.phase).toBe('active_standby');
    expect(failed.activeId).toBe('cos-standby-0');
    expect(failed.mode).toBe('protected');
    expect(isCosStandbyProtectedWired).toBe(true);
    expect(failed.teleportT).toEqual({
      'cos-standby-0': 1,
      'cos-standby-1': 0,
      'cos-standby-2': 0,
    });

    const again = cosStandbyClientState(sup.notePrimaryHealth(false, 'health_check_failed'));
    expect(again.activeId).toBe('cos-standby-0');

    const restored = cosStandbyClientState(sup.notePrimaryHealth(true));
    expect(restored.phase).toBe('steady');
    expect(restored.activeId).toBe(COS_PRIMARY_ID);
    expect(restored.teleportT['cos-standby-0']).toBe(0);
  });

  it('runProtected queues while failing, then drains on elected standby; restore primary', async () => {
    let clock = 1_000_000;
    const sup = new CosStandbySupervisor({ now: () => clock });

    // Expire standby leases so failPrimary cannot promote yet.
    clock += LEASE_MS + 1;
    const failing = sup.failPrimary('ollama_unavailable');
    expect(failing.phase).toBe('failing');
    expect(failing.activeId).toBe(COS_PRIMARY_ID);
    expect(failing.queueDepth).toBe(0);

    let servedBy: string | null = null;
    const pending = sup.runProtected(async () => {
      servedBy = sup.activeCos().id;
      return 'triage-ok';
    });
    expect(sup.snapshot().queueDepth).toBe(1);
    expect(servedBy).toBeNull();

    // Lease a standby — evaluate promotes and drains the queue.
    clock += 1;
    sup.heartbeat('cos-standby-0', true);
    const afterPromote = cosStandbyClientState(sup.snapshot());
    expect(afterPromote.phase).toBe('active_standby');
    expect(afterPromote.activeId).toBe('cos-standby-0');
    expect(afterPromote.mode).toBe('protected');

    await expect(pending).resolves.toBe('triage-ok');
    expect(servedBy).toBe('cos-standby-0');
    expect(sup.snapshot().queueDepth).toBe(0);

    // While active_standby, further protected work runs immediately on the replica.
    const live = await sup.runProtected(async () => ({
      active: sup.activeCos().id,
      note: 'standby-serves',
    }));
    expect(live).toEqual({ active: 'cos-standby-0', note: 'standby-serves' });

    const restored = cosStandbyClientState(sup.recoverPrimary());
    expect(restored.phase).toBe('steady');
    expect(restored.activeId).toBe(COS_PRIMARY_ID);

    const onPrimary = await sup.runProtected(async () => sup.activeCos().id);
    expect(onPrimary).toBe(COS_PRIMARY_ID);
  });
});

describe('runner drives the hierarchy standby handler', () => {
  let runner: LocalAgentRunner | null = null;

  beforeEach(() => {
    resetHierarchyFacade();
  });

  afterEach(() => {
    runner?.chat.stopAmbientBanter();
    runner = null;
    resetHierarchyFacade();
  });

  it('publishes failover on status and keeps a single Chief of Staff seat', async () => {
    runner = new LocalAgentRunner(new OfficeEngine(), null);
    runner.chat.stopAmbientBanter();

    expect(runner.tickCosStandby()).toMatchObject({ phase: 'steady', activeId: 'pool-cos' });

    const failed = runner.reportCosSeat(false, 'ollama_unavailable');
    expect(failed.phase).toBe('active_standby');
    expect(failed.activeId).toBe('cos-standby-0');
    expect(failed.teleportT['cos-standby-0']).toBe(1);
    expect(getHierarchyFacade().standby.isPrimaryActive()).toBe(false);
    expect(getHierarchyFacade().standby.activeReplicaId()).toBe('cos-standby-0');

    const down = await runner.status();
    expect(down.cosStandby.activeId).toBe('cos-standby-0');
    expect(down.cosStandby.phase).toBe('active_standby');
    expect(down.pool.filter((p) => p.specialty === 'cos')).toHaveLength(1);
    expect(down.pool.some((p) => p.id.startsWith('cos-standby'))).toBe(false);

    const restored = runner.reportCosSeat(true);
    expect(restored.phase).toBe('steady');
    expect(restored.activeId).toBe('pool-cos');
    expect(getHierarchyFacade().standby.isPrimaryActive()).toBe(true);

    const up = await runner.status();
    expect(up.cosStandby).toMatchObject({
      phase: 'steady',
      activeId: 'pool-cos',
      teleportT: { 'cos-standby-0': 0, 'cos-standby-1': 0, 'cos-standby-2': 0 },
      mode: 'protected',
    });
    expect(typeof up.founderSlackArmed).toBe('boolean');
    expect(up.founderSlackArmed).toBe(runner.founderSlackArmed());
  });

  it('reportCosSeat fail → runProtected serves on elected replica; restore primary', async () => {
    runner = new LocalAgentRunner(new OfficeEngine(), null);
    runner.chat.stopAmbientBanter();

    const failed = runner.reportCosSeat(false, 'ollama_unavailable');
    expect(failed.mode).toBe('protected');
    expect(failed.activeId).toBe('cos-standby-0');

    const standby = getHierarchyFacade().standby;
    const served = await standby.runProtected(async () => ({
      activeId: standby.activeReplicaId(),
      primaryActive: standby.isPrimaryActive(),
    }));
    expect(served).toEqual({ activeId: 'cos-standby-0', primaryActive: false });

    runner.reportCosSeat(true);
    const restored = await standby.runProtected(async () => ({
      activeId: standby.activeReplicaId(),
      primaryActive: standby.isPrimaryActive(),
    }));
    expect(restored).toEqual({ activeId: 'pool-cos', primaryActive: true });
  });

  it('status returns cached cosStandby without stacking tickCosStandby', async () => {
    runner = new LocalAgentRunner(new OfficeEngine(), null);
    runner.chat.stopAmbientBanter();
    runner.reportCosSeat(false, 'ollama_unavailable');

    const tickSpy = vi.spyOn(runner, 'tickCosStandby');
    const first = await runner.status();
    const second = await runner.status();
    expect(tickSpy).not.toHaveBeenCalled();
    expect(first.cosStandby).toEqual(runner.getCosStandby());
    expect(second.cosStandby).toEqual(first.cosStandby);
    expect(first.cosStandby.activeId).toBe('cos-standby-0');
  });

  it('does not retarget watch alerts away from pool-cos', () => {
    const pool = new AgentPool();
    const metrics = computeOfficeHealth({
      pool,
      tasks: [{ phase: 'error' }, { phase: 'error' }, { phase: 'error' }],
    });
    const alert = buildWatchOfficerAlert(metrics, 'workload');
    expect(alert?.reportToId).toBe('pool-cos');
    expect(pool.list().filter((m) => m.specialty === 'cos')).toHaveLength(1);
  });
});
