/**
 * Hierarchy package public surface — prefer importing from `../hierarchy.ts`
 * (facade) so consumers stay decoupled from internal layers.
 */
export * from './facade.ts';
export type { OrgGraph, OrgNode, OrgGraphQueries } from './graph.ts';
export type { HierarchyPolicy } from './policy.ts';
export type { WhisperHandler } from './handlers/whispers.ts';
export type { EscalationHandler } from './handlers/escalation.ts';
export type { ConflictHandler } from './handlers/conflict.ts';
export type { StandbyHandler } from './handlers/standby.ts';
export {
  CRITICAL_OUTCOMES,
  OUTCOME_ACCOUNTABLE,
  allRoleCharters,
  assertSingleAccountableOwners,
  charterForSpecialty,
  cosDirectReportSpan,
  handsOnReportThroughSpecialists,
  maxSpanOfControl,
  qualityOfficerInGraph,
} from './org-charter.ts';
export type { CriticalOutcome, RoleCharter } from './org-charter.ts';
