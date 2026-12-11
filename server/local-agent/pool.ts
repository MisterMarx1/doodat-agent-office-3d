/**
 * Persistent agent pool — CrewAI-style named specialists + simple specialty routing.
 *
 * Phase 1: fixed crew of idle/busy members; route tasks to an idle agent whose
 * specialty matches (else any idle). Stable sessionId → OfficeEngine reuses the
 * same 3D character instead of spawning a fresh Nyx each task.
 *
 * Phase 2 (see DESIGN.md): parent→child delegation via a `delegate_task` tool
 * (LangGraph subagents-as-tools / Swarm handoff pattern).
 */

export type AgentSpecialty = 'coder' | 'reviewer' | 'watcher' | 'general';

export type PoolAgentStatus = 'idle' | 'busy';

export interface PoolAgent {
  /** Stable id used as OfficeEngine sessionId (`ollama:<id>`). */
  id: string;
  name: string;
  specialty: AgentSpecialty;
  roleLabel: string;
  status: PoolAgentStatus;
  currentTaskId: string | null;
  tasksCompleted: number;
}

/** Default doodat crew — persistent, distinct names for the 3D office. */
export const DEFAULT_CREW: ReadonlyArray<Omit<PoolAgent, 'status' | 'currentTaskId' | 'tasksCompleted'>> = [
  {
    id: 'pool-nyx',
    name: 'Nyx',
    specialty: 'coder',
    roleLabel: 'Coder · implements files and tools',
  },
  {
    id: 'pool-mira',
    name: 'Mira',
    specialty: 'reviewer',
    roleLabel: 'Reviewer · checks quality and correctness',
  },
  {
    id: 'pool-pax',
    name: 'Pax',
    specialty: 'watcher',
    roleLabel: 'Watcher · monitors workspace and reports status',
  },
];

/** Heuristic specialty from task text (no LLM router in phase 1). */
export function inferSpecialty(task: string): AgentSpecialty {
  const t = task.toLowerCase();
  if (/\b(review|critique|lint|audit|check|verify|qa)\b/.test(t)) return 'reviewer';
  if (/\b(watch|monitor|observe|status|list files|what.?s in)\b/.test(t)) return 'watcher';
  if (/\b(write|create|implement|fix|code|edit|refactor|build|hello\.txt)\b/.test(t)) return 'coder';
  return 'general';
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

  /**
   * Pick an idle agent: prefer matching specialty, then general, then any idle.
   * Returns null if every member is busy.
   */
  acquire(preferred: AgentSpecialty, taskId: string): PoolAgent | null {
    const idle = [...this.members.values()].filter((m) => m.status === 'idle');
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

  /** True when at least one member can take work. */
  hasIdle(): boolean {
    return [...this.members.values()].some((m) => m.status === 'idle');
  }

  /** True when any member is busy (serial-friendly busy flag for status API). */
  anyBusy(): boolean {
    return [...this.members.values()].some((m) => m.status === 'busy');
  }
}
