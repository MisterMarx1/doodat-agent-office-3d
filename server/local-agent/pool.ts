/**
 * Persistent agent pool — CrewAI-style specialists + simple specialty routing.
 *
 * Display labels are **role titles**, not nicknames.
 * Stable session ids keep the same 3D character across tasks.
 *
 * Leadership: Founder & CEO (Matthew) · Chief of Staff
 * C-suite under Chief of Staff: Chief Financial Officer · Chief Operating Officer ·
 *   Chief Technology Officer · Chief Information Officer · Chief Marketing Officer ·
 *   Chief Human Resources Officer
 * Hands-on specialists: Coder · Watcher · Reviewer
 */

export type AgentSpecialty =
  | 'ceo'
  | 'cos'
  | 'cfo'
  | 'coo'
  | 'cto'
  | 'cio'
  | 'cmo'
  | 'chro'
  | 'coder'
  | 'reviewer'
  | 'watcher'
  | 'general';

export type PoolAgentStatus = 'idle' | 'busy';

export interface PoolAgent {
  /** Stable id used as OfficeEngine sessionId (`ollama:<id>`). */
  id: string;
  /** Primary UI / 3D label — the role title (e.g. "Coder"). */
  name: string;
  specialty: AgentSpecialty;
  /** Secondary blurb under the title. */
  roleLabel: string;
  status: PoolAgentStatus;
  currentTaskId: string | null;
  tasksCompleted: number;
}

/**
 * Default doodat crew.
 * Founder & CEO · Chief of Staff · C-suite (6) · Coder · Watcher · Reviewer
 */
export const DEFAULT_CREW: ReadonlyArray<Omit<PoolAgent, 'status' | 'currentTaskId' | 'tasksCompleted'>> = [
  {
    id: 'pool-ceo',
    name: 'Founder & CEO',
    specialty: 'ceo',
    roleLabel: 'Matthew · sets direction',
  },
  {
    id: 'pool-cos',
    name: 'Chief of Staff',
    specialty: 'cos',
    roleLabel: 'Routes chat · guards the crew',
  },
  {
    id: 'pool-cfo',
    name: 'Chief Financial Officer',
    specialty: 'cfo',
    roleLabel: 'Workspace · resources',
  },
  {
    id: 'pool-coo',
    name: 'Chief Operating Officer',
    specialty: 'coo',
    roleLabel: 'Operations · dispatch',
  },
  {
    id: 'pool-cto',
    name: 'Chief Technology Officer',
    specialty: 'cto',
    roleLabel: 'Technical execution',
  },
  {
    id: 'pool-cio',
    name: 'Chief Information Officer',
    specialty: 'cio',
    roleLabel: 'Info · memory · security',
  },
  {
    id: 'pool-cmo',
    name: 'Chief Marketing Officer',
    specialty: 'cmo',
    roleLabel: 'Communication · chat quality',
  },
  {
    id: 'pool-chro',
    name: 'Chief Human Resources Officer',
    specialty: 'chro',
    roleLabel: 'Wellbeing · side-chat guard',
  },
  {
    id: 'pool-coder',
    name: 'Coder',
    specialty: 'coder',
    roleLabel: 'Writes and edits files',
  },
  {
    id: 'pool-watcher',
    name: 'Watcher',
    specialty: 'watcher',
    roleLabel: 'Monitors workspace and events',
  },
  {
    id: 'pool-reviewer',
    name: 'Reviewer',
    specialty: 'reviewer',
    roleLabel: 'Checks output and validates',
  },
];

/** C-suite specialties the Chief of Staff may wear or delegate. */
export const CSUITE_SPECIALTIES: readonly AgentSpecialty[] = ['cfo', 'coo', 'cto', 'cio', 'cmo', 'chro'];

/** Map a CoS "hat" to the matching C-suite title. */
export function csuiteName(specialty: AgentSpecialty): string | undefined {
  const hit = DEFAULT_CREW.find((m) => m.specialty === specialty && CSUITE_SPECIALTIES.includes(m.specialty));
  return hit?.name;
}

/**
 * Infer which CoS hat a responsibility needs (for CoS self-handle vs delegate to C-suite).
 * Hands-on coding/review/watch still map to the specialist crew.
 */
export function inferSpecialty(task: string): AgentSpecialty {
  const t = task.toLowerCase();
  if (/\b(review|critique|lint|audit|check|verify|qa|validate)\b/.test(t)) return 'reviewer';
  if (/\b(watch|monitor|observe|status|list files|what.?s in)\b/.test(t)) return 'watcher';
  if (/\b(write|create|implement|fix|code|edit|refactor|build|hello\.txt)\b/.test(t)) return 'coder';
  // C-suite hats (Chief of Staff can keep or delegate)
  if (/\b(workspace|folder|path|disk|budget|resource|cost|capacity)\b/.test(t)) return 'cfo';
  if (/\b(ops|operat|dispatch|schedule|queue|runbook|process)\b/.test(t)) return 'coo';
  if (/\b(architect|infra|stack|deploy|technical|engineer|api|system design)\b/.test(t)) return 'cto';
  if (/\b(memory|knowledge|info|document|notes|recall|context)\b/.test(t)) return 'cio';
  if (/\b(message|comms|announce|copy|tone|chat quality|channel)\b/.test(t)) return 'cmo';
  if (/\b(wellbeing|morale|burnout|pace|side-?chat|banter|hr|people)\b/.test(t)) return 'chro';
  return 'general';
}

