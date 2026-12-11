/**
 * Standby failover handler — wraps CosStandbySupervisor with hierarchy DI.
 * Standbys are Chief of Staff replicas (numbered ball caps 1–3), not distinct roles.
 */
import {
  CosStandbySupervisor,
  COS_PRIMARY_ID,
  COS_STANDBY_COUNT,
  COS_STANDBY_HATS,
  type CosReplicaId,
  type CosSupervisorSnapshot,
  type CosStandbyHat,
} from '../../cos-standby.ts';
import type { OrgGraphQueries } from '../graph.ts';

export interface StandbyHandler {
  supervisor: CosStandbySupervisor;
  primaryId: typeof COS_PRIMARY_ID;
  standbyCount: typeof COS_STANDBY_COUNT;
  hats: readonly CosStandbyHat[];
  snapshot(): CosSupervisorSnapshot;
  /** Apply one primary health sample (heartbeat, promote, or restore). */
  notePrimaryHealth(healthy: boolean, reason?: string): CosSupervisorSnapshot;
  failPrimary(reason?: string): CosSupervisorSnapshot;
  recoverPrimary(): CosSupervisorSnapshot;
  activeReplicaId(): CosReplicaId;
  /** True when active seat is still the graph CoS id (primary). */
  isPrimaryActive(): boolean;
  /**
   * Circuit breaker around CoS triage / model work.
   * Queues while promoting; runs on the elected replica once active.
   */
  runProtected<T>(run: () => Promise<T>): Promise<T>;
}

export function createStandbyHandler(deps: {
  graph: OrgGraphQueries;
  supervisor?: CosStandbySupervisor;
}): StandbyHandler {
  const supervisor = deps.supervisor ?? new CosStandbySupervisor();
  return {
    supervisor,
    primaryId: COS_PRIMARY_ID,
    standbyCount: COS_STANDBY_COUNT,
    hats: COS_STANDBY_HATS,
    snapshot: () => supervisor.snapshot(),
    notePrimaryHealth: (healthy, reason) => supervisor.notePrimaryHealth(healthy, reason),
    failPrimary: (reason) => supervisor.failPrimary(reason),
    recoverPrimary: () => supervisor.recoverPrimary(),
    activeReplicaId: () => supervisor.snapshot().activeId,
    isPrimaryActive: () => supervisor.snapshot().activeId === deps.graph.graph.cosId,
    runProtected: (run) => supervisor.runProtected(run),
  };
}
