/**
 * Persistent agent pool — CrewAI-style specialists + simple specialty routing.
 *
 * Display labels are **role titles** (Coder / Watcher / Reviewer), not nicknames.
 * Stable session ids keep the same 3D character across tasks.
 *
 * Phase 2 (DESIGN.md): parent→child delegation via `delegate_task`.
 */

export type AgentSpecialty = 'ceo' | 'coder' | 'reviewer' | 'watcher' | 'general';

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
 * Default doodat crew. Titles in the office:
 *   CEO (Matthew) · Coder · Watcher · Reviewer
 */
export const DEFAULT_CREW: ReadonlyArray<Omit<PoolAgent, 'status' | 'currentTaskId' | 'tasksCompleted'>> = [
  {
    id: 'pool-ceo',
    name: 'CEO',
    specialty: 'ceo',
    roleLabel: 'Matthew · sets direction',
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

/** Heuristic specialty from task text (no LLM router in phase 1). Never routes to CEO. */
export function inferSpecialty(task: string): AgentSpecialty {
  const t = task.toLowerCase();
  if (/\b(review|critique|lint|audit|check|verify|qa|validate)\b/.test(t)) return 'reviewer';
  if (/\b(watch|monitor|observe|status|list files|what.?s in)\b/.test(t)) return 'watcher';
  if (/\b(write|create|implement|fix|code|edit|refactor|build|hello\.txt)\b/.test(t)) return 'coder';
  return 'general';
}

/** CEO is Matthew's avatar — not acquired for specialty coding work. */
export function isWorkerSpecialty(s: AgentSpecialty): boolean {
  return s !== 'ceo';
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
   * Pick an idle agent: prefer matching specialty, then coder/general, then any idle.
   * Returns null if every member is busy.
   * @param excludeId — skip this member (parent cannot delegate to itself).
   */
  acquire(preferred: AgentSpecialty, taskId: string, excludeId?: string): PoolAgent | null {
    const idle = [...this.members.values()].filter(
      (m) =>
        m.status === 'idle' &&
        (!excludeId || m.id !== excludeId) &&
        // CEO embodies Matthew's direction — specialists do the hands-on work.
        (preferred === 'ceo' ? m.specialty === 'ceo' : isWorkerSpecialty(m.specialty)),
    );
    if (!idle.length) return null;

    const rank = (m: PoolAgent): number => {
      if (preferred !== 'general' && m.specialty === preferred) return 0;
      if (m.specialty === 'general' || m.specialty === 'coder') return 1;
      return 2;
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

  hasIdle(): boolean {
    return [...this.members.values()].some((m) => m.status === 'idle' && isWorkerSpecialty(m.specialty));
  }

  anyBusy(): boolean {
    return [...this.members.values()].some((m) => m.status === 'busy' && isWorkerSpecialty(m.specialty));
  }

  /** Matthew's CEO avatar in the pool. */
  ceo(): PoolAgent | undefined {
    return this.get('pool-ceo');
  }
}
