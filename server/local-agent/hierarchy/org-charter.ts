/**
 * Role charters — BCG-style single-sheet accountabilities + RACI outcome owners.
 *
 * Sources: BCG role chartering (accountabilities, decision rights, KPIs,
 * mission-critical cooperation); RACI single-A principle (exactly one
 * Accountable owner per critical outcome).
 *
 * Structure lives in `graph.ts`; this module owns *what each role is for*.
 */
import {
  CSUITE_SPECIALTIES,
  DEFAULT_CREW,
  QUALITY_OFFICER_ID,
  type AgentSpecialty,
} from '../pool.ts';
import { COS_ID, MATTHEW_ID, buildDefaultOrgGraph, type OrgGraph } from './graph.ts';

export type RaciMark = 'A' | 'R' | 'C' | 'I';

/** Critical office outcomes — each must have exactly one Accountable specialty. */
export const CRITICAL_OUTCOMES = [
  'founder_direction',
  'channel_triage',
  'workspace_lock',
  'ops_dispatch',
  'technical_execution',
  'memory_security',
  'comms_tone',
  'crew_wellbeing',
  'board_conflict',
  'office_llm_health',
  'channel_quality_audit',
  'file_implementation',
  'workspace_observation',
  'output_validation',
] as const;

export type CriticalOutcome = (typeof CRITICAL_OUTCOMES)[number];

export interface RoleCharter {
  id: string;
  specialty: AgentSpecialty;
  name: string;
  /** Individual accountabilities (what, not how). */
  accountabilities: string[];
  /** Decisions this role may make without escalation. */
  decisionRights: string[];
  /** How success is measured. */
  kpis: string[];
  /** Outcomes this role is Accountable for (exactly one A per outcome globally). */
  accountableFor: CriticalOutcome[];
  /** Outcomes this role Supports (R/C/I — not A). */
  supports: CriticalOutcome[];
  /** Who they must cooperate with to succeed. */
  cooperatesWith: string[];
}

/** Single Accountable owner per critical outcome (RACI). */
export const OUTCOME_ACCOUNTABLE: Readonly<Record<CriticalOutcome, AgentSpecialty>> = {
  founder_direction: 'ceo',
  channel_triage: 'cos',
  workspace_lock: 'cfo',
  ops_dispatch: 'coo',
  technical_execution: 'cto',
  memory_security: 'cio',
  comms_tone: 'cmo',
  crew_wellbeing: 'chro',
  board_conflict: 'ethics',
  office_llm_health: 'sentinel',
  channel_quality_audit: 'quality',
  file_implementation: 'coder',
  workspace_observation: 'watcher',
  output_validation: 'reviewer',
};

