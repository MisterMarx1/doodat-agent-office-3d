import path from 'node:path';
import type { OfficeEngine } from '../../shared/engine.ts';
import { resolveRepoRoot } from '../core/repo-root.ts';
import { runDelegateTask } from './delegate.ts';
import { detectOllama, type OllamaDetectResult } from './detect.ts';
import { runAgentLoop, type AgentLoopResult } from './loop.ts';
import {
  PresenceStore,
  type AgentPresenceSample,
} from './activity-grounding.ts';
import type { BanterGrounding } from './ambient-banter.ts';
import { getAgentEventStore, loadAgentEventStore, whenAgentEventStoreReady } from './agent-event-store.ts';
import { agentIconFor, OfficeChat } from './office-chat.ts';
import { COS_PRIMARY_ID, cosStandbyClientState, type CosStandbyClientState } from './cos-standby.ts';
import { getHierarchyFacade } from './hierarchy.ts';
import { AgentPool, inferSpecialty, isCsuiteSpecialty, type PoolAgent } from './pool.ts';
import { detectLookAtMyQuant, type LamqDetectResult } from './runtimes/lookatmyquant.ts';
import { DodatPatrolScheduler } from './dodat-patrol.ts';
import {
  escalateToFounder,
  escalationFromPatrolDeadEnd,
  escalationFromWatchAlert,
} from './founder-escalation.ts';
import { buildWatchOfficerAlert, computeOfficeHealth } from './office-health.ts';
import { getLastDodatProbe } from './office-health-store.ts';
import { ensureWorkspace } from './tools.ts';
import { WhisperInbox, type PendingWhisper } from './whisper-inbox.ts';
import { dodatPatrolEnabled, type WorkMode } from './work-mode.ts';
import { isFounderSlackConfigured } from './slack-founder.ts';
import { pruneCompletedTasks, slimTasksForStatus } from './status-slim.ts';
import {
  bootstrapOfficeRealms,
  createFreshOfficeRealm,
  getActiveOfficeRealm,
  listOfficeRealms,
  renameActiveOfficeRealm,
  switchOfficeRealm,
  type OfficeRealmMeta,
} from './office-realm.ts';
import {
  readOfficeBootPreference,
  workModeFromBootPreference,
  writeOfficeBootPreference,
  type OfficeBootPreference,
} from './office-boot.ts';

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
  /** Active sandbox root, or null when none locked / in dodat mode. */
  workspace: string | null;
  /** `dodat` = live https://dodat.ai (LED TV); `repo` = local folder (chalkboard). */
  workMode: WorkMode;
  activeTaskId: string | null;
  last?: TaskRecord;
  tasks: Record<string, TaskRecord>;
  /** Persistent CrewAI-style specialists (Founder & CEO / CoS / Coder / …). */
  pool: Array<PoolAgent & { face: string }>;
  /** LookAtMyQuant / lamq is a separate runtime — not selectable until a dedicated adapter exists. */
  runtimes: {
    ollama: { available: boolean; note: string };
    lookatmyquant: { available: boolean; note: string; cli?: string | null; version?: string | null };
  };
  /**
   * Hot-standby Chief of Staff closet. Same seat (`pool-cos`); numbered caps are replicas.
   * `teleportT` 0 = rec room, 1 = primary desk.
   */
  cosStandby: CosStandbyClientState;
  /** True when Matthew Slack webhook env is set (urgent CoS escalations). */
  founderSlackArmed: boolean;
  /** True when agent-events.jsonl for the active roots is indexed in memory. */
  eventStoreLoaded: boolean;
  /** Dodat patrol scheduler — next due timestamps per agent id. */
  patrol?: { nextDueByAgent?: Record<string, number> };
  /** Active WoW-style office realm (named continuity). */
  realm?: OfficeRealmMeta | null;
  /** Stored boot preference (`default` = Mission Control; `dodat` = Dodat brand). */
  bootPreference?: OfficeBootPreference;
}

