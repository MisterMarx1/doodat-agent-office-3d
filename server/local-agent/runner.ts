import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OfficeEngine } from '../../shared/engine.ts';
import { runDelegateTask } from './delegate.ts';
import { detectOllama, type OllamaDetectResult } from './detect.ts';
import { runAgentLoop, type AgentLoopResult } from './loop.ts';
import { OfficeChat } from './office-chat.ts';
import { AgentPool, inferSpecialty, isCsuiteSpecialty, type PoolAgent } from './pool.ts';
import { detectLookAtMyQuant, type LamqDetectResult } from './runtimes/lookatmyquant.ts';
import { ensureWorkspace } from './tools.ts';
import { WhisperInbox, type PendingWhisper } from './whisper-inbox.ts';
import type { WorkMode } from './work-mode.ts';

export type TaskPhase = 'queued' | 'running' | 'done' | 'error';

export interface TaskProgressEntry {
  ts: number;
  event: string;
  detail?: string;
}

export interface TaskRecord {
  id: string;
  task: string;
  model: string;
  phase: TaskPhase;
  startedAt: number;
  finishedAt?: number;
  result?: AgentLoopResult;
  error?: string;
  /** Pool member that ran this task (stable office session). */
  agentId?: string;
  agentName?: string;
  specialty?: string;
  /** Chronological progress for server logs + UI polling. */
  progress: TaskProgressEntry[];
}

export interface LocalAgentStatus {
  ollama: OllamaDetectResult;
  /** True when every pool member is busy (no idle specialist left). */
  busy: boolean;
  /** Active sandbox root, or null when none locked / in doodat mode. */
  workspace: string | null;
  /** `doodat` = live https://doodat.ai (LED TV); `repo` = local folder (chalkboard). */
  workMode: WorkMode;
  activeTaskId: string | null;
  last?: TaskRecord;
  tasks: Record<string, TaskRecord>;
  /** Persistent CrewAI-style specialists (Founder & CEO / CoS / Coder / …). */
  pool: PoolAgent[];
  /** LookAtMyQuant / lamq is a separate runtime — not selectable until a dedicated adapter exists. */
  runtimes: {
    ollama: { available: boolean; note: string };
    lookatmyquant: { available: boolean; note: string; cli?: string | null; version?: string | null };
  };
}

export class LocalAgentRunner {
  /** Locked sandbox for all agents; null = none (default until CoS / env / option sets one). */
  private workspaceRoot: string | null;
  /** Live-site vs local-repo mode (CoS flips from plain chat). */
  private workMode: WorkMode = 'repo';
  private readonly pool = new AgentPool();
  readonly chat: OfficeChat;
  readonly whispers = new WhisperInbox();
  private detectCache: OllamaDetectResult | null = null;
  private lamqCache: LamqDetectResult | null = null;
  private activeTaskId: string | null = null;
  private last: TaskRecord | undefined;
  private tasks = new Map<string, TaskRecord>();
  private presenceSeeded = false;

  constructor(
    private readonly engine: OfficeEngine,
    /** Fallback default from env / startServer — usually null. */
    initialWorkspace: string | null = null,
  ) {
    this.workspaceRoot = initialWorkspace?.trim() ? path.resolve(initialWorkspace.trim()) : null;
    this.chat = new OfficeChat(this.pool, {
      enqueueTask: (task, opts) => this.enqueueTask(task, opts),
      setWorkspace: (p) => this.setWorkspace(p),
      getWorkspace: () => this.getWorkspace(),
      setWorkMode: (m) => this.setWorkMode(m),
      getWorkMode: () => this.getWorkMode(),
      deliverWhisper: (w) => this.deliverWhisper(w),
      addressBlockingWhisper: (agentId, whisperId) => this.whispers.clearBlocking(agentId, whisperId),
    });
  }

  /**
   * Soft → inbox for mid-task context. Blocking → pause + escalate upward
   * (no draft, no restart). Returns escalation report when blocking.
   */
  deliverWhisper(w: PendingWhisper) {
    // Attach active task summary for escalation when missing.
    if (w.mode === 'blocking' && !w.taskSummary) {
      const busy = this.pool.list().find((m) => m.id === w.toId);
      const task = busy?.currentTaskId ? this.tasks.get(busy.currentTaskId) : undefined;
      w = { ...w, taskSummary: task?.task?.slice(0, 200) ?? this.last?.task?.slice(0, 200) };
    }
    return this.whispers.deliver(w);
  }