const CHARTER_BY_SPECIALTY: Record<AgentSpecialty, Omit<RoleCharter, 'id' | 'name'>> = {
  ceo: {
    specialty: 'ceo',
    accountabilities: ['Set direction as Matthew’s office avatar', 'Final escalation authority'],
    decisionRights: ['Approve founder escalations', 'Override CoS routing'],
    kpis: ['Direction clarity', 'Escalations resolved'],
    accountableFor: ['founder_direction'],
    supports: [],
    cooperatesWith: ['Chief of Staff'],
  },
  cos: {
    specialty: 'cos',
    accountabilities: [
      'Sole triage of Founder company-channel messages',
      'Thin router for Watch/Quality alerts',
      'Mandatory sign-off on Ethics recommendations',
      'Delegate with fromCos; quality-gate worker lines',
    ],
    decisionRights: ['Route or escalate_founder', 'Approve/reject Ethics rulings', 'Acquire C-suite/officers'],
    kpis: ['Triage latency', 'False-escalation rate', 'Gate pass rate'],
    accountableFor: ['channel_triage'],
    supports: ['founder_direction', 'office_llm_health', 'channel_quality_audit', 'board_conflict'],
    cooperatesWith: ['Founder & CEO', 'Chief Watch Officer', 'Chief Quality Officer', 'Chief Ethics Officer'],
  },
  cfo: {
    specialty: 'cfo',
    accountabilities: ['Own workspace/resources hat', 'Capacity and path lock reasoning'],
    decisionRights: ['Recommend workspace lock/clear'],
    kpis: ['Workspace lock correctness'],
    accountableFor: ['workspace_lock'],
    supports: ['ops_dispatch'],
    cooperatesWith: ['Chief of Staff', 'Chief Operating Officer'],
  },
  coo: {
    specialty: 'coo',
    accountabilities: ['Own operations/dispatch hat', 'Queue and runbook sequencing'],
    decisionRights: ['Order of work in ops lane'],
    kpis: ['Queue stall rate'],
    accountableFor: ['ops_dispatch'],
    supports: ['technical_execution'],
    cooperatesWith: ['Chief of Staff', 'Chief Technology Officer'],
  },
  cto: {
    specialty: 'cto',
    accountabilities: ['Own technical execution hat', 'Line-manage Coder and Reviewer delivery quality'],
    decisionRights: ['Technical approach within delegated tasks'],
    kpis: ['Task completion quality', 'Coder/Reviewer rework'],
    accountableFor: ['technical_execution'],
    supports: ['file_implementation', 'output_validation'],
    cooperatesWith: ['Chief of Staff', 'Coder', 'Reviewer'],
  },
  cio: {
    specialty: 'cio',
    accountabilities: ['Own info/memory/security hat', 'MEMORY.md lasting context'],
    decisionRights: ['What enters durable memory'],
    kpis: ['Memory usefulness', 'Secret hygiene'],
    accountableFor: ['memory_security'],
    supports: ['channel_quality_audit'],
    cooperatesWith: ['Chief of Staff', 'Chief Quality Officer'],
  },
  cmo: {
    specialty: 'cmo',
    accountabilities: ['Own communication/tone/announcements'],
    decisionRights: ['Channel tone guidance'],
    kpis: ['Announcement clarity'],
    accountableFor: ['comms_tone'],
    supports: ['channel_triage', 'channel_quality_audit'],
    cooperatesWith: ['Chief of Staff', 'Chief Quality Officer'],
  },
  chro: {
    specialty: 'chro',
    accountabilities: ['Own wellbeing and side-chat guard'],
    decisionRights: ['Banter pace interventions via CoS'],
    kpis: ['Banter chaos rate'],
    accountableFor: ['crew_wellbeing'],
    supports: ['channel_triage'],
    cooperatesWith: ['Chief of Staff', 'Chief of Staff'],
  },
  ethics: {
    specialty: 'ethics',
    accountabilities: ['Board-conflict referee under charter', 'Recommend; never final without CoS sign-off'],
    decisionRights: ['Form committee', 'Issue charter recommendation'],
    kpis: ['Charter compliance', 'Time-to-recommendation'],
    accountableFor: ['board_conflict'],
    supports: [],
    cooperatesWith: ['Chief of Staff'],
  },
  sentinel: {
    specialty: 'sentinel',
    accountabilities: [
      'Office + LLM health metrics',
      'Alert CoS only (never Founder directly)',
      'Line-manage Watcher for site/workspace observation',
    ],
    decisionRights: ['Health severity classification', 'When to alert CoS'],
    kpis: ['Alert precision', 'LLM vitals freshness'],
    accountableFor: ['office_llm_health'],
    supports: ['workspace_observation'],
    cooperatesWith: ['Chief of Staff', 'Watcher'],
  },
  quality: {
    specialty: 'quality',
    accountabilities: [
      'Company-channel wiring audits',
      'Report to CoS only',
      'Line-manage Reviewer for output validation standards',
    ],
    decisionRights: ['Channel health score', 'Leak classification'],
    kpis: ['Trait-leak rate', 'Audit cadence'],
    accountableFor: ['channel_quality_audit'],
    supports: ['output_validation'],
    cooperatesWith: ['Chief of Staff', 'Reviewer', 'Chief Marketing Officer'],
  },
  coder: {
    specialty: 'coder',
    accountabilities: ['Write/edit files in locked workspace', 'Finish with tools'],
    decisionRights: ['Local edit approach within task'],
    kpis: ['Task done rate', 'Tool success'],
    accountableFor: ['file_implementation'],
    supports: ['technical_execution'],
    cooperatesWith: ['Chief Technology Officer', 'Reviewer'],
  },
  watcher: {
    specialty: 'watcher',
    accountabilities: ['Observe workspace/site state', 'Report via Watch Officer / CoS gate'],
    decisionRights: ['What to inspect next within patrol/task'],
    kpis: ['Finding freshness', 'False-alarm rate'],
    accountableFor: ['workspace_observation'],
    supports: ['office_llm_health'],
    cooperatesWith: ['Chief Watch Officer'],
  },
  reviewer: {
    specialty: 'reviewer',
    accountabilities: ['Validate output quality before relay', 'Critique without theater'],
    decisionRights: ['Pass/fail recommendation on drafts'],
    kpis: ['Catch rate', 'Rework loops'],
    accountableFor: ['output_validation'],
    supports: ['channel_quality_audit', 'technical_execution'],
    cooperatesWith: ['Chief Quality Officer', 'Coder'],
  },
  general: {
    specialty: 'general',
    accountabilities: ['Ephemeral helper under CoS/delegate'],
    decisionRights: ['None beyond assigned sub-task'],
    kpis: ['Sub-task completion'],
    accountableFor: [],
    supports: ['file_implementation'],
    cooperatesWith: ['Chief of Staff'],
  },
};

