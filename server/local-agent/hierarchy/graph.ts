/**
 * Core hierarchy graph — org tree and reporting relationships as data.
 * No authorization / whisper / conflict logic here.
 */
import {
  CSUITE_SPECIALTIES,
  DEFAULT_CREW,
  ETHICS_OFFICER_ID,
  ETHICS_OFFICER_NAME,
  QUALITY_OFFICER_ID,
  QUALITY_OFFICER_NAME,
  WATCH_OFFICER_ID,
  WATCH_OFFICER_NAME,
  type AgentSpecialty,
} from '../pool.ts';

export type HierarchyTier = 0 | 1 | 2 | 3;

export const MATTHEW_ID = 'matthew';
export const COS_ID = 'pool-cos';
export const CEO_POOL_ID = 'pool-ceo';
export const CTO_ID = 'pool-cto';

export {
  ETHICS_OFFICER_ID,
  ETHICS_OFFICER_NAME,
  QUALITY_OFFICER_ID,
  QUALITY_OFFICER_NAME,
  WATCH_OFFICER_ID,
  WATCH_OFFICER_NAME,
};

export interface OrgNode {
  id: string;
  name: string;
  specialty: AgentSpecialty;
  tier: HierarchyTier;
  /** Superior id in the reporting graph (null = top). */
  reportsTo: string | null;
}

export interface OrgGraph {
  readonly matthewId: typeof MATTHEW_ID;
  readonly ceoPoolId: typeof CEO_POOL_ID;
  readonly cosId: typeof COS_ID;
  readonly ethicsId: typeof ETHICS_OFFICER_ID;
  readonly watchId: typeof WATCH_OFFICER_ID;
  readonly qualityId: typeof QUALITY_OFFICER_ID;
  readonly nodes: ReadonlyMap<string, OrgNode>;
}

export function specialtyTier(specialty: AgentSpecialty): HierarchyTier {
  if (specialty === 'ceo') return 0;
  if (specialty === 'cos') return 1;
  if (specialty === 'ethics' || specialty === 'sentinel' || specialty === 'quality') return 2;
  if (CSUITE_SPECIALTIES.includes(specialty)) return 2;
  if (specialty === 'coder' || specialty === 'watcher' || specialty === 'reviewer') return 3;
  return 3;
}

/**
 * Reporting lines (span + RACI):
 * - Founder ← CoS only (narrow span at the top)
 * - CoS ← C-suite + Ethics + Watch + Quality (officers & hats — not every hands-on)
 * - CTO ← Coder, Reviewer (technical delivery under tech lead)
 * - Watch Officer ← Watcher (observation under health A-owner)
 *
 * Avoids CoS span-of-control overload (BCG / talent-risk: attention overload).
 */
function reportsToFor(specialty: AgentSpecialty, id: string): string | null {
  if (id === CEO_POOL_ID || specialty === 'ceo') return null;
  if (specialty === 'cos') return MATTHEW_ID;
  if (specialty === 'coder' || specialty === 'reviewer') return CTO_ID;
  if (specialty === 'watcher') return WATCH_OFFICER_ID;
  // C-suite + CoS officers report to Chief of Staff
  return COS_ID;
}

/** Build the default dodat office org graph from DEFAULT_CREW. */
export function buildDefaultOrgGraph(): OrgGraph {
  const nodes = new Map<string, OrgNode>();
  for (const m of DEFAULT_CREW) {
    nodes.set(m.id, {
      id: m.id,
      name: m.name,
      specialty: m.specialty,
      tier: specialtyTier(m.specialty),
      reportsTo: reportsToFor(m.specialty, m.id),
    });
  }
  // Matthew alias sits at the same tier as pool-ceo for queries.
  nodes.set(MATTHEW_ID, {
    id: MATTHEW_ID,
    name: 'Founder & CEO',
    specialty: 'ceo',
    tier: 0,
    reportsTo: null,
  });
  return {
    matthewId: MATTHEW_ID,
    ceoPoolId: CEO_POOL_ID,
    cosId: COS_ID,
    ethicsId: ETHICS_OFFICER_ID,
    watchId: WATCH_OFFICER_ID,
    qualityId: QUALITY_OFFICER_ID,
    nodes,
  };
}

