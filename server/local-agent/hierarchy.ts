/**
 * Office reporting lines for whisper permissions + escalation (WoW-style directed chat).
 *
 * Founder & CEO → Chief of Staff → C-suite six → Coder / Watcher / Reviewer
 *
 * Whispers:
 *   - Soft (default): mid-task additional context — recipient acknowledges and
 *     incorporates without abandoning current work.
 *   - Blocking: ANY superior may pause a subordinate when off-track. The blocked
 *     work is NOT drafted and NOT restarted from scratch. Instead the blocker
 *     reports upward to their own superior (chain escalates to Founder & CEO).
 *     Each level decides next: reassign, coach, absorb, or pass further up.
 */
import {
  CSUITE_SPECIALTIES,
  DEFAULT_CREW,
  type AgentSpecialty,
  type PoolAgent,
} from './pool.ts';

export type HierarchyTier = 0 | 1 | 2 | 3;

/** Soft mid-task context vs superior-enforced pause + upward report. */
export type WhisperMode = 'soft' | 'blocking';

/** How a superior may resolve an escalated block (office-natural choices). */
export type EscalationDecision = 'reassign' | 'coach' | 'absorb' | 'pass_up' | 'pending';

/** Matthew's chat id (Founder & CEO presence). */
export const MATTHEW_ID = 'matthew';

export function specialtyTier(specialty: AgentSpecialty): HierarchyTier {
  if (specialty === 'ceo') return 0;
  if (specialty === 'cos') return 1;
  if (CSUITE_SPECIALTIES.includes(specialty)) return 2;
  if (specialty === 'coder' || specialty === 'watcher' || specialty === 'reviewer') return 3;
  return 3;
}

export function tierForAgentId(id: string): HierarchyTier | null {
  if (id === MATTHEW_ID || id === 'pool-ceo') return 0;
  const hit = DEFAULT_CREW.find((m) => m.id === id);
  if (!hit) return null;
  return specialtyTier(hit.specialty);
}

function normalizeId(id: string): string {
  return id === MATTHEW_ID ? 'pool-ceo' : id;
}

export function agentDisplayName(id: string): string {
  if (id === MATTHEW_ID || id === 'pool-ceo') return 'Founder & CEO';
  return DEFAULT_CREW.find((m) => m.id === id)?.name ?? id;
}

/**
 * Immediate superior id for escalation.
 * Hands-on → their C-suite peer is not automatic; escalate to CoS.
 * C-suite → CoS. CoS → Founder. Founder has no superior (null).
 */
export function immediateSuperiorId(agentId: string): string | null {
  const id = normalizeId(agentId);
  if (id === 'pool-ceo') return null;
  const tier = tierForAgentId(id);
  if (tier == null) return null;
  if (tier === 1) return MATTHEW_ID; // CoS → Founder
  if (tier === 2) return 'pool-cos'; // C-suite → CoS
  if (tier === 3) return 'pool-cos'; // hands-on → CoS (ops owner under Founder)
  return null;
}

/**
 * Full escalation chain from `fromId` upward to Founder (exclusive of fromId).
 * e.g. Coder → [Chief of Staff, Founder], Chief Financial Officer → [Chief of Staff, Founder],
 * Chief of Staff → [Founder], Founder → []
 */
export function escalationChainToFounder(fromId: string): string[] {
  const chain: string[] = [];
  let cur: string | null = immediateSuperiorId(fromId);
  const guard = new Set<string>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    chain.push(cur);
    cur = immediateSuperiorId(cur);
  }
  return chain;
}

/** First recipient of a block report: the blocker's own superior. */
export function escalationReportTarget(blockerId: string): string | null {
  return immediateSuperiorId(blockerId);
}

/** Display names agents may mention (longest first for linkification). */
export function mentionableNames(): ReadonlyArray<{ id: string; name: string; color: string }> {
  const colors: Record<string, string> = {
    matthew: '#E8C547',
    'pool-ceo': '#E8C547',
    'pool-cos': '#A78BFA',
    'pool-cfo': '#34D399',
    'pool-coo': '#FB923C',
    'pool-cto': '#38BDF8',
    'pool-cio': '#C084FC',
    'pool-cmo': '#F472B6',
    'pool-chro': '#FBBF24',
    'pool-coder': '#6EE7D8',
    'pool-watcher': '#FFB36B',
    'pool-reviewer': '#7FB8FF',
  };
  const rows = [
    { id: MATTHEW_ID, name: 'Matthew', color: colors.matthew },
    ...DEFAULT_CREW.map((m) => ({
      id: m.id,
      name: m.name,
      color: colors[m.id] || '#94A3B8',
    })),
  ];
  return [...rows].sort((a, b) => b.name.length - a.name.length);
}

/** True when `fromId` is strictly above `toId` in the org chart. */
export function isSuperior(fromId: string, toId: string): boolean {
  if (!fromId || !toId || fromId === toId) return false;
  if (fromId === MATTHEW_ID || fromId === 'pool-ceo') {
    return toId !== MATTHEW_ID && toId !== 'pool-ceo';
  }
  const fromTier = tierForAgentId(fromId);
  const toTier = tierForAgentId(normalizeId(toId));
  if (fromTier == null || toTier == null) return false;
  return fromTier < toTier;
}