/** Leadership roles are not acquired for specialty work (CoS delegates; CEO directs). */
export function isWorkerSpecialty(s: AgentSpecialty): boolean {
  return s !== 'ceo' && s !== 'cos';
}

export function isCsuiteSpecialty(s: AgentSpecialty): boolean {
  return (CSUITE_SPECIALTIES as readonly string[]).includes(s);
}

export class AgentPool {
  private readonly members = new Map<string, PoolAgent>();

  constructor(seed: typeof DEFAULT_CREW = DEFAULT_CREW) {
    for (const s of seed) {
      this.members.set(s.id, {
        ...s,
        status: 'idle',
        currentTaskId: null,
        tasksCompleted: 0,
      });
    }
  }

  list(): PoolAgent[] {
    return [...this.members.values()].map((m) => ({ ...m }));
  }

  get(id: string): PoolAgent | undefined {
    const m = this.members.get(id);
    return m ? { ...m } : undefined;
  }

  sessionIds(): Set<string> {
    return new Set(this.members.keys());
  }

  /**
   * Pick an idle agent: prefer matching specialty, then coder/general, then any idle worker.
   * Returns null if every eligible worker is busy.
   *
   * Hierarchy: C-suite (CFO…CHRO) are only acquired when `fromCos` is true.
   * Matthew never reaches them directly — only Chief of Staff may delegate to them.
   */
  acquire(
    preferred: AgentSpecialty,
    taskId: string,
    excludeIdOrOpts?: string | { excludeId?: string; fromCos?: boolean },
  ): PoolAgent | null {
    const opts =
      typeof excludeIdOrOpts === 'string'
        ? { excludeId: excludeIdOrOpts, fromCos: false }
        : { excludeId: excludeIdOrOpts?.excludeId, fromCos: Boolean(excludeIdOrOpts?.fromCos) };

    const idle = [...this.members.values()].filter((m) => {
      if (m.status !== 'idle') return false;
      if (opts.excludeId && m.id === opts.excludeId) return false;
      if (preferred === 'ceo') return m.specialty === 'ceo';
      if (!isWorkerSpecialty(m.specialty)) return false;
      // One-way hierarchy: C-suite only via Chief of Staff delegation.
      if (isCsuiteSpecialty(m.specialty) && !opts.fromCos) return false;
      return true;
    });
    if (!idle.length) return null;

    const rank = (m: PoolAgent): number => {
      if (preferred !== 'general' && m.specialty === preferred) return 0;
      if (opts.fromCos && isCsuiteSpecialty(preferred) && m.specialty === preferred) return 0;
      if (m.specialty === 'general' || m.specialty === 'coder') return 1;
      if (isCsuiteSpecialty(m.specialty)) return 2;
      return 3;
    };
    idle.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const chosen = idle[0];
    chosen.status = 'busy';
    chosen.currentTaskId = taskId;
    return { ...chosen };
  }

  release(agentId: string, ok: boolean): void {
    const m = this.members.get(agentId);
    if (!m) return;
    m.status = 'idle';
    m.currentTaskId = null;
    if (ok) m.tasksCompleted += 1;
  }

  /** Idle hands-on or (when fromCos) C-suite workers available. */
  hasIdle(opts?: { fromCos?: boolean }): boolean {
    const fromCos = Boolean(opts?.fromCos);
    return [...this.members.values()].some((m) => {
      if (m.status !== 'idle' || !isWorkerSpecialty(m.specialty)) return false;
      if (isCsuiteSpecialty(m.specialty) && !fromCos) return false;
      return true;
    });
  }

  anyBusy(): boolean {
    return [...this.members.values()].some((m) => m.status === 'busy' && isWorkerSpecialty(m.specialty));
  }

  /** Matthew's Founder & CEO avatar in the pool. */
  ceo(): PoolAgent | undefined {
    return this.get('pool-ceo');
  }

  /** Chief of Staff — routes chat and guards banter. */
  cos(): PoolAgent | undefined {
    return this.get('pool-cos');
  }

  /**
   * Chief of Staff → C-suite only. Same acquire machinery with `fromCos: true`.
   * Matthew / generic enqueue must not call this.
   */
  acquireCsuite(hat: AgentSpecialty, taskId: string): PoolAgent | null {
    if (!isCsuiteSpecialty(hat)) return null;
    return this.acquire(hat, taskId, { fromCos: true });
  }
}
