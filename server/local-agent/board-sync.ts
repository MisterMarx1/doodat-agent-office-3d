/**
 * Shared office-board state sync.
 *
 * Chat · Grok Build relay · UI click all converge here. Conflicting simultaneous
 * edits do NOT last-write-wins and do NOT prompt Matthew — they go to the
 * Chief Ethics Officer (committee + charter recommendation), then mandatory
 * Chief of Staff sign-off before anything applies.
 *
 * @experimental unwired — not imported from runner / office-chat yet.
 * See `isBoardSyncWired` and `server/local-agent/stubs/README.md`.
 * Do not claim implemented / treat as live production path.
 */
import {
  agentDisplayName,
  boardConflictRefereeId,
  pickUninvolvedArbiter,
  type CosSignOff,
} from './hierarchy.ts';
import { ETHICS_OFFICER_ID, ETHICS_OFFICER_NAME, type AgentPool } from './pool.ts';
import type { WorkMode } from './work-mode.ts';

export type BoardId = 'mission-control' | 'shift-board';

/** Equal-rank mutation sources. */
export type BoardEditSource = 'chat' | 'grok-build' | 'ui';

export interface MissionControlSettings {
  workspace: string | null;
  workMode: WorkMode;
}

/** Shift board (Chief Financial Officer domain) — live workload pie + display prefs. */
export interface ShiftBoardSettings {
  /** Specialty → weight percent; should sum ≈ 100 when customized. */
  allocation: Record<string, number>;
  /** When true, pies track live pool busy/done instead of fixed allocation. */
  liveTracking: boolean;
  showLegend: boolean;
}

export interface BoardState {
  'mission-control': MissionControlSettings;
  'shift-board': ShiftBoardSettings;
}

export interface BoardEditProposal {
  id: string;
  ts: number;
  boardId: BoardId;
  source: BoardEditSource;
  /** Actor id (matthew, pool-*, ui). */
  actorId: string;
  actorLabel: string;
  patch: Partial<MissionControlSettings> | Partial<ShiftBoardSettings>;
  /** Human-readable intent for channel / committee. */
  summary: string;
}

export interface BoardConflictCase {
  id: string;
  boardId: BoardId;
  proposals: [BoardEditProposal, BoardEditProposal];
  refereeId: string;
  committeeIds: string[];
  /** Charter articles cited (e.g. A, D). */
  articles: string[];
  recommendation: {
    winnerProposalId: string;
    reasoning: string;
  } | null;
  cosSignOff: CosSignOff;
  cosNote?: string;
  status: 'deliberating' | 'awaiting_cos' | 'applied' | 'rejected' | 'reconsidering';
}

export interface BoardSyncApplyHooks {
  applyMissionControl: (next: MissionControlSettings) => void;
  applyShiftBoard?: (next: ShiftBoardSettings) => void;
  /** Post to company channel (referee ruling, CoS decision, applied edits). */
  logChannel: (opts: {
    fromId: string;
    from: string;
    text: string;
    tags?: string[];
  }) => void;
  /** Idle agent ids eligible for committee seats. */
  availableAgentIds: () => string[];
}

const CONFLICT_WINDOW_MS = 2_500;

export function defaultShiftAllocation(): Record<string, number> {
  return {
    cfo: 12,
    coo: 12,
    cto: 14,
    cio: 10,
    cmo: 10,
    chro: 8,
    ethics: 6,
    sentinel: 8,
    coder: 10,
    watcher: 5,
    reviewer: 5,
  };
}

export function defaultBoardState(mc: MissionControlSettings): BoardState {
  return {
    'mission-control': { ...mc },
    'shift-board': {
      allocation: defaultShiftAllocation(),
      liveTracking: true,
      showLegend: true,
    },
  };
}

function patchConflicts(
  a: BoardEditProposal,
  b: BoardEditProposal,
): boolean {
  if (a.boardId !== b.boardId) return false;
  const keysA = Object.keys(a.patch);
  const keysB = Object.keys(b.patch);
  return keysA.some((k) => keysB.includes(k) && (a.patch as Record<string, unknown>)[k] !== (b.patch as Record<string, unknown>)[k]);
}

function citeArticles(boardId: BoardId, proposals: BoardEditProposal[]): string[] {
  const arts = new Set<string>(['D']);
  if (boardId === 'mission-control') {
    arts.add('A');
    arts.add('B');
  } else {
    arts.add('C');
  }
  if (proposals.some((p) => /clear|unlock|null/i.test(p.summary))) arts.add('E');
  return [...arts].sort();
}