export function isSubordinate(fromId: string, toId: string): boolean {
  return isSuperior(toId, fromId);
}

/**
 * Soft whisper: Matthew → anyone; otherwise superior↔subordinate (different tiers).
 * Peers cannot whisper.
 */
export function canWhisper(fromId: string, toId: string): boolean {
  if (!fromId || !toId || fromId === toId) return false;
  if (fromId === MATTHEW_ID || fromId === 'pool-ceo') {
    return toId !== MATTHEW_ID && toId !== 'pool-ceo';
  }
  if (toId === MATTHEW_ID || toId === 'pool-ceo') {
    const fromTier = tierForAgentId(fromId);
    return fromTier != null && fromTier > 0;
  }
  const fromTier = tierForAgentId(fromId);
  const toTier = tierForAgentId(toId);
  if (fromTier == null || toTier == null) return false;
  return fromTier !== toTier;
}

/**
 * Blocking whisper: only a superior may pause a subordinate.
 * Founder→CoS, CoS→C-suite, C-suite→hands-on (any superior→subordinate).
 */
export function canIssueBlockingWhisper(fromId: string, toId: string): boolean {
  return isSuperior(fromId, toId);
}

export function resolveWhisperMode(
  fromId: string,
  toId: string,
  requested: WhisperMode = 'soft',
): { ok: true; mode: WhisperMode } | { ok: false; error: string } {
  if (!canWhisper(fromId, toId)) {
    return { ok: false, error: 'whisper_not_allowed' };
  }
  if (requested === 'blocking') {
    if (!canIssueBlockingWhisper(fromId, toId)) {
      return { ok: false, error: 'blocking_requires_superior' };
    }
    return { ok: true, mode: 'blocking' };
  }
  return { ok: true, mode: 'soft' };
}

export interface BlockEscalationReport {
  /** Subordinate who was blocked. */
  subordinateId: string;
  subordinateName: string;
  /** Superior who issued the blocking whisper. */
  blockerId: string;
  blockerName: string;
  /** Blocker's superior who receives this report (null if blocker is Founder). */
  reportToId: string | null;
  reportToName: string | null;
  /** Remaining chain above reportTo, ending at Founder. */
  chainAbove: string[];
  /** What the subordinate was doing. */
  taskSummary: string;
  /** Why they were blocked (whisper text / judgment). */
  blockReason: string;
  context?: string;
  /** Decision slot for the receiving superior. */
  decision: EscalationDecision;
}

/** Build the upward office report for a blocking whisper (no draft / no restart). */
export function buildBlockEscalationReport(input: {
  blockerId: string;
  subordinateId: string;
  taskSummary: string;
  blockReason: string;
  context?: string;
}): BlockEscalationReport {
  const reportToId = escalationReportTarget(input.blockerId);
  const chainFromReport = reportToId ? escalationChainToFounder(reportToId) : [];
  return {
    subordinateId: input.subordinateId,
    subordinateName: agentDisplayName(input.subordinateId),
    blockerId: input.blockerId,
    blockerName: agentDisplayName(input.blockerId),
    reportToId,
    reportToName: reportToId ? agentDisplayName(reportToId) : null,
    chainAbove: chainFromReport,
    taskSummary: input.taskSummary.trim() || '(no task summary)',
    blockReason: input.blockReason.trim() || '(no reason given)',
    context: input.context?.trim() || undefined,
    decision: 'pending',
  };
}

export function formatEscalationReport(r: BlockEscalationReport): string {
  const chain =
    r.chainAbove.length > 0
      ? `Further up if needed: ${r.chainAbove.map(agentDisplayName).join(' → ')}.`
      : r.reportToId
        ? 'You are the next stop before Founder & CEO.'
        : 'Top of chain (Founder & CEO).';
  return [
    `Escalation: ${r.blockerName} blocked ${r.subordinateName}.`,
    `Task: ${r.taskSummary}`,
    `Why: ${r.blockReason}`,
    r.context ? `Context: ${r.context}` : null,
    `Decide: reassign, coach, absorb, or pass up. ${chain}`,
  ]
    .filter(Boolean)
    .join(' ');
}

export function resolveWhisperTarget(
  raw: string,
  crew: ReadonlyArray<Pick<PoolAgent, 'id' | 'name'>>,
): { id: string; name: string } | null {
  const t = raw.trim().toLowerCase();
  if (!t) return null;
  if (t === 'matthew' || t === 'founder' || t === 'ceo' || t === 'founder & ceo') {
    return { id: MATTHEW_ID, name: 'Founder & CEO' };
  }
  const hit = crew.find((m) => m.name.toLowerCase() === t || m.id.toLowerCase() === t);
  if (hit) return { id: hit.id, name: hit.name };
  const partial = crew.find((m) => m.name.toLowerCase().includes(t));
  return partial ? { id: partial.id, name: partial.name } : null;
}