  getWorkspace(): string | null {
    return this.workMode === 'doodat' ? null : this.workspaceRoot;
  }

  getWorkMode(): WorkMode {
    return this.workMode;
  }

  setWorkMode(mode: WorkMode): WorkMode {
    const prev = this.workMode;
    this.workMode = mode;
    if (prev !== mode) {
      if (mode === 'doodat') this.chat.noteSceneChange({ kind: 'doodat_on' });
      else this.chat.noteSceneChange({ kind: 'repo_mode' });
    }
    return this.workMode;
  }

  /** Lock (or clear) the shared workspace; entering a path also leaves doodat mode. */
  setWorkspace(next: string | null): string | null {
    const prev = this.workspaceRoot;
    this.workspaceRoot = next?.trim() ? path.resolve(next.trim()) : null;
    if (this.workspaceRoot) this.workMode = 'repo';
    const changed = (prev ?? null) !== this.workspaceRoot;
    if (changed) {
      if (this.workspaceRoot) {
        const label = this.workspaceRoot.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? 'workspace';
        this.chat.noteSceneChange({ kind: 'repo_lock', label });
      } else if (this.workMode === 'repo') {
        this.chat.noteSceneChange({ kind: 'repo_clear' });
      }
    }
    return this.workspaceRoot;
  }

  async refreshDetect(): Promise<OllamaDetectResult> {
    this.detectCache = await detectOllama();
    return this.detectCache;
  }

  async status(): Promise<LocalAgentStatus> {
    const ollama = this.detectCache ?? (await this.refreshDetect());
    this.lamqCache = this.lamqCache ?? (await detectLookAtMyQuant());
    const lamq = this.lamqCache;
    this.seedPoolPresence();
    return {
      ollama,
      busy: !this.pool.hasIdle(),
      workspace: this.getWorkspace(),
      workMode: this.workMode,
      activeTaskId: this.activeTaskId,
      last: this.last,
      tasks: Object.fromEntries(this.tasks),
      pool: this.pool.list(),
      runtimes: {
        ollama: {
          available: Boolean(ollama.ok && ollama.model),
          note: 'Local Ollama /api/chat with tools (qwen2.5-coder, huihui-qwen35, …)',
        },
        lookatmyquant: {
          available: false,
          note: lamq.note,
          cli: lamq.cli,
          version: lamq.version,
        },
      },
    };
  }

  getTask(id: string): TaskRecord | undefined {
    return this.tasks.get(id);
  }

