import { describe, expect, it } from 'vitest';
import {
  CTO_ID,
  MATTHEW_ID,
  WATCH_OFFICER_ID,
  buildDefaultOrgGraph,
  createOrgGraphQueries,
} from '../server/local-agent/hierarchy/graph.ts';
import {
  CRITICAL_OUTCOMES,
  OUTCOME_ACCOUNTABLE,
  assertSingleAccountableOwners,
  cosDirectReportSpan,
  handsOnReportThroughSpecialists,
  maxSpanOfControl,
  qualityOfficerInGraph,
} from '../server/local-agent/hierarchy/org-charter.ts';
import { createHierarchyPolicy } from '../server/local-agent/hierarchy/policy.ts';
import { hierarchyFor } from '../server/local-agent/job-description.ts';
import { COS_ID } from '../server/local-agent/hierarchy/graph.ts';

describe('org chart structure (BCG span + RACI)', () => {
  const graph = buildDefaultOrgGraph();
  const q = createOrgGraphQueries(graph);
  const policy = createHierarchyPolicy(q);

  it('includes Quality Officer on the org graph', () => {
    expect(qualityOfficerInGraph(graph)).toBe(true);
    expect(graph.nodes.get('pool-quality')?.reportsTo).toBe(COS_ID);
  });

  it('keeps exactly one Accountable owner per critical outcome', () => {
    expect(assertSingleAccountableOwners()).toEqual({ ok: true });
    const owners = new Set(Object.values(OUTCOME_ACCOUNTABLE));
    expect(owners.size).toBe(CRITICAL_OUTCOMES.length);
  });

  it('does not pile hands-on specialists onto CoS (span overload)', () => {
    expect(handsOnReportThroughSpecialists(graph)).toBe(true);
    expect(graph.nodes.get('pool-coder')?.reportsTo).toBe(CTO_ID);
    expect(graph.nodes.get('pool-reviewer')?.reportsTo).toBe(CTO_ID);
    expect(graph.nodes.get('pool-watcher')?.reportsTo).toBe(WATCH_OFFICER_ID);
  });

  it('bounds CoS direct-report span to officers + C-suite (≤9)', () => {
    const span = cosDirectReportSpan(graph);
    expect(span).toBeLessThanOrEqual(9);
    expect(span).toBeGreaterThanOrEqual(8);
    // Was 12 when coder/watcher/reviewer also reported to CoS.
    expect(maxSpanOfControl(graph).span).toBeLessThanOrEqual(9);
  });

  it('uses reportsTo edges for superiors and escalation (multi-level)', () => {
    expect(q.immediateSuperiorId('pool-coder')).toBe(CTO_ID);
    expect(q.immediateSuperiorId('pool-watcher')).toBe(WATCH_OFFICER_ID);
    expect(q.immediateSuperiorId(CTO_ID)).toBe(COS_ID);
    expect(q.isSuperior(CTO_ID, 'pool-coder')).toBe(true);
    expect(q.isSuperior(COS_ID, 'pool-coder')).toBe(true);
    expect(q.isSuperior('pool-coder', CTO_ID)).toBe(false);
    expect(policy.escalationChainToFounder('pool-coder')).toEqual([CTO_ID, COS_ID, MATTHEW_ID]);
    expect(policy.escalationChainToFounder('pool-watcher')).toEqual([
      WATCH_OFFICER_ID,
      COS_ID,
      MATTHEW_ID,
    ]);
  });

  it('JOB.md hierarchy matches graph edges', () => {
    expect(hierarchyFor('coder', 'Coder').reportsTo).toBe('Chief Technology Officer');
    expect(hierarchyFor('watcher', 'Watcher').reportsTo).toBe('Chief Watch Officer');
    expect(hierarchyFor('cos', 'Chief of Staff').reports).not.toContain('Coder');
    expect(hierarchyFor('cos', 'Chief of Staff').reports).toContain('Chief Quality Officer');
    expect(hierarchyFor('sentinel', 'Chief Watch Officer').reports).toContain('Watcher');
  });

  it('CTO and Watch Officer gain direct reports', () => {
    expect(q.directReports(CTO_ID).sort()).toEqual(['pool-coder', 'pool-reviewer'].sort());
    expect(q.directReports(WATCH_OFFICER_ID)).toEqual(['pool-watcher']);
  });
});
