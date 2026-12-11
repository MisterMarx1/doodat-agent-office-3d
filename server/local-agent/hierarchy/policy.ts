/**
 * Hierarchy policy — authorization rules over an OrgGraphQueries.
 * Who may whisper / block whom; escalation path derivation.
 */
import type { OrgGraphQueries } from './graph.ts';
import { MATTHEW_ID } from './graph.ts';

export type WhisperMode = 'soft' | 'blocking';

export interface HierarchyPolicy {
  canWhisper(fromId: string, toId: string): boolean;
  canIssueBlockingWhisper(fromId: string, toId: string): boolean;
  resolveWhisperMode(
    fromId: string,
    toId: string,
    requested?: WhisperMode,
  ): { ok: true; mode: WhisperMode } | { ok: false; error: string };
  escalationChainToFounder(fromId: string): string[];
  escalationReportTarget(blockerId: string): string | null;
}

/** Build policy against an injected graph query API. */
export function createHierarchyPolicy(q: OrgGraphQueries): HierarchyPolicy {
  const canWhisper = (fromId: string, toId: string): boolean => {
    if (!fromId || !toId || fromId === toId) return false;
    if (fromId === MATTHEW_ID || fromId === q.graph.ceoPoolId) {
      return toId !== MATTHEW_ID && toId !== q.graph.ceoPoolId;
    }
    if (toId === MATTHEW_ID || toId === q.graph.ceoPoolId) {
      const fromTier = q.tierForAgentId(fromId);
      return fromTier != null && fromTier > 0;
    }
    const fromTier = q.tierForAgentId(fromId);
    const toTier = q.tierForAgentId(toId);
    if (fromTier == null || toTier == null) return false;
    return fromTier !== toTier;
  };

  const canIssueBlockingWhisper = (fromId: string, toId: string): boolean => q.isSuperior(fromId, toId);

  return {
    canWhisper,
    canIssueBlockingWhisper,
    resolveWhisperMode: (fromId, toId, requested: WhisperMode = 'soft') => {
      if (!canWhisper(fromId, toId)) return { ok: false, error: 'whisper_not_allowed' };
      if (requested === 'blocking') {
        if (!canIssueBlockingWhisper(fromId, toId)) {
          return { ok: false, error: 'blocking_requires_superior' };
        }
        return { ok: true, mode: 'blocking' };
      }
      return { ok: true, mode: 'soft' };
    },
    escalationChainToFounder: (fromId: string) => {
      const chain: string[] = [];
      let cur: string | null = q.immediateSuperiorId(fromId);
      const guard = new Set<string>();
      while (cur && !guard.has(cur)) {
        guard.add(cur);
        chain.push(cur);
        cur = q.immediateSuperiorId(cur);
      }
      return chain;
    },
    escalationReportTarget: (blockerId: string) => q.immediateSuperiorId(blockerId),
  };
}