/**
 * Heuristic recommendation under the charter (deterministic for tests).
 * Prefer explicit lock over clear when a loop may be live; else prefer closer-to-current (Article E)
 * approximated by preferring `chat`/`grok-build` wording only when Article C sums fail — else first by article priority.
 */
export function recommendWinner(
  current: BoardState,
  a: BoardEditProposal,
  b: BoardEditProposal,
): { winner: BoardEditProposal; reasoning: string; articles: string[] } {
  const articles = citeArticles(a.boardId, [a, b]);
  if (a.boardId === 'mission-control') {
    const pa = a.patch as Partial<MissionControlSettings>;
    const pb = b.patch as Partial<MissionControlSettings>;
    // Article A: prefer keeping a workspace when one side clears and the other sets.
    if (pa.workspace && (pb.workspace === null || pb.workspace === '')) {
      return {
        winner: a,
        reasoning: `Article A (workspace safety): keep lock proposed by ${a.actorLabel} (${a.source}).`,
        articles,
      };
    }
    if (pb.workspace && (pa.workspace === null || pa.workspace === '')) {
      return {
        winner: b,
        reasoning: `Article A (workspace safety): keep lock proposed by ${b.actorLabel} (${b.source}).`,
        articles,
      };
    }
    // Article B: explicit dodat vs repo — prefer the one matching an explicit mode flip.
    if (pa.workMode && pb.workMode && pa.workMode !== pb.workMode) {
      const cur = current['mission-control'].workMode;
      // Prefer change that matches summary keywords, else Article E (stay closer).
      const aExplicit = /dodat|repo mode|mission control/i.test(a.summary);
      const bExplicit = /dodat|repo mode|mission control/i.test(b.summary);
      if (aExplicit && !bExplicit) {
        return { winner: a, reasoning: `Article B (mode coherence): explicit intent from ${a.actorLabel}.`, articles };
      }
      if (bExplicit && !aExplicit) {
        return { winner: b, reasoning: `Article B (mode coherence): explicit intent from ${b.actorLabel}.`, articles };
      }
      const aCloser = pa.workMode === cur;
      return {
        winner: aCloser ? a : b,
        reasoning: `Article E (least disruption): prefer mode closer to current (${cur}).`,
        articles,
      };
    }
  }
  if (a.boardId === 'shift-board') {
    const sum = (p: BoardEditProposal) => {
      const alloc = (p.patch as Partial<ShiftBoardSettings>).allocation;
      if (!alloc) return 100;
      return Object.values(alloc).reduce((s, n) => s + n, 0);
    };
    const sa = Math.abs(sum(a) - 100);
    const sb = Math.abs(sum(b) - 100);
    if (sa !== sb) {
      return {
        winner: sa < sb ? a : b,
        reasoning: 'Article C (workload honesty): prefer allocation nearer 100%.',
        articles,
      };
    }
  }
  // Article D/E: equal sources — prefer earlier proposal as stand-in for "closer to prior commit order".
  return {
    winner: a.ts <= b.ts ? a : b,
    reasoning: `Articles ${articles.join(', ')}: tie → least disruption favors earlier proposal (${a.ts <= b.ts ? a.actorLabel : b.actorLabel}).`,
    articles,
  };
}

/** @experimental unwired — flip when runner constructs BoardSync. */
export const isBoardSyncWired = false as const;

/** @experimental unwired */
export class BoardSync {
  private state: BoardState;
  private recent: BoardEditProposal[] = [];
  private conflicts = new Map<string, BoardConflictCase>();
  private hooks: BoardSyncApplyHooks;

  constructor(initial: BoardState, hooks: BoardSyncApplyHooks) {
    this.state = {
      'mission-control': { ...initial['mission-control'] },
      'shift-board': {
        ...initial['shift-board'],
        allocation: { ...initial['shift-board'].allocation },
      },
    };
    this.hooks = hooks;
  }

  snapshot(): BoardState {
    return {
      'mission-control': { ...this.state['mission-control'] },
      'shift-board': {
        ...this.state['shift-board'],
        allocation: { ...this.state['shift-board'].allocation },
      },
    };
  }

  listConflicts(): BoardConflictCase[] {
    return [...this.conflicts.values()];
  }

  getConflict(id: string): BoardConflictCase | undefined {
    return this.conflicts.get(id);
  }

