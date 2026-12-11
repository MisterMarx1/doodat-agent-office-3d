import path from 'node:path';
import type { OfficeEngine } from '../../shared/engine.ts';
import { detectOllama, type OllamaDetectResult } from './detect.ts';
import { runAgentLoop, type AgentLoopResult } from './loop.ts';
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
  /** Chronological progress for server logs + UI polling. */
  progress: TaskProgressEntry[];
}

export interface LocalAgentStatus {
  ollama: OllamaDetectResult;
  busy: boolean;
  workspace: string;
  activeTaskId: string | null;
  last?: TaskRecord;
  tasks: Record<string, TaskRecord>;
  /** LookAtMyQuant / lamq is a separate runtime — not selectable until a dedicated adapter exists. */
  runtimes: {
    ollama: { available: boolean; note: string };
    lookatmyquant: { available: boolean; note: string; cli?: string | null; version?: string | null };
  };
}

export class LocalAgentRunner {
  readonly workspaceRoot: string;
  private busy = false;
  private detectCache: OllamaDetectResult | null = null;
  private lamqCache: LamqDetectResult | null = null;
  private activeTaskId: string | null = null;
  private last: TaskRecord | undefined;
  private tasks = new Map<string, TaskRecord>();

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
    return {
      ollama,
      busy: this.busy,
      workspace: this.workspaceRoot,
      activeTaskId: this.activeTaskId,
      last: this.last,
      tasks: Object.fromEntries(this.tasks),
      runtimes: {
        ollama: {
          available: Boolean(ollama.ok && ollama.model),
          note: 'Local Ollama /api/chat with tools (qwen2.5-coder, huihui-qwen35, …)',
        },
        lookatmyquant: {
          // CLI may be installed, but the harness cannot run lamq tasks yet.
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
   * Optional `model` must be one of the detected chat models.
   */
  async enqueueTask(
    task: string,
    opts: { model?: string } = {},
  ): Promise<{ id: string; model: string; baseUrl: string }> {
    const trimmed = task.trim();
    if (!trimmed) throw new Error('empty task');
    if (this.busy) throw new Error('agent already running a task');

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
    const record: TaskRecord = {
      id,
      task: trimmed,
      model,
      phase: 'queued',
      startedAt: Date.now(),
      progress: [],
    };
    this.tasks.set(id, record);
    this.activeTaskId = id;
    this.busy = true;
    this.appendProgress(record, 'queued', `model=${model}`);

    void this.execute(id, trimmed, det.baseUrl, model);

    return { id, model, baseUrl: det.baseUrl };
  }

  private appendProgress(rec: TaskRecord, event: string, detail?: string): void {
    const entry: TaskProgressEntry = { ts: Date.now(), event, detail };
    rec.progress.push(entry);
    // Keep memory bounded for long loops
    if (rec.progress.length > 200) rec.progress.splice(0, rec.progress.length - 200);
    const stamp = new Date(entry.ts).toISOString().slice(11, 23);
    const line = detail ? `[local-agent] ${stamp} ${rec.id} ${event} · ${detail}` : `[local-agent] ${stamp} ${rec.id} ${event}`;
    console.log(line);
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

  private async execute(id: string, task: string, baseUrl: string, model: string): Promise<void> {
    const rec = this.tasks.get(id);
    if (!rec) return;
    rec.phase = 'running';
    this.appendProgress(rec, 'running', `baseUrl=${baseUrl}`);
    try {
      await ensureWorkspace(this.workspaceRoot);
      const result = await runAgentLoop(this.engine, task, {
        baseUrl,
        model,
        workspaceRoot: this.workspaceRoot,
        projectName: 'workspace',
        agentName: 'Nyx',
        sessionId: id,
        onProgress: (event, detail) => this.appendProgress(rec, event, detail),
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
    } catch (err) {
      rec.phase = 'error';
      rec.error = err instanceof Error ? err.message : String(err);
      rec.finishedAt = Date.now();
      this.last = rec;
      this.appendProgress(rec, 'error', rec.error);
    } finally {
      this.busy = false;
      if (this.activeTaskId === id) this.activeTaskId = null;
    }
  }
}