export class LocalAgentRunner {
  /** Locked sandbox for all agents; null = none (default until CoS / env / option sets one). */
  private workspaceRoot: string | null;
  /** Live-site vs local-repo mode — default dodat.ai until a folder is locked. */
  private workMode: WorkMode = 'dodat';
  private readonly pool = new AgentPool();
  readonly chat: OfficeChat;
  readonly whispers = new WhisperInbox();
  private detectCache: OllamaDetectResult | null = null;
  private lamqCache: LamqDetectResult | null = null;
  private activeTaskId: string | null = null;
  private last: TaskRecord | undefined;
  private tasks = new Map<string, TaskRecord>();
  private presenceSeeded = false;
  /** Live 3D station samples from the client (feeds ambient banter grounding). */
  private readonly presence = new PresenceStore();
  /** Primary CoS seat health. Standbys promote only when this is false (or the seat is missing). */
  private cosSeatOk = true;
  private cosFailReason = 'health_check_failed';
  /** Staggered per-role live-site probes while workMode === dodat. */
  private readonly dodatPatrol = new DodatPatrolScheduler();
  private patrolBusy = false;
  private lastFounderHealthEscalationAt = 0;
  /** Resolves when agent-events.jsonl for the boot workspace is indexed. */
  private readonly eventStoreReady: Promise<void>;
  /** Realms bootstrap (migrate legacy logs → named continuity). */
  private readonly realmsReady: Promise<OfficeRealmMeta>;

  constructor(
    private readonly engine: OfficeEngine,
    /** Fallback default from env / startServer — usually null. */
    initialWorkspace: string | null = null,
  ) {
    this.workspaceRoot = initialWorkspace?.trim() ? path.resolve(initialWorkspace.trim()) : null;
    this.realmsReady = bootstrapOfficeRealms({ repoRoot: resolveRepoRoot() });
    // True default = Mission Control. Stored preference `dodat` boots Dodat brand instead.
    this.workMode = this.workspaceRoot
      ? 'repo'
      : workModeFromBootPreference(readOfficeBootPreference());
    this.chat = new OfficeChat(this.pool, {
      enqueueTask: (task, opts) => this.enqueueTask(task, opts),
      setWorkspace: (p) => this.setWorkspace(p),
      getWorkspace: () => this.getWorkspace(),
      setWorkMode: (m) => this.setWorkMode(m),
      getWorkMode: () => this.getWorkMode(),
      deliverWhisper: (w) => this.deliverWhisper(w),
      addressBlockingWhisper: (agentId, whisperId) => this.whispers.clearBlocking(agentId, whisperId),
      getBanterGrounding: (agentId) => this.getBanterGrounding(agentId),
      drainChannelNotices: (agentId) => this.chat.drainChannelNotices(agentId),
    });
    // Durable whisper/probe index — wait for realm logs dir, then load.
    this.eventStoreReady = this.realmsReady
      .then(() => loadAgentEventStore(this.getWorkspace()))
      .then(() => undefined);
  }

  /** Await agent-events.jsonl load for the active workspace (or realm / repo logs/). */
  async ensureEventStoreLoaded(): Promise<void> {
    await this.realmsReady;
    await this.eventStoreReady;
    await loadAgentEventStore(this.getWorkspace());
    await whenAgentEventStoreReady();
  }

  async listRealms(): Promise<{ activeId: string | null; realms: OfficeRealmMeta[] }> {
    await this.realmsReady;
    return listOfficeRealms();
  }

  /**
   * Switch to an existing named realm (resume) or create a fresh empty one.
   * Clears RAM live chat / pending whispers; durable history is per-realm on disk.
   */
  async activateRealm(opts: { id?: string; fresh?: boolean; name?: string }): Promise<OfficeRealmMeta> {
    await this.realmsReady;
    let meta: OfficeRealmMeta;
    if (opts.fresh) meta = await createFreshOfficeRealm(opts.name);
    else if (opts.id) meta = await switchOfficeRealm(opts.id);
    else meta = await renameActiveOfficeRealm(opts.name);
    this.chat.clearLiveLog();
    this.whispers.clearAllPending();
    this.tasks.clear();
    this.activeTaskId = null;
    this.last = undefined;
    await loadAgentEventStore(this.getWorkspace());
    await whenAgentEventStoreReady();
    return meta;
  }

  async renameRealm(name?: string): Promise<OfficeRealmMeta> {
    await this.realmsReady;
    return renameActiveOfficeRealm(name);
  }