  /**
   * Accept a task immediately (for 202 responses). Runs the agent loop in the background.
   * Routes to an idle pool specialist (CrewAI-style role match) instead of spawning a new Nyx.
   */
  async enqueueTask(
    task: string,
    opts: { model?: string; specialty?: string; fromCos?: boolean } = {},
  ): Promise<{ id: string; model: string; baseUrl: string; agentId: string; agentName: string }> {
    const trimmed = task.trim();
    if (!trimmed) throw new Error('empty task');
    if (this.workMode === 'repo' && !this.workspaceRoot) {
      throw new Error('no workspace locked — tell the Chief of Staff which folder, or set AGENT_OFFICE_WORKSPACE');
    }
    if (!this.pool.hasIdle({ fromCos: Boolean(opts.fromCos) })) throw new Error('all pool agents are busy');

    const det = await this.refreshDetect();
    if (!det.ok || !det.baseUrl) {
      throw new Error(det.error || 'Ollama not available');
    }

    const requested = opts.model?.trim();
    const model =
      (requested && det.chatModels.includes(requested) && requested) ||
      (requested && det.models.includes(requested) && requested) ||
      det.model;
    if (!model) throw new Error(det.error || 'Ollama / Qwen model not available');
    if (requested && model !== requested) {
      throw new Error(`Unknown model "${requested}". Available: ${det.chatModels.join(', ') || '(none)'}`);
    }

    const id = `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const preferred = opts.specialty
      ? (opts.specialty as ReturnType<typeof inferSpecialty>)
      : inferSpecialty(trimmed);

    // One-way hierarchy: C-suite only when Chief of Staff delegates (`fromCos`).
    if (isCsuiteSpecialty(preferred) && !opts.fromCos) {
      throw new Error('C-suite only accepts work from the Chief of Staff');
    }

    const agent = this.pool.acquire(preferred, id, { fromCos: Boolean(opts.fromCos) });
    if (!agent) throw new Error('all pool agents are busy');

    const record: TaskRecord = {
      id,
      task: trimmed,
      model,
      phase: 'queued',
      startedAt: Date.now(),
      progress: [],
      agentId: agent.id,
      agentName: agent.name,
      specialty: agent.specialty,
    };
    this.tasks.set(id, record);
    this.activeTaskId = id;
    this.appendProgress(
      record,
      'queued',
      `model=${model} agent=${agent.name}(${agent.specialty}) preferred=${preferred}`,
    );

    this.seedPoolPresence();
    this.ceoDirect(trimmed, 'start');
    void this.execute(id, trimmed, det.baseUrl, model, agent);

    return { id, model, baseUrl: det.baseUrl, agentId: agent.id, agentName: agent.name };
  }

  private appendProgress(rec: TaskRecord, event: string, detail?: string): void {
    const entry: TaskProgressEntry = { ts: Date.now(), event, detail };
    rec.progress.push(entry);
    if (rec.progress.length > 200) rec.progress.splice(0, rec.progress.length - 200);
    const stamp = new Date(entry.ts).toISOString().slice(11, 23);
    const line = detail
      ? `[local-agent] ${stamp} ${rec.id} ${event} · ${detail}`
      : `[local-agent] ${stamp} ${rec.id} ${event}`;
    console.log(line);
    if (rec.agentId && rec.agentName) {
      this.chat.noteProgress(rec.agentName, rec.agentId, event, detail);
    }
  }

  /**
   * Ensure every pool member (incl. Founder & CEO / CoS) is in the office.
   * Also drops stale pre-pool Ollama sessions (e.g. old task-* Nyx duplicates).
   */
  private seedPoolPresence(): void {
    // Fixed DEFAULT_CREW — once seeded, skip per-status-poll removeWhere/ingest work.
    if (this.presenceSeeded) return;
    const keep = this.pool.sessionIds();
    this.engine.removeWhere(
      (a) => a.provider === 'ollama' && a.kind === 'main' && !keep.has(a.sessionId),
    );
    const projectPath = this.workspaceRoot ?? '';
    const projectName = this.workspaceRoot ? 'workspace' : 'none';
    for (const m of this.pool.list()) {
      const key = `ollama:${m.id}`;
      if (this.engine.getAgent(key)) continue;
      this.engine.ingest({
        provider: 'ollama',
        kind: 'session.start',
        ts: Date.now(),
        sessionId: m.id,
        projectPath,
        projectName,
        agentName: m.name,
        agentRole: m.roleLabel,
        detail: `pool seed · ${m.specialty}`,
        reason: 'startup',
      });
    }
    this.presenceSeeded = true;
  }

  /** Matthew's direction shows on the Founder & CEO character while a specialist runs the work. */
  private ceoDirect(task: string, phase: 'start' | 'done' | 'error'): void {
    const ceo = this.pool.ceo();
    if (!ceo) return;
    const base = {
      provider: 'ollama' as const,
      ts: Date.now(),
      sessionId: ceo.id,
      projectPath: this.workspaceRoot ?? '',
      projectName: this.workspaceRoot ? 'workspace' : 'none',
      agentName: ceo.name,
      agentRole: ceo.roleLabel,
    };
    if (phase === 'start') {
      this.engine.ingest({
        ...base,
        kind: 'prompt.submit',
        detail: `Directing: ${task.slice(0, 90)}`,
      });
      this.engine.ingest({
        ...base,
        kind: 'tool.start',
        toolName: 'Direct',
        toolUseId: `ceo-direct-${Date.now().toString(36)}`,
        detail: task.slice(0, 80),
      });
    } else {
      this.engine.ingest({
        ...base,
        kind: 'turn.stop',
        detail: phase === 'done' ? 'Direction complete' : 'Direction failed',
      });
      this.engine.ingest({
        ...base,
        kind: 'task.completed',
        detail: phase === 'done' ? 'Crew briefed' : 'Needs follow-up',
      });
    }
  }

  /** Synchronous run — used by CLI e2e scripts. */
  async runTask(task: string, opts: { model?: string } = {}): Promise<AgentLoopResult & { task: string; id: string }> {
    const { id } = await this.enqueueTask(task, opts);
    for (;;) {
      const rec = this.tasks.get(id);
      if (!rec) throw new Error('task lost');
      if (rec.phase === 'done' || rec.phase === 'error') {
        if (rec.phase === 'error') throw new Error(rec.error || 'task failed');
        return { ...(rec.result as AgentLoopResult), task: rec.task, id };
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  private async execute(
    id: string,
    task: string,
    baseUrl: string,
    model: string,
    agent: PoolAgent,
  ): Promise<void> {
    const rec = this.tasks.get(id);
    if (!rec) return;
    const doodat = this.workMode === 'doodat';
    const workspaceRoot = doodat
      ? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.doodat-scratch')
      : this.workspaceRoot;
    if (!workspaceRoot) {
      rec.phase = 'error';
      rec.error = 'no workspace locked';
      rec.finishedAt = Date.now();
      this.last = rec;
      this.pool.release(agent.id, false);
      this.ceoDirect(task, 'error');
      if (this.activeTaskId === id) this.activeTaskId = null;
      return;
    }
    rec.phase = 'running';
    this.appendProgress(rec, 'running', `agent=${agent.name} session=${agent.id} mode=${this.workMode}`);
    try {
      await ensureWorkspace(workspaceRoot);
      const result = await runAgentLoop(this.engine, task, {
        baseUrl,
        model,
        workspaceRoot,
        projectName: doodat ? 'doodat.ai' : 'workspace',
        agentName: agent.name,
        agentRole: agent.roleLabel,
        sessionId: agent.id,
        depth: 0,
        workMode: this.workMode,
        drainSoftWhispers: () => {
          const soft = this.whispers.drainSoft(agent.id);
          const ctx = this.whispers.formatSoftContext(soft);
          return ctx || null;
        },
        peekBlockingWhisper: () => {
          const b = this.whispers.peekBlocking(agent.id);
          return b ? this.whispers.formatBlockingNotice(b) : null;
        },
        onProgress: (event, detail) => this.appendProgress(rec, event, detail),
        onDelegate: (args) =>
          runDelegateTask(
            {
              engine: this.engine,
              pool: this.pool,
              parentSessionId: agent.id,
              parentAgentId: agent.id,
              parentName: agent.name,
              baseUrl,
              model,
              workspaceRoot,
              projectName: doodat ? 'doodat.ai' : 'workspace',
              onProgress: (event, detail) => this.appendProgress(rec, event, detail),
              drainSoftWhispers: (agentId) => {
                const soft = this.whispers.drainSoft(agentId);
                const ctx = this.whispers.formatSoftContext(soft);
                return ctx || null;
              },
              peekBlockingWhisper: (agentId) => {
                const b = this.whispers.peekBlocking(agentId);
                return b ? this.whispers.formatBlockingNotice(b) : null;
              },
            },
            args,
          ),
      });
      rec.result = result;
      rec.phase = result.ok ? 'done' : 'error';
      rec.error = result.error;
      rec.finishedAt = Date.now();
      this.last = rec;
      this.appendProgress(
        rec,
        result.ok ? 'done' : 'error',
        result.ok ? `rounds=${result.rounds} ${result.summary.slice(0, 100)}` : result.error,
      );
      this.pool.release(agent.id, result.ok);
      this.ceoDirect(task, result.ok ? 'done' : 'error');
    } catch (err) {
      rec.phase = 'error';
      rec.error = err instanceof Error ? err.message : String(err);
      rec.finishedAt = Date.now();
      this.last = rec;
      this.appendProgress(rec, 'error', rec.error);
      this.pool.release(agent.id, false);
      this.ceoDirect(task, 'error');
    } finally {
      if (this.activeTaskId === id) this.activeTaskId = null;
    }
  }
}
