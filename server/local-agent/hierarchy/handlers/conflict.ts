/**
 * Conflict / watch-alert routing handler — ethics referee + thin CoS routing.
 */
import { CSUITE_SPECIALTIES, DEFAULT_CREW, ETHICS_OFFICER_ID, ETHICS_OFFICER_NAME } from '../../pool.ts';
import { MATTHEW_ID, type OrgGraphQueries } from '../graph.ts';

export type CosSignOff = 'approve' | 'reject' | 'reconsider' | 'pending';
export type CosWatchAlertAction = 'route' | 'escalate_founder';

export interface ConflictHandler {
  boardConflictRefereeId(): string;
  pickUninvolvedArbiter(
    involvedIds: ReadonlyArray<string>,
    availableIds: ReadonlyArray<string>,
  ): string | null;
  watchAlertDelegateTarget(
    domain: 'workload' | 'throughput' | 'channel' | 'escalation' | 'conflict' | 'stuck' | 'banter' | 'general',
  ): { id: string; name: string };
  resolveCosWatchAlertAction(opts: { withinStaffPower: boolean }): CosWatchAlertAction;
}

export function createConflictHandler(deps: { graph: OrgGraphQueries }): ConflictHandler {
  const { graph } = deps;
  return {
    boardConflictRefereeId: () => graph.graph.ethicsId,
    pickUninvolvedArbiter: (involvedIds, availableIds) => {
      const involved = new Set(involvedIds.map(graph.normalizeAgentId));
      involved.add(MATTHEW_ID);
      involved.add(graph.graph.ceoPoolId);
      const avail = new Set(availableIds.map(graph.normalizeAgentId));
      const order = [
        graph.graph.ethicsId,
        graph.graph.cosId,
        graph.graph.watchId,
        ...CSUITE_SPECIALTIES.map((s) => DEFAULT_CREW.find((c) => c.specialty === s)?.id).filter(
          Boolean,
        ) as string[],
        'pool-coder',
        'pool-watcher',
        'pool-reviewer',
      ];
      for (const id of order) {
        if (involved.has(id)) continue;
        if (!avail.has(id)) continue;
        return id;
      }
      return null;
    },
    watchAlertDelegateTarget: (domain) => {
      switch (domain) {
        case 'workload':
          return { id: 'pool-cfo', name: 'Chief Financial Officer' };
        case 'throughput':
          return { id: 'pool-coo', name: 'Chief Operating Officer' };
        case 'channel':
        case 'banter':
          return { id: 'pool-cmo', name: 'Chief Marketing Officer' };
        case 'escalation':
        case 'conflict':
          return { id: ETHICS_OFFICER_ID, name: ETHICS_OFFICER_NAME };
        case 'stuck':
          return { id: 'pool-cto', name: 'Chief Technology Officer' };
        default:
          return { id: 'pool-coo', name: 'Chief Operating Officer' };
      }
    },
    resolveCosWatchAlertAction: (opts) => (opts.withinStaffPower ? 'route' : 'escalate_founder'),
  };
}
