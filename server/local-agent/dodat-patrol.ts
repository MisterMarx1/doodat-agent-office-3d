/**
 * Role-scheduled live-site patrols for dodat mode.
 * Each pool specialty probes dodat.ai on its own interval + phase offset
 * so requests never cluster. Uses `probeDodatSite` (same as `probe_dodat`).
 * Off findings escalate to a tracked pool task for the right specialty.
 */
import { formatDodatProbe, probeDodatSite, type DodatProbeResult } from './browse-dodat.ts';
import { recordDodatProbe } from './office-health-store.ts';
import { DEFAULT_CREW, type AgentSpecialty, type PoolAgent } from './pool.ts';
import { DODAT_SITE_URL, type WorkMode } from './work-mode.ts';

/** Cooldown so the same finding does not re-enqueue every patrol tick. */
export const PATROL_ESCALATION_COOLDOWN_MS = 5 * 60_000;

export interface DodatPatrolSpec {
  agentId: string;
  specialty: AgentSpecialty;
  /** Minimum ms between probes for this role. */
  intervalMs: number;
  /** Stagger from process start so roles don't fire together. */
  phaseMs: number;
  /** What this role is checking (shown in asides / logs). */
  focus: string;
  /** Path under the live site (may 404 — still a useful check). */
  path: string;
}

/**
 * Staggered schedule — Watch/Quality fire most often; Founder least.
 * phaseMs are primes-ish offsets so the 1s ticker rarely aligns two dues.
 */
export const DODAT_PATROL_SPECS: readonly DodatPatrolSpec[] = [
  { agentId: 'pool-sentinel', specialty: 'sentinel', intervalMs: 45_000, phaseMs: 3_000, focus: 'site health + vitals', path: '/' },
  { agentId: 'pool-quality', specialty: 'quality', intervalMs: 55_000, phaseMs: 8_000, focus: 'errors / console hints', path: '/' },
  { agentId: 'pool-watcher', specialty: 'watcher', intervalMs: 65_000, phaseMs: 14_000, focus: 'status + title pulse', path: '/' },
  { agentId: 'pool-coder', specialty: 'coder', intervalMs: 80_000, phaseMs: 21_000, focus: 'docs surface', path: '/docs' },
  { agentId: 'pool-reviewer', specialty: 'reviewer', intervalMs: 90_000, phaseMs: 27_000, focus: 'changelog / release notes', path: '/changelog' },
  { agentId: 'pool-cto', specialty: 'cto', intervalMs: 100_000, phaseMs: 33_000, focus: 'script / asset vitals', path: '/' },
  { agentId: 'pool-cio', specialty: 'cio', intervalMs: 110_000, phaseMs: 39_000, focus: 'content-type + security surface', path: '/' },
  { agentId: 'pool-cmo', specialty: 'cmo', intervalMs: 120_000, phaseMs: 45_000, focus: 'og / marketing meta', path: '/' },
  { agentId: 'pool-cfo', specialty: 'cfo', intervalMs: 130_000, phaseMs: 51_000, focus: 'payload size / bytes', path: '/' },
  { agentId: 'pool-coo', specialty: 'coo', intervalMs: 140_000, phaseMs: 57_000, focus: 'ops readiness (HTTP)', path: '/' },
  { agentId: 'pool-chro', specialty: 'chro', intervalMs: 150_000, phaseMs: 63_000, focus: 'viewport / a11y meta', path: '/' },
  { agentId: 'pool-ethics', specialty: 'ethics', intervalMs: 160_000, phaseMs: 69_000, focus: 'description / trust copy', path: '/' },
  { agentId: 'pool-cos', specialty: 'cos', intervalMs: 175_000, phaseMs: 75_000, focus: 'crew site pulse', path: '/' },
  { agentId: 'pool-ceo', specialty: 'ceo', intervalMs: 240_000, phaseMs: 90_000, focus: 'brand title pulse', path: '/' },
] as const;

/** Ensure we cover every default crew seat. */
export function patrolCoversDefaultCrew(): boolean {
  const ids = new Set(DODAT_PATROL_SPECS.map((s) => s.agentId));
  return DEFAULT_CREW.every((m) => ids.has(m.id));
}

export function patrolUrlFor(spec: DodatPatrolSpec): string {
  if (!spec.path || spec.path === '/') return DODAT_SITE_URL;
  try {
    return new URL(spec.path, DODAT_SITE_URL).toString();
  } catch {
    return DODAT_SITE_URL;
  }
}