export interface OrgGraphQueries {
  graph: OrgGraph;
  normalizeAgentId(id: string): string;
  specialtyTier(specialty: AgentSpecialty): HierarchyTier;
  tierForAgentId(id: string): HierarchyTier | null;
  agentDisplayName(id: string): string;
  immediateSuperiorId(agentId: string): string | null;
  isSuperior(fromId: string, toId: string): boolean;
  isSubordinate(fromId: string, toId: string): boolean;
  mentionableNames(): ReadonlyArray<{ id: string; name: string; color: string }>;
  /** Direct reports of an id (from graph edges). */
  directReports(id: string): string[];
}

const MENTION_COLORS: Record<string, string> = {
  matthew: '#E8C547',
  'pool-ceo': '#E8C547',
  'pool-cos': '#A78BFA',
  'pool-cfo': '#34D399',
  'pool-coo': '#FB923C',
  'pool-cto': '#38BDF8',
  'pool-cio': '#C084FC',
  'pool-cmo': '#F472B6',
  'pool-chro': '#FBBF24',
  'pool-ethics': '#C4B5FD',
  'pool-sentinel': '#94A3B8',
  'pool-quality': '#A3E8A3',
  'pool-coder': '#6EE7D8',
  'pool-watcher': '#FFB36B',
  'pool-reviewer': '#7FB8FF',
};

/** Inject a graph → get query helpers (testable without globals). */
export function createOrgGraphQueries(graph: OrgGraph = buildDefaultOrgGraph()): OrgGraphQueries {
  const normalizeAgentId = (id: string): string => (id === MATTHEW_ID ? CEO_POOL_ID : id);

  const tierForAgentId = (id: string): HierarchyTier | null => {
    if (id === MATTHEW_ID || id === CEO_POOL_ID) return 0;
    return graph.nodes.get(id)?.tier ?? null;
  };

  const agentDisplayName = (id: string): string => {
    if (id === MATTHEW_ID || id === CEO_POOL_ID) return 'Founder & CEO';
    return graph.nodes.get(id)?.name ?? id;
  };

  const immediateSuperiorId = (agentId: string): string | null => {
    const id = normalizeAgentId(agentId);
    if (id === CEO_POOL_ID) return null;
    const node = graph.nodes.get(id);
    if (!node) return null;
    // Prefer explicit reportsTo edge (multi-level org). Tier-1 still surfaces as matthew.
    if (node.reportsTo === MATTHEW_ID || node.tier === 1) return MATTHEW_ID;
    return node.reportsTo;
  };

  /** True if `fromId` is above `toId` in the reporting chain (not merely lower tier number). */
  const isSuperior = (fromId: string, toId: string): boolean => {
    if (!fromId || !toId || fromId === toId) return false;
    if (fromId === MATTHEW_ID || fromId === CEO_POOL_ID) {
      return toId !== MATTHEW_ID && toId !== CEO_POOL_ID;
    }
    const target = normalizeAgentId(toId);
    const from = normalizeAgentId(fromId);
    let cur: string | null = target;
    const guard = new Set<string>();
    while (cur && !guard.has(cur)) {
      guard.add(cur);
      const sup = immediateSuperiorId(cur);
      if (!sup) break;
      if (sup === from || (from === CEO_POOL_ID && sup === MATTHEW_ID)) return true;
      if (sup === MATTHEW_ID && (from === MATTHEW_ID || from === CEO_POOL_ID)) return true;
      cur = normalizeAgentId(sup);
    }
    return false;
  };

  return {
    graph,
    normalizeAgentId,
    specialtyTier,
    tierForAgentId,
    agentDisplayName,
    immediateSuperiorId,
    isSuperior,
    isSubordinate: (fromId, toId) => isSuperior(toId, fromId),
    mentionableNames: () => {
      const rows = [
        { id: MATTHEW_ID, name: 'Matthew', color: MENTION_COLORS.matthew },
        ...DEFAULT_CREW.map((m) => ({
          id: m.id,
          name: m.name,
          color: MENTION_COLORS[m.id] || '#94A3B8',
        })),
      ];
      return [...rows].sort((a, b) => b.name.length - a.name.length);
    },
    directReports: (id: string) => {
      const want = id === MATTHEW_ID ? MATTHEW_ID : normalizeAgentId(id);
      const out: string[] = [];
      for (const n of graph.nodes.values()) {
        if (n.id === MATTHEW_ID) continue;
        if (n.reportsTo === want || (want === COS_ID && n.reportsTo === COS_ID)) {
          if (n.id !== want) out.push(n.id);
        }
        if (want === MATTHEW_ID && n.reportsTo === MATTHEW_ID) out.push(n.id);
      }
      return out;
    },
  };
}