  /**
   * Propose a board edit from any equal-rank source.
   * Returns applied state, or a conflict case awaiting CoS sign-off.
   */
  propose(edit: Omit<BoardEditProposal, 'id' | 'ts'> & { id?: string; ts?: number }): {
    ok: boolean;
    applied?: BoardState;
    conflict?: BoardConflictCase;
    message?: string;
  } {
    const proposal: BoardEditProposal = {
      ...edit,
      id: edit.id ?? `edit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ts: edit.ts ?? Date.now(),
    };

    const rival = this.recent.find(
      (r) =>
        r.boardId === proposal.boardId &&
        proposal.ts - r.ts <= CONFLICT_WINDOW_MS &&
        r.id !== proposal.id &&
        patchConflicts(r, proposal),
    );

    this.recent.push(proposal);
    this.recent = this.recent.filter((r) => proposal.ts - r.ts <= CONFLICT_WINDOW_MS * 2);

    if (rival) {
      const conflict = this.openConflict(rival, proposal);
      return { ok: false, conflict, message: 'board_conflict_pending_cos' };
    }

    this.applyProposal(proposal);
    return { ok: true, applied: this.snapshot() };
  }

  private openConflict(a: BoardEditProposal, b: BoardEditProposal): BoardConflictCase {
    const involved = [a.actorId, b.actorId];
    const available = this.hooks.availableAgentIds();
    const refereeId = boardConflictRefereeId();
    const committeeIds: string[] = [];
    // Prefer ethics officer as chair; fill 2–3 uninvolved seats.
    if (!involved.includes(refereeId) && available.includes(refereeId)) {
      committeeIds.push(refereeId);
    }
    const pool = available.filter((id) => id !== refereeId);
    while (committeeIds.length < 3) {
      const next = pickUninvolvedArbiter([...involved, ...committeeIds], pool);
      if (!next) break;
      committeeIds.push(next);
    }
    if (!committeeIds.includes(refereeId)) {
      committeeIds.unshift(refereeId);
    }

    const { winner, reasoning, articles } = recommendWinner(this.state, a, b);
    const conflict: BoardConflictCase = {
      id: `conflict-${Date.now().toString(36)}`,
      boardId: a.boardId,
      proposals: [a, b],
      refereeId,
      committeeIds,
      articles,
      recommendation: {
        winnerProposalId: winner.id,
        reasoning,
      },
      cosSignOff: 'pending',
      status: 'awaiting_cos',
    };
    this.conflicts.set(conflict.id, conflict);

    const committeeNames = committeeIds.map(agentDisplayName).join(', ');
    this.hooks.logChannel({
      fromId: ETHICS_OFFICER_ID,
      from: ETHICS_OFFICER_NAME,
      tags: ['system', 'conflict'],
      text:
        `Board conflict on ${a.boardId}: ${a.actorLabel} (${a.source}) vs ${b.actorLabel} (${b.source}). ` +
        `Committee [${committeeNames}] recommends ${agentDisplayName(winner.actorId) === winner.actorLabel ? winner.actorLabel : winner.actorLabel}'s edit ` +
        `(${winner.summary}). ${reasoning} Awaiting Chief of Staff sign-off.`,
    });