export function formatPatrolAside(spec: DodatPatrolSpec, result: DodatProbeResult): string {
  const status = result.status != null ? String(result.status) : result.ok ? 'ok' : 'fail';
  const title = result.title ? ` · ${result.title.slice(0, 40)}` : '';
  const hint =
    result.vitals.consoleHints.length > 0
      ? ` · ${result.vitals.consoleHints.length} console hints`
      : result.ok
        ? ` · scripts=${result.vitals.scriptTags}`
        : result.error
          ? ` · ${result.error.slice(0, 60)}`
          : '';
  return `[${spec.focus}] ${status}${title}${hint}`.slice(0, 200);
}

export type PatrolFinding =
  | { kind: 'ok' }
  | {
      kind: 'issue';
      code: string;
      specialty: AgentSpecialty;
      severity: 'warn' | 'critical';
      /** Task text for enqueueTask. */
      task: string;
      summary: string;
    };

/**
 * Map a probe result to a specialty handoff (or ok).
 * Site-down → Watch; console/content → Quality; docs/changelog → coder/reviewer; assets → CTO.
 */
export function classifyPatrolFinding(spec: DodatPatrolSpec, result: DodatProbeResult): PatrolFinding {
  const url = result.url || patrolUrlFor(spec);

  if (!result.ok || result.error || (result.status != null && result.status >= 500)) {
    return {
      kind: 'issue',
      code: 'site_down',
      specialty: 'sentinel',
      severity: 'critical',
      summary: `Live site probe failed (${result.status ?? 'err'})`,
      task: `Patrol escalation — live site health: probe failed for ${url} (status=${result.status ?? 'n/a'}, error=${result.error ?? 'none'}). Investigate office health / LLM vitals and report to Chief of Staff.`,
    };
  }

  if (result.status != null && result.status >= 400) {
    if (spec.path === '/docs') {
      return {
        kind: 'issue',
        code: 'docs_missing',
        specialty: 'coder',
        severity: 'warn',
        summary: `Docs path HTTP ${result.status}`,
        task: `Patrol escalation — docs surface: ${url} returned HTTP ${result.status}. Check whether /docs exists or fix the live docs route.`,
      };
    }
    if (spec.path === '/changelog') {
      return {
        kind: 'issue',
        code: 'changelog_missing',
        specialty: 'reviewer',
        severity: 'warn',
        summary: `Changelog path HTTP ${result.status}`,
        task: `Patrol escalation — changelog: ${url} returned HTTP ${result.status}. Verify release notes / changelog page on the live site.`,
      };
    }
    return {
      kind: 'issue',
      code: `http_${result.status}`,
      specialty: 'sentinel',
      severity: 'warn',
      summary: `HTTP ${result.status} on ${spec.path || '/'}`,
      task: `Patrol escalation — Watch: ${url} returned HTTP ${result.status} during ${spec.focus}. Confirm site readiness.`,
    };
  }

  if (result.vitals.consoleHints.length > 0) {
    return {
      kind: 'issue',
      code: 'console_hints',
      specialty: 'quality',
      severity: result.vitals.consoleHints.length > 2 ? 'critical' : 'warn',
      summary: `${result.vitals.consoleHints.length} console hints`,
      task: `Patrol escalation — Quality Officer: live HTML at ${url} shows console-like errors: ${JSON.stringify(result.vitals.consoleHints.slice(0, 4))}. Audit page quality / wiring.`,
    };
  }

  if (!result.vitals.hasViewportMeta) {
    return {
      kind: 'issue',
      code: 'no_viewport',
      specialty: 'quality',
      severity: 'warn',
      summary: 'Missing viewport meta',
      task: `Patrol escalation — Quality Officer: ${url} has no viewport meta. Check responsive / a11y markup on the live site.`,
    };
  }

  if (!result.title?.trim()) {
    return {
      kind: 'issue',
      code: 'no_title',
      specialty: 'cmo',
      severity: 'warn',
      summary: 'Missing document title',
      task: `Patrol escalation — Marketing: ${url} has an empty <title>. Fix brand title / meta on the live site.`,
    };
  }

  if (spec.specialty === 'cto' && result.vitals.scriptTags < 1) {
    return {
      kind: 'issue',
      code: 'no_scripts',
      specialty: 'cto',
      severity: 'warn',
      summary: 'No script tags in HTML',
      task: `Patrol escalation — CTO: ${url} HTML sample has zero <script> tags. Confirm the live bundle / asset pipeline.`,
    };
  }

  return { kind: 'ok' };
}

