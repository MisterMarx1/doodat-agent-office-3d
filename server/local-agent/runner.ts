import path from 'node:path';
import type { OfficeEngine } from '../../shared/engine.ts';
import { runDelegateTask } from './delegate.ts';
import { detectOllama, type OllamaDetectResult } from './detect.ts';
import { runAgentLoop, type AgentLoopResult } from './loop.ts';
import { AgentPool, inferSpecialty, type PoolAgent } from './pool.ts';
import { detectLookAtMyQuant, type LamqDetectResult } from './runtimes/lookatmyquant.ts';
import { ensureWorkspace } from './tools.ts';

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
  workspace: string;
  activeTaskId: string | null;
  last?: TaskRecord;
  tasks: Record<string, TaskRecord>;
  /** Persistent CrewAI-style specialists (Coder / Watcher / Reviewer). */
  pool: PoolAgent[];
  /** LookAtMyQuant / lamq is a separate runtime — not selectable until a dedicated adapter exists. */
  runtimes: {
    ollama: { available: boolean; note: string };
    lookatmyquant: { available: boolean; note: string; cli?: string | null; version?: string | null };
  };
}

export class LocalAgentRunner {
  readonly workspaceRoot: string;
  private readonly pool = new AgentPool();
  private detectCache: OllamaDetectResult | null = null;
  private lamqCache: LamqDetectResult | null = null;
  private activeTaskId: string | null = null;
  private last: TaskRecord | undefined;
  private tasks = new Map<string, TaskRecord>();
  private presenceSeeded = false;

  constructor(
    private readonly engine: OfficeEngine,
    workspaceRoot: string,
  ) {
    this.workspaceRoot = path.resolve(workspaceRoot);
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
      workspace: this.workspaceRoot,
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
    opts: { model?: string; specialty?: string } = {},
  ): Promise<{ id: string; model: string; baseUrl: string; agentId: string; agentName: string }> {
    const trimmed = task.trim();
    if (!trimmed) throw new Error('empty task');
    if (!this.pool.hasIdle()) throw new Error('all pool agents are busy');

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
    const agent = this.pool.acquire(preferred, id);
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
  }

  /**
   * Ensure every pool member (incl. CEO) is in the office.
   * Also drops stale pre-pool Ollama sessions (e.g. old task-* Nyx duplicates).
   */
  private seedPoolPresence(): void {
    const keep = this.pool.sessionIds();
    this.engine.removeWhere(
      (a) => a.provider === 'ollama' && a.kind === 'main' && !keep.has(a.sessionId),
    );
    for (const m of this.pool.list()) {
      const key = `ollama:${m.id}`;
      if (this.engine.getAgent(key)) continue;
      this.engine.ingest({
        provider: 'ollama',
        kind: 'session.start',
        ts: Date.now(),
        sessionId: m.id,
        projectPath: this.workspaceRoot,
        projectName: 'workspace',
        agentName: m.name,
        agentRole: m.roleLabel,
        detail: `pool seed · ${m.specialty}`,
        reason: 'startup',
      });
    }
    this.presenceSeeded = true;
  }

  /** Matthew's direction shows on the CEO character while a specialist runs the work. */
  private ceoDirect(task: string, phase: 'start' | 'done' | 'error'): void {
    const ceo = this.pool.ceo();
    if (!ceo) return;
    const base = {
      provider: 'ollama' as const,
      ts: Date.now(),
      sessionId: ceo.id,
      projectPath: this.workspaceRoot,
      projectName: 'workspace',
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
    rec.phase = 'running';
    this.appendProgress(rec, 'running', `agent=${agent.name} session=${agent.id}`);
    try {
      await ensureWorkspace(this.workspaceRoot);
      const result = await runAgentLoop(this.engine, task, {
        baseUrl,
        model,
        workspaceRoot: this.workspaceRoot,
        projectName: 'workspace',
        agentName: agent.name,
        agentRole: agent.roleLabel,
        sessionId: agent.id,
        depth: 0,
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
              workspaceRoot: this.workspaceRoot,
              projectName: 'workspace',
              onProgress: (event, detail) => this.appendProgress(rec, event, detail),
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