    return conflict;
  }

  /**
   * Chief of Staff mandatory sign-off. Approve applies the recommended winner;
   * reject holds prior state; reconsider vacates recommendation for a fresh pass.
   */
  cosSignOff(
    conflictId: string,
    decision: Exclude<CosSignOff, 'pending'>,
    note?: string,
  ): { ok: boolean; conflict?: BoardConflictCase; applied?: BoardState; error?: string } {
    const c = this.conflicts.get(conflictId);
    if (!c) return { ok: false, error: 'conflict_not_found' };
    if (c.status !== 'awaiting_cos' && c.status !== 'reconsidering') {
      return { ok: false, error: 'conflict_not_awaiting_cos' };
    }

    if (decision === 'reconsider') {
      const refreshed = recommendWinner(this.state, c.proposals[0], c.proposals[1]);
      const next: BoardConflictCase = {
        ...c,
        articles: refreshed.articles,
        recommendation: {
          winnerProposalId: refreshed.winner.id,
          reasoning: `${refreshed.reasoning} (reconsider${note ? `: ${note}` : ''})`,
        },
        cosSignOff: 'pending',
        cosNote: note,
        status: 'awaiting_cos',
      };
      this.conflicts.set(conflictId, next);
      this.hooks.logChannel({
        fromId: 'pool-cos',
        from: 'Chief of Staff',
        tags: ['system', 'conflict'],
        text:
          `Sent board conflict ${conflictId} back for reconsideration` +
          (note ? ` — ${note}` : '') +
          `. Prior recommendation vacated.`,
      });
      this.hooks.logChannel({
        fromId: ETHICS_OFFICER_ID,
        from: ETHICS_OFFICER_NAME,
        tags: ['system', 'conflict'],
        text: `Revised recommendation: ${refreshed.reasoning} Awaiting Chief of Staff sign-off.`,
      });
      return { ok: true, conflict: next };
    }

    if (decision === 'reject') {
      const next: BoardConflictCase = { ...c, cosSignOff: 'reject', cosNote: note, status: 'rejected' };
      this.conflicts.set(conflictId, next);
      this.hooks.logChannel({
        fromId: 'pool-cos',
        from: 'Chief of Staff',
        tags: ['system', 'conflict'],
        text:
          `Rejected board-conflict recommendation on ${c.boardId}` +
          (note ? ` — ${note}` : '') +
          `. Prior board state held.`,
      });
      return { ok: true, conflict: next };
    }

    // approve
    const winner = c.proposals.find((p) => p.id === c.recommendation?.winnerProposalId) ?? c.proposals[0];
    this.applyProposal(winner);
    const next: BoardConflictCase = { ...c, cosSignOff: 'approve', cosNote: note, status: 'applied' };
    this.conflicts.set(conflictId, next);
    this.hooks.logChannel({
      fromId: 'pool-cos',
      from: 'Chief of Staff',
      tags: ['system', 'conflict'],
      text:
        `Approved ${ETHICS_OFFICER_NAME} recommendation on ${c.boardId}: applied ${winner.actorLabel}'s edit (${winner.summary}).` +
        (note ? ` Note: ${note}` : ''),
    });
    return { ok: true, conflict: next, applied: this.snapshot() };
  }

  private applyProposal(p: BoardEditProposal): void {
    if (p.boardId === 'mission-control') {
      const patch = p.patch as Partial<MissionControlSettings>;
      const next: MissionControlSettings = {
        workspace:
          patch.workspace !== undefined ? patch.workspace : this.state['mission-control'].workspace,
        workMode: patch.workMode ?? this.state['mission-control'].workMode,
      };
      if (next.workspace && next.workMode !== 'dodat') next.workMode = 'repo';
      this.state['mission-control'] = next;
      this.hooks.applyMissionControl(next);
      return;
    }
    const patch = p.patch as Partial<ShiftBoardSettings>;
    const next: ShiftBoardSettings = {
      allocation: patch.allocation
        ? { ...patch.allocation }
        : { ...this.state['shift-board'].allocation },
      liveTracking: patch.liveTracking ?? this.state['shift-board'].liveTracking,
      showLegend: patch.showLegend ?? this.state['shift-board'].showLegend,
    };
    this.state['shift-board'] = next;
    this.hooks.applyShiftBoard?.(next);
  }
}

/** Derive live pie slices from pool + optional shift settings. */
export function computeShiftWorkload(
  pool: Pick<AgentPool, 'list'>,
  settings: ShiftBoardSettings,
): Array<{ key: string; label: string; value: number; color: string }> {
  const COLORS: Record<string, string> = {
    cfo: '#34D399',
    coo: '#FB923C',
    cto: '#38BDF8',
    cio: '#C084FC',
    cmo: '#F472B6',
    chro: '#FBBF24',
    ethics: '#A78BFA',
    sentinel: '#94A3B8',
    coder: '#6EE7D8',
    watcher: '#FFB36B',
    reviewer: '#7FB8FF',
    busy: '#F87171',
    idle: '#4ADE80',
    done: '#60A5FA',
  };

  if (!settings.liveTracking) {
    return Object.entries(settings.allocation).map(([key, value]) => ({
      key,
      label: agentDisplayName(
        key.startsWith('pool-') ? key : `pool-${key === 'sentinel' ? 'sentinel' : key === 'ethics' ? 'ethics' : key}`,
      ),
      value,
      color: COLORS[key] || '#94A3B8',
    }));
  }

  const members = pool.list().filter((m) => m.specialty !== 'ceo');
  let busy = 0;
  let idle = 0;
  let doneWeight = 0;
  for (const m of members) {
    if (m.status === 'busy') busy += 1;
    else idle += 1;
    doneWeight += m.tasksCompleted;
  }
  const total = Math.max(1, busy + idle);
  return [
    { key: 'busy', label: 'In progress', value: Math.round((busy / total) * 100), color: COLORS.busy },
    { key: 'idle', label: 'Available', value: Math.round((idle / total) * 100), color: COLORS.idle },
    {
      key: 'done',
      label: 'Completed (weight)',
      value: Math.min(40, doneWeight * 2),
      color: COLORS.done,
    },
  ];
}