export function charterForSpecialty(specialty: AgentSpecialty): RoleCharter {
  const base = CHARTER_BY_SPECIALTY[specialty];
  const crew = DEFAULT_CREW.find((c) => c.specialty === specialty);
  return {
    id: crew?.id ?? `specialty:${specialty}`,
    name: crew?.name ?? specialty,
    ...base,
  };
}

export function allRoleCharters(): RoleCharter[] {
  return DEFAULT_CREW.map((c) => charterForSpecialty(c.specialty));
}

/** Invariant: each critical outcome has exactly one A in OUTCOME_ACCOUNTABLE. */
export function assertSingleAccountableOwners(): { ok: true } | { ok: false; duplicates: string[]; missing: string[] } {
  const seen = new Map<CriticalOutcome, AgentSpecialty>();
  const duplicates: string[] = [];
  for (const outcome of CRITICAL_OUTCOMES) {
    const owner = OUTCOME_ACCOUNTABLE[outcome];
    if (!owner) {
      return { ok: false, duplicates, missing: [outcome] };
    }
    if (seen.has(outcome)) duplicates.push(outcome);
    seen.set(outcome, owner);
  }
  const missing = CRITICAL_OUTCOMES.filter((o) => !seen.has(o));
  if (duplicates.length || missing.length) return { ok: false, duplicates, missing };
  return { ok: true };
}

/** CoS direct-report span (should stay manageable — officers + C-suite only). */
export function cosDirectReportSpan(graph: OrgGraph = buildDefaultOrgGraph()): number {
  let n = 0;
  for (const node of graph.nodes.values()) {
    if (node.id === MATTHEW_ID) continue;
    if (node.reportsTo === COS_ID || node.reportsTo === MATTHEW_ID && node.specialty === 'cos') {
      if (node.reportsTo === COS_ID) n += 1;
    }
  }
  return n;
}

export function maxSpanOfControl(graph: OrgGraph = buildDefaultOrgGraph()): { id: string; span: number } {
  const counts = new Map<string, number>();
  for (const node of graph.nodes.values()) {
    if (node.id === MATTHEW_ID) continue;
    const boss = node.reportsTo;
    if (!boss) continue;
    counts.set(boss, (counts.get(boss) ?? 0) + 1);
  }
  let best = { id: '', span: 0 };
  for (const [id, span] of counts) {
    if (span > best.span) best = { id, span };
  }
  return best;
}

/** Hands-on must not all pile onto CoS (span / attention overload). */
export function handsOnReportThroughSpecialists(graph: OrgGraph = buildDefaultOrgGraph()): boolean {
  for (const id of ['pool-coder', 'pool-watcher', 'pool-reviewer'] as const) {
    const n = graph.nodes.get(id);
    if (!n || n.reportsTo === COS_ID) return false;
  }
  return true;
}

export function qualityOfficerInGraph(graph: OrgGraph = buildDefaultOrgGraph()): boolean {
  return graph.nodes.has(QUALITY_OFFICER_ID) && graph.qualityId === QUALITY_OFFICER_ID;
}