  getBootPreference(): OfficeBootPreference {
    return readOfficeBootPreference();
  }

  async setBootPreference(preference: OfficeBootPreference): Promise<OfficeBootPreference> {
    const next = await writeOfficeBootPreference(preference);
    if (!this.workspaceRoot) {
      this.workMode = workModeFromBootPreference(next);
    }
    return next;
  }

  /** Client → server presence sync for grounded banter. */
  upsertPresence(samples: AgentPresenceSample[]): void {
    this.presence.upsert(samples);
  }

  getBanterGrounding(agentId: string): BanterGrounding | null {
    return this.presence.get(agentId);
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
    return this.workMode === 'dodat' ? null : this.workspaceRoot;
  }

  /** Raw locked path even in dodat mode (for hot-reload state carry). */
  getWorkspaceRoot(): string | null {
    return this.workspaceRoot;
  }

  getWorkMode(): WorkMode {
    return this.workMode;
  }

  /**
   * Quiet hydrate after a hot-reload swap — no scene-change banter spam.
   * Chat log stays on disk (`company-channel.jsonl`); in-memory log starts fresh.
   */
  adoptHotReloadState(prev: {
    workspaceRoot: string | null;
    workMode: WorkMode;
    cosSeatOk?: boolean;
    cosFailReason?: string;
  }): void {
    this.workspaceRoot = prev.workspaceRoot;
    this.workMode = prev.workMode;
    if (typeof prev.cosSeatOk === 'boolean') this.cosSeatOk = prev.cosSeatOk;
    if (prev.cosFailReason) this.cosFailReason = prev.cosFailReason;
  }

  /** Seat flag carried across dev hot-reload (supervisor itself is process-wide). */
  cosSeatSnapshot(): { ok: boolean; reason: string } {
    return { ok: this.cosSeatOk, reason: this.cosFailReason };
  }

  setWorkMode(mode: WorkMode): WorkMode {
    const prev = this.workMode;
    this.workMode = mode;
    if (prev !== mode) {
      if (mode === 'dodat') this.chat.noteSceneChange({ kind: 'dodat_on' });
      else this.chat.noteSceneChange({ kind: 'repo_mode' });
    }
    return this.workMode;
  }

