/**
 * Hierarchy facade — single entry the rest of the server calls.
 * Composes graph → policy → handlers via dependency injection.
 */
import type { PoolAgent } from '../pool.ts';
import {
  buildDefaultOrgGraph,
  createOrgGraphQueries,
  specialtyTier,
  type HierarchyTier,
  type OrgGraph,
  type OrgGraphQueries,
  ETHICS_OFFICER_ID,
  ETHICS_OFFICER_NAME,
  WATCH_OFFICER_ID,
  WATCH_OFFICER_NAME,
  MATTHEW_ID,
} from './graph.ts';
import { createHierarchyPolicy, type HierarchyPolicy, type WhisperMode } from './policy.ts';
import {
  createEscalationHandler,
  type BlockEscalationReport,
  type EscalationDecision,
  type EscalationHandler,
} from './handlers/escalation.ts';
import {
  createConflictHandler,
  type ConflictHandler,
  type CosSignOff,
  type CosWatchAlertAction,
} from './handlers/conflict.ts';
import { createWhisperHandler, type WhisperHandler } from './handlers/whispers.ts';
import { createStandbyHandler, type StandbyHandler } from './handlers/standby.ts';

export interface HierarchyFacade {
  graph: OrgGraphQueries;
  policy: HierarchyPolicy;
  whispers: WhisperHandler;
  escalation: EscalationHandler;
  conflict: ConflictHandler;
  standby: StandbyHandler;
}

export interface CreateHierarchyFacadeOpts {
  graph?: OrgGraph;
  /** Optional pre-built queries (tests). */
  queries?: OrgGraphQueries;
  policy?: HierarchyPolicy;
}

/** Factory — inject graph/policy for tests; default wires production graph. */
export function createHierarchyFacade(opts: CreateHierarchyFacadeOpts = {}): HierarchyFacade {
  const queries = opts.queries ?? createOrgGraphQueries(opts.graph ?? buildDefaultOrgGraph());
  const policy = opts.policy ?? createHierarchyPolicy(queries);
  return {
    graph: queries,
    policy,
    whispers: createWhisperHandler({ policy, graph: queries }),
    escalation: createEscalationHandler({ policy, graph: queries }),
    conflict: createConflictHandler({ graph: queries }),
    standby: createStandbyHandler({ graph: queries }),
  };
}

/** Process-wide default facade (lazy). */
let defaultFacade: HierarchyFacade | null = null;

export function getHierarchyFacade(): HierarchyFacade {
  if (!defaultFacade) defaultFacade = createHierarchyFacade();
  return defaultFacade;
}

/** Tests only — reset singleton. */
export function resetHierarchyFacade(opts?: CreateHierarchyFacadeOpts): HierarchyFacade {
  defaultFacade = createHierarchyFacade(opts);
  return defaultFacade;
}

// ─── Stable flat API (behavior-preserving bindings to the default facade) ───

function F(): HierarchyFacade {
  return getHierarchyFacade();
}

export type { HierarchyTier, WhisperMode, EscalationDecision, BlockEscalationReport, CosSignOff, CosWatchAlertAction };
export {
  MATTHEW_ID,
  ETHICS_OFFICER_ID,
  ETHICS_OFFICER_NAME,
  WATCH_OFFICER_ID,
  WATCH_OFFICER_NAME,
  specialtyTier,
  buildDefaultOrgGraph,
  createOrgGraphQueries,
  createHierarchyPolicy,
};

export const tierForAgentId = (id: string) => F().graph.tierForAgentId(id);
export const agentDisplayName = (id: string) => F().graph.agentDisplayName(id);
export const immediateSuperiorId = (id: string) => F().graph.immediateSuperiorId(id);
export const isSuperior = (a: string, b: string) => F().graph.isSuperior(a, b);
export const isSubordinate = (a: string, b: string) => F().graph.isSubordinate(a, b);
export const mentionableNames = () => F().graph.mentionableNames();
export const normalizeAgentId = (id: string) => F().graph.normalizeAgentId(id);

export const canWhisper = (a: string, b: string) => F().whispers.canWhisper(a, b);
export const canIssueBlockingWhisper = (a: string, b: string) => F().whispers.canIssueBlockingWhisper(a, b);
export const resolveWhisperMode = (a: string, b: string, r?: WhisperMode) =>
  F().whispers.resolveWhisperMode(a, b, r);
export const resolveWhisperTarget = (
  raw: string,
  crew: ReadonlyArray<Pick<PoolAgent, 'id' | 'name'>>,
) => F().whispers.resolveWhisperTarget(raw, crew);

export const escalationChainToFounder = (id: string) => F().escalation.escalationChainToFounder(id);
export const escalationReportTarget = (id: string) => F().escalation.escalationReportTarget(id);
export const buildBlockEscalationReport = (
  input: Parameters<EscalationHandler['buildBlockEscalationReport']>[0],
) => F().escalation.buildBlockEscalationReport(input);
export const formatEscalationReport = (r: BlockEscalationReport) => F().escalation.formatEscalationReport(r);

export const boardConflictRefereeId = () => F().conflict.boardConflictRefereeId();
export const pickUninvolvedArbiter = (involved: ReadonlyArray<string>, available: ReadonlyArray<string>) =>
  F().conflict.pickUninvolvedArbiter(involved, available);
export const watchAlertDelegateTarget = (
  domain: Parameters<ConflictHandler['watchAlertDelegateTarget']>[0],
) => F().conflict.watchAlertDelegateTarget(domain);
export const resolveCosWatchAlertAction = (opts: { withinStaffPower: boolean }) =>
  F().conflict.resolveCosWatchAlertAction(opts);
