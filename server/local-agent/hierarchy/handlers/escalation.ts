/**
 * Blocking / escalation handler — builds upward reports (no draft / no restart).
 */
import type { OrgGraphQueries } from '../graph.ts';
import type { HierarchyPolicy } from '../policy.ts';

export type EscalationDecision = 'reassign' | 'coach' | 'absorb' | 'pass_up' | 'pending';

export interface BlockEscalationReport {
  subordinateId: string;
  subordinateName: string;
  blockerId: string;
  blockerName: string;
  reportToId: string | null;
  reportToName: string | null;
  chainAbove: string[];
  taskSummary: string;
  blockReason: string;
  context?: string;
  decision: EscalationDecision;
}

export interface EscalationHandler {
  escalationChainToFounder(fromId: string): string[];
  escalationReportTarget(blockerId: string): string | null;
  buildBlockEscalationReport(input: {
    blockerId: string;
    subordinateId: string;
    taskSummary: string;
    blockReason: string;
    context?: string;
  }): BlockEscalationReport;
  formatEscalationReport(r: BlockEscalationReport): string;
}

export function createEscalationHandler(deps: {
  policy: HierarchyPolicy;
  graph: OrgGraphQueries;
}): EscalationHandler {
  const { policy, graph } = deps;
  return {
    escalationChainToFounder: (id) => policy.escalationChainToFounder(id),
    escalationReportTarget: (id) => policy.escalationReportTarget(id),
    buildBlockEscalationReport: (input) => {
      const reportToId = policy.escalationReportTarget(input.blockerId);
      const chainFromReport = reportToId ? policy.escalationChainToFounder(reportToId) : [];
      return {
        subordinateId: input.subordinateId,
        subordinateName: graph.agentDisplayName(input.subordinateId),
        blockerId: input.blockerId,
        blockerName: graph.agentDisplayName(input.blockerId),
        reportToId,
        reportToName: reportToId ? graph.agentDisplayName(reportToId) : null,
        chainAbove: chainFromReport,
        taskSummary: input.taskSummary.trim() || '(no task summary)',
        blockReason: input.blockReason.trim() || '(no reason given)',
        context: input.context?.trim() || undefined,
        decision: 'pending',
      };
    },
    formatEscalationReport: (r) => {
      const chain =
        r.chainAbove.length > 0
          ? `Further up if needed: ${r.chainAbove.map(graph.agentDisplayName).join(' → ')}.`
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
    },
  };
}