  /** Lock (or clear) the shared workspace; entering a path also leaves dodat mode. */
  setWorkspace(next: string | null): string | null {
    const prev = this.workspaceRoot;
    this.workspaceRoot = next?.trim() ? path.resolve(next.trim()) : null;
    if (this.workspaceRoot) this.workMode = 'repo';
    const changed = (prev ?? null) !== this.workspaceRoot;
    if (changed) {
      // Reload is awaited by ensureEventStoreLoaded / next status; kick off now.
      void loadAgentEventStore(this.getWorkspace());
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
    await this.realmsReady.catch(() => null);
    const ollama = this.detectCache ?? (await this.refreshDetect());
    this.lamqCache = this.lamqCache ?? (await detectLookAtMyQuant());
    const lamq = this.lamqCache;
    this.seedPoolPresence();
    this.pruneTaskMap();
    const keepProgressId = this.last?.id ?? null;
    return {
      ollama,
      busy: !this.pool.hasIdle(),
      workspace: this.getWorkspace(),
      workMode: this.workMode,
      activeTaskId: this.activeTaskId,
      last: this.last,
      // List payload: omit progress except active + last (full records stay in the Map).
      tasks: slimTasksForStatus(this.tasks, this.activeTaskId, keepProgressId),
      pool: this.pool.list().map((m) => ({ ...m, face: agentIconFor(m.id) })),
      // Cached snapshot only — tickCosStandby runs on the 1s server ticker.
      cosStandby: this.getCosStandby(),
      founderSlackArmed: this.founderSlackArmed(),
      eventStoreLoaded: getAgentEventStore().isLoaded,
      patrol: { nextDueByAgent: this.dodatPatrol.nextDueByAgent() },
      realm: getActiveOfficeRealm(),
      bootPreference: readOfficeBootPreference(),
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

  /** Cap / TTL-prune finished tasks so the runner Map cannot grow without bound. */
  pruneTaskMap(now = Date.now()): number {
    const keepIds = new Set<string>();
    if (this.activeTaskId) keepIds.add(this.activeTaskId);
    if (this.last?.id) keepIds.add(this.last.id);
    return pruneCompletedTasks(this.tasks, { now, keepIds });
  }

  /** Closet state without driving election — status polls must not stack heartbeats. */
  getCosStandby(): CosStandbyClientState {
    return cosStandbyClientState(getHierarchyFacade().standby.snapshot());
  }

  getTask(id: string): TaskRecord | undefined {
    return this.tasks.get(id);
  }

  /**
   * Record whether the Chief of Staff seat can serve, then elect or restore.
   * Called when Ollama drops/returns and when a CoS-seat task fails or finishes.
   * Does not add an org seat — standbys stay replicas of `pool-cos`.
   */
  reportCosSeat(ok: boolean, reason?: string): CosStandbyClientState {
    this.cosSeatOk = ok;
    if (!ok && reason?.trim()) this.cosFailReason = reason.trim().slice(0, 180);
    if (ok) this.cosFailReason = 'health_check_failed';
    return this.tickCosStandby();
  }

  /**
   * Heartbeat or fail the primary against the hierarchy standby supervisor.
   * Call from the 1s server ticker (and seat reports) — not from every status poll.
   */
  tickCosStandby(): CosStandbyClientState {
    const present = Boolean(this.pool.cos());
    const healthy = present && this.cosSeatOk;
    const reason = present ? this.cosFailReason : 'cos_missing';
    const snap = getHierarchyFacade().standby.notePrimaryHealth(healthy, reason);
    return cosStandbyClientState(snap);
  }

  /**
   * Fire at most one due role patrol per server tick (dodat mode only).
   * Idle agents only; probe lines go to the Wisp tab as soft self-whispers
   * (not the company channel). Off findings enqueue a tracked task for the
   * right specialty (Watch / Quality / coder / …) via CoS-style dispatch —
   * those escalations still announce on the company channel.
   * Critical findings that cannot be dispatched escalate to Matthew (channel + optional Slack).
   */
  tickDodatPatrol(): void {
    if (!dodatPatrolEnabled(this.workMode) || this.patrolBusy) return;
    this.patrolBusy = true;
    void this.dodatPatrol
      .tick({
        workMode: this.workMode,
        getAgent: (id) => this.pool.get(id),
        postAside: (agentId, text) => {
          this.chat.postSelfAside(agentId, text, { tags: ['self', 'patrol'] });
        },
        escalate: async (finding, fromAgentId) => {
          try {
            const enqueued = await this.enqueueTask(finding.task, {
              specialty: finding.specialty,
              fromCos: true,
            });
            this.chat.announcePatrolEscalation({
              fromAgentId,
              findingSummary: finding.summary,
              severity: finding.severity,
              agentId: enqueued.agentId,
              agentName: enqueued.agentName,
              taskId: enqueued.id,
              taskPreview: finding.task,
            });
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            if (finding.severity === 'critical') {
              await escalateToFounder(
                escalationFromPatrolDeadEnd({
                  summary: finding.summary,
                  taskPreview: finding.task,
                  specialty: finding.specialty,
                  reason,
                }),
                {
                  announce: (esc, slackArmed) => this.chat.announceFounderEscalation(esc, slackArmed),
                },
              );
            }
          }
        },
      })
      .catch(() => {
        /* ignore probe / network errors — next interval retries */
      })
      .finally(() => {
        this.patrolBusy = false;
      });
  }

  /**
   * When Watch Officer health says staff cannot clear the office, CoS escalates to Matthew.
   * Called from the 1s server tick; Slack only if webhook env is set.
   */
  tickFounderHealthEscalation(now = Date.now()): void {
    if (now - this.lastFounderHealthEscalationAt < 30_000) return;
    const metrics = computeOfficeHealth({
      pool: this.pool,
      tasks: [...this.tasks.values()].map((t) => ({ phase: t.phase })),
      dodatProbe: getLastDodatProbe(),
    });
    const alert = buildWatchOfficerAlert(metrics, 'workload');
    if (!alert || alert.cosAction !== 'escalate_founder') return;
    this.lastFounderHealthEscalationAt = now;
    void escalateToFounder(escalationFromWatchAlert(alert), {
      announce: (esc, slackArmed) => this.chat.announceFounderEscalation(esc, slackArmed),
    });
  }

  /** Whether Matthew Slack pings are armed (env webhook present). */
  founderSlackArmed(): boolean {
    return isFounderSlackConfigured();
  }

  private isCosSeat(agent: PoolAgent): boolean {
    return agent.id === COS_PRIMARY_ID || agent.specialty === 'cos';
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

    const preferred = opts.specialty
      ? (opts.specialty as ReturnType<typeof inferSpecialty>)
      : inferSpecialty(trimmed);

    // One-way hierarchy: C-suite / CoS officers only when Chief of Staff delegates (`fromCos`).
    if ((isCsuiteSpecialty(preferred) || preferred === 'ethics' || preferred === 'sentinel' || preferred === 'quality') && !opts.fromCos) {
      throw new Error('C-suite and CoS officers only accept work from the Chief of Staff');
    }

    if (!this.pool.hasIdle({ fromCos: Boolean(opts.fromCos), forSpecialty: preferred })) {
      throw new Error('all pool agents are busy');
    }

    const det = await this.refreshDetect();
    if (!det.ok || !det.baseUrl) {
      const reason = det.error || 'Ollama not available';
      this.reportCosSeat(false, reason);
      throw new Error(reason);
    }

    const requested = opts.model?.trim();
    const model =
      (requested && det.chatModels.includes(requested) && requested) ||
      (requested && det.models.includes(requested) && requested) ||
      det.model;
    if (!model) {
      const reason = det.error || 'Ollama / Qwen model not available';
      this.reportCosSeat(false, reason);
      throw new Error(reason);
    }
    // CoS successfully reached the runtime — restore the primary if a standby was up.
    this.reportCosSeat(true);
    if (requested && model !== requested) {
      throw new Error(`Unknown model "${requested}". Available: ${det.chatModels.join(', ') || '(none)'}`);
    }

    const id = `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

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
    const dodat = this.workMode === 'dodat';
    const workspaceRoot = dodat
      ? path.join(resolveRepoRoot(), '.dodat-scratch')
      : this.workspaceRoot;
    const cosSeat = this.isCosSeat(agent);
    if (!workspaceRoot) {
      rec.phase = 'error';
      rec.error = 'no workspace locked';
      rec.finishedAt = Date.now();
      this.last = rec;
      this.pool.release(agent.id, false);
      this.ceoDirect(task, 'error');
      if (cosSeat) this.reportCosSeat(false, rec.error);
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
        projectName: dodat ? 'dodat.ai' : 'workspace',
        agentName: agent.name,
        agentRole: agent.roleLabel,
        sessionId: agent.id,
        depth: 0,
        workMode: this.workMode,
        drainSoftWhispers: () => {
          const soft = this.whispers.drainSoft(agent.id);
          const softCtx = this.whispers.formatSoftContext(soft);
          const channelCtx = this.chat.drainChannelNotices(agent.id);
          if (softCtx && channelCtx) return `${softCtx}\n\n${channelCtx}`;
          return softCtx || channelCtx || null;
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
              projectName: dodat ? 'dodat.ai' : 'workspace',
              onProgress: (event, detail) => this.appendProgress(rec, event, detail),
              drainSoftWhispers: (agentId) => {
                const soft = this.whispers.drainSoft(agentId);
                const softCtx = this.whispers.formatSoftContext(soft);
                const channelCtx = this.chat.drainChannelNotices(agentId);
                if (softCtx && channelCtx) return `${softCtx}\n\n${channelCtx}`;
                return softCtx || channelCtx || null;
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
      if (cosSeat) this.reportCosSeat(Boolean(result.ok), result.error);
    } catch (err) {
      rec.phase = 'error';
      rec.error = err instanceof Error ? err.message : String(err);
      rec.finishedAt = Date.now();
      this.last = rec;
      this.appendProgress(rec, 'error', rec.error);
      this.pool.release(agent.id, false);
      this.ceoDirect(task, 'error');
      if (cosSeat) this.reportCosSeat(false, rec.error);
    } finally {
      if (this.activeTaskId === id) this.activeTaskId = null;
    }
  }
}
