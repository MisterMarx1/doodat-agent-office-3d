/**
 * Whisper handler — target resolution + mode resolution via injected policy.
 */
import type { PoolAgent } from '../../pool.ts';
import { MATTHEW_ID, type OrgGraphQueries } from '../graph.ts';
import type { HierarchyPolicy, WhisperMode } from '../policy.ts';

export interface WhisperHandler {
  canWhisper(fromId: string, toId: string): boolean;
  canIssueBlockingWhisper(fromId: string, toId: string): boolean;
  resolveWhisperMode(
    fromId: string,
    toId: string,
    requested?: WhisperMode,
  ): { ok: true; mode: WhisperMode } | { ok: false; error: string };
  resolveWhisperTarget(
    raw: string,
    crew: ReadonlyArray<Pick<PoolAgent, 'id' | 'name'>>,
  ): { id: string; name: string } | null;
}

export function createWhisperHandler(deps: {
  policy: HierarchyPolicy;
  graph: OrgGraphQueries;
}): WhisperHandler {
  const { policy } = deps;
  return {
    canWhisper: (a, b) => policy.canWhisper(a, b),
    canIssueBlockingWhisper: (a, b) => policy.canIssueBlockingWhisper(a, b),
    resolveWhisperMode: (a, b, r) => policy.resolveWhisperMode(a, b, r),
    resolveWhisperTarget: (raw, crew) => {
      const t = raw.trim().toLowerCase();
      if (!t) return null;
      if (t === 'matthew' || t === 'founder' || t === 'ceo' || t === 'founder & ceo') {
        return { id: MATTHEW_ID, name: 'Founder & CEO' };
      }
      const hit = crew.find((m) => m.name.toLowerCase() === t || m.id.toLowerCase() === t);
      if (hit) return { id: hit.id, name: hit.name };
      const partial = crew.find((m) => m.name.toLowerCase().includes(t));
      return partial ? { id: partial.id, name: partial.name } : null;
    },
  };
}
