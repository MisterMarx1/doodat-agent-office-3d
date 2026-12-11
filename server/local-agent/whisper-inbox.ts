/**
 * Per-agent whisper inbox (pending delivery only).
 *
 * Soft: mid-task additional context — drained into the agent loop between rounds;
 * recipient factors it in and resumes (no abandon, no wait-for-done).
 *
 * Blocking: superior pauses subordinate. Work is NOT saved as a draft and NOT
 * restarted from scratch. An escalation report goes to the blocker's superior
 * (chain prepared to Founder & CEO); that level decides reassign / coach /
 * absorb / pass_up.
 *
 * Durability note: durable whisper *history* lives in agent-event-store
 * (`appendAgentEvent` / `listWhispers`). This inbox is intentionally RAM-only for
 * *pending* soft queues and open blocking escalations. Dev hot-reload keeps the
 * runner when possible; a full process restart drops undrained pending state
 * (history on disk is unaffected).
 */
import {
  agentDisplayName,
  buildBlockEscalationReport,
  escalationChainToFounder,
  formatEscalationReport,
  type BlockEscalationReport,
  type WhisperMode,
} from './hierarchy.ts';

export interface PendingWhisper {
  id: string;
  ts: number;
  fromId: string;
  from: string;
  toId: string;
  to: string;
  text: string;
  mode: WhisperMode;
  /** Active task summary when blocked (for escalation). */
  taskSummary?: string;
  context?: string;
  addressed?: boolean;
  escalation?: BlockEscalationReport;
}

export class WhisperInbox {
  private soft = new Map<string, PendingWhisper[]>();
  /** Subordinate id → open blocking whisper. */
  private blocking = new Map<string, PendingWhisper>();
  /** Escalation reports awaiting a superior's decision (keyed by report recipient). */
  private escalations = new Map<string, BlockEscalationReport[]>();

  deliver(w: PendingWhisper): BlockEscalationReport | null {
    if (w.mode === 'blocking') {
      const report = buildBlockEscalationReport({
        blockerId: w.fromId,
        subordinateId: w.toId,
        taskSummary: w.taskSummary ?? '',
        blockReason: w.text,
        context: w.context,
      });
      const withEsc: PendingWhisper = { ...w, addressed: false, escalation: report };
      this.blocking.set(w.toId, withEsc);
      if (report.reportToId) {
        const q = this.escalations.get(report.reportToId) ?? [];
        q.push(report);
        this.escalations.set(report.reportToId, q);
      }
      return report;
    }
    const q = this.soft.get(w.toId) ?? [];
    q.push(w);
    this.soft.set(w.toId, q);
    return null;
  }

  drainSoft(agentId: string): PendingWhisper[] {
    const q = this.soft.get(agentId) ?? [];
    this.soft.set(agentId, []);
    return q;
  }

  /** Drop all pending soft/blocking state (realm switch / fresh office). */
  clearAllPending(): void {
    this.soft.clear();
    this.blocking.clear();
    this.escalations.clear();
  }

  peekBlocking(agentId: string): PendingWhisper | undefined {
    const b = this.blocking.get(agentId);
    return b && !b.addressed ? b : undefined;
  }

  /** Clear block after upward chain has taken ownership (not a draft resume). */
  clearBlocking(agentId: string, whisperId?: string): boolean {
    const b = this.blocking.get(agentId);
    if (!b) return false;
    if (whisperId && b.id !== whisperId) return false;
    this.blocking.delete(agentId);
    return true;
  }

  listEscalations(superiorId: string): BlockEscalationReport[] {
    return [...(this.escalations.get(superiorId) ?? [])];
  }

  /**
   * Superior records a decision. `pass_up` forwards the report to the next
   * superior toward Founder & CEO.
   */
  resolveEscalation(
    superiorId: string,
    subordinateId: string,
    decision: BlockEscalationReport['decision'],
  ): BlockEscalationReport | null {
    const q = this.escalations.get(superiorId) ?? [];
    const idx = q.findIndex((r) => r.subordinateId === subordinateId && r.decision === 'pending');
    if (idx < 0) return null;
    const report = { ...q[idx]!, decision };
    q.splice(idx, 1);
    this.escalations.set(superiorId, q);

    if (decision === 'pass_up') {
      const nextId = report.chainAbove[0] ?? null;
      if (!nextId) {
        // Already at Founder — treat as pending Founder decision, keep block.
        const top = { ...report, decision: 'pending' as const, reportToId: superiorId, reportToName: agentDisplayName(superiorId) };
        const nq = this.escalations.get(superiorId) ?? [];
        nq.push(top);
        this.escalations.set(superiorId, nq);
        return top;
      }
      const forwarded: BlockEscalationReport = {
        ...report,
        reportToId: nextId,
        reportToName: agentDisplayName(nextId),
        chainAbove: escalationChainToFounder(nextId),
        context: [report.context, `Passed up by ${agentDisplayName(superiorId)}.`]
          .filter(Boolean)
          .join(' '),
        decision: 'pending',
      };
      const nq = this.escalations.get(nextId) ?? [];
      nq.push(forwarded);
      this.escalations.set(nextId, nq);
      return forwarded;
    }

    // reassign / coach / absorb — clear subordinate block; no draft restart.
    this.clearBlocking(subordinateId);
    return report;
  }

  formatSoftContext(whispers: PendingWhisper[]): string {
    if (!whispers.length) return '';
    const lines = whispers.map(
      (w) => `- Soft whisper from ${w.from} (incorporate, then continue your task): ${w.text}`,
    );
    return [
      '--- WHISPERS (soft mid-task context; do not abandon your current task) ---',
      ...lines,
      'Acknowledge briefly if useful, factor this in, then resume the original work.',
      '--- end WHISPERS ---',
    ].join('\n');
  }

  formatBlockingNotice(w: PendingWhisper): string {
    const esc = w.escalation ? formatEscalationReport(w.escalation) : '';
    return [
      '--- BLOCKING WHISPER (superior pause) ---',
      `From ${w.from}: ${w.text}`,
      'Your task is paused. This is not a draft restart — your superior is escalating upward.',
      esc,
      '--- end BLOCKING WHISPER ---',
    ].join('\n');
  }
}