export interface PatrolTickDeps {
  workMode: WorkMode;
  now?: number;
  /** Return pool member (must be idle to run). */
  getAgent: (id: string) => PoolAgent | undefined;
  /** Soft self-whisper after a probe (Wisp tab — not company channel). */
  postAside?: (agentId: string, text: string) => void;
  /** Escalate an off finding to a tracked pool task. */
  escalate?: (finding: Extract<PatrolFinding, { kind: 'issue' }>, fromAgentId: string) => void | Promise<void>;
  /** Inject probe for tests. */
  probe?: (url: string) => Promise<DodatProbeResult>;
}

/**
 * Stateful scheduler — call `tick` about once a second from the server ticker.
 * Only runs while `workMode === 'dodat'`. Skips busy agents; never overlaps a role.
 */
export class DodatPatrolScheduler {
  private readonly lastRun = new Map<string, number>();
  private readonly inFlight = new Set<string>();
  private readonly lastEscalation = new Map<string, number>();
  private readonly startedAt: number;

  constructor(startedAt = Date.now()) {
    this.startedAt = startedAt;
  }

  /** Next due time for tests / status. */
  nextDueAt(agentId: string, now = Date.now()): number | null {
    const spec = DODAT_PATROL_SPECS.find((s) => s.agentId === agentId);
    if (!spec) return null;
    const last = this.lastRun.get(agentId);
    if (last == null) return this.startedAt + spec.phaseMs;
    return last + spec.intervalMs;
  }

  /** All scheduled roles → next due timestamp (ops status / dashboards). */
  nextDueByAgent(now = Date.now()): Record<string, number> {
    const out: Record<string, number> = {};
    for (const spec of DODAT_PATROL_SPECS) {
      const due = this.nextDueAt(spec.agentId, now);
      if (due != null) out[spec.agentId] = due;
    }
    return out;
  }

  private shouldEscalate(finding: Extract<PatrolFinding, { kind: 'issue' }>, now: number): boolean {
    const key = `${finding.specialty}:${finding.code}`;
    const prev = this.lastEscalation.get(key);
    if (prev != null && now - prev < PATROL_ESCALATION_COOLDOWN_MS) return false;
    this.lastEscalation.set(key, now);
    return true;
  }

  async tick(
    deps: PatrolTickDeps,
  ): Promise<Array<{ agentId: string; result: DodatProbeResult; finding: PatrolFinding; escalated: boolean }>> {
    if (deps.workMode !== 'dodat') return [];
    const now = deps.now ?? Date.now();
    const fired: Array<{
      agentId: string;
      result: DodatProbeResult;
      finding: PatrolFinding;
      escalated: boolean;
    }> = [];
    const probe = deps.probe ?? ((url: string) => probeDodatSite(url));

    for (const spec of DODAT_PATROL_SPECS) {
      if (this.inFlight.has(spec.agentId)) continue;
      const agent = deps.getAgent(spec.agentId);
      if (!agent || agent.status !== 'idle') continue;

      const last = this.lastRun.get(spec.agentId);
      const dueAt = last == null ? this.startedAt + spec.phaseMs : last + spec.intervalMs;
      if (now < dueAt) continue;

      this.inFlight.add(spec.agentId);
      this.lastRun.set(spec.agentId, now);
      try {
        const url = patrolUrlFor(spec);
        const result = await probe(url);
        const finding = classifyPatrolFinding(spec, result);
        let escalated = false;
        const line = formatPatrolAside(spec, result);
        deps.postAside?.(spec.agentId, line);
        if (finding.kind === 'issue' && this.shouldEscalate(finding, now) && deps.escalate) {
          await deps.escalate(finding, spec.agentId);
          escalated = true;
        }
        // Always persist probe (with finding meta) regardless of aside/whisper routing.
        recordDodatProbe(result, {
          agentId: spec.agentId,
          focus: spec.focus,
          specialty: spec.specialty,
          severity: finding.kind === 'issue' ? finding.severity : null,
          code: finding.kind === 'issue' ? finding.code : undefined,
          escalated,
          text: line,
        });
        fired.push({ agentId: spec.agentId, result, finding, escalated });
        void formatDodatProbe(result);
      } finally {
        this.inFlight.delete(spec.agentId);
      }
      // At most one probe per tick so a slow site never blocks the 1s engine loop.
      break;
    }
    return fired;
  }

  reset(): void {
    this.lastRun.clear();
    this.inFlight.clear();
    this.lastEscalation.clear();
  }
}
