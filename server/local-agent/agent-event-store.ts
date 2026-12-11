/**
 * Queryable whisper + patrol probe store.
 *
 * Disk format: append-only JSONL (one AgentEvent per line) — mirrors
 * `company-channel-log.ts`. Path: locked workspace root, else `<repo>/logs/`.
 *
 * Why JSONL (not node:sqlite): no sqlite dep in package.json; same proven
 * pattern as company-channel.jsonl on Windows; office-scale volumes are fine
 * with Maps rebuilt on load. Never truncates the log.
 *
 * UI contract (3D badges / right panel / whisper tab):
 *   - `queryAgentEvents({ agentId?, type?, since?, until?, limit?, offset? })`
 *     → events sorted by ts desc
 *   - `badgeCounts({ since?, types? })` → `{ [agentId]: count }`
 *   - `agentsWithRecent({ since, types? })` → agentId[]
 *   - HTTP: GET /api/local-agent/events , GET /api/local-agent/events/badges
 *   - Whisper tab: GET /api/local-agent/whispers reads type whisper|banter via store
 * Parallel agents may call `appendAgentEvent(...)` directly.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaultRepoRoot, resolveChannelLogDir } from './company-channel-log.ts';

export const AGENT_EVENTS_FILENAME = 'agent-events.jsonl';

/** Event kinds persisted in the store. */
export type AgentEventType = 'whisper' | 'probe' | 'banter';

/** Finding metadata attached to probe events. */
export interface ProbeFindingMeta {
  url: string;
  status?: number;
  ok: boolean;
  focus?: string;
  specialty?: string;
  severity?: 'warn' | 'critical' | null;
  code?: string;
  title?: string;
  /** Compact vitals line for badges / panel. */
  vitalsSummary?: string;
  escalated?: boolean;
  error?: string;
}

/**
 * One persisted agent event (disk + memory).
 * `agentId` is the primary actor (whisper fromId, or probing agent).
 */
export interface AgentEvent {
  id: string;
  agentId: string;
  ts: number;
  iso: string;
  type: AgentEventType;
  text: string;
  /** Directed / self whisper fields */
  fromId?: string;
  toId?: string;
  mode?: 'soft' | 'blocking';
  emote?: string | null;
  tags?: string[];
  /** Probe finding payload */
  finding?: ProbeFindingMeta;
}

export interface AppendAgentEventInput {
  type: AgentEventType;
  agentId: string;
  text: string;
  id?: string;
  ts?: number;
  fromId?: string;
  toId?: string;
  mode?: 'soft' | 'blocking';
  emote?: string | null;
  tags?: string[];
  finding?: ProbeFindingMeta;
}

export interface AgentEventQuery {
  agentId?: string;
  /** Single type or list (OR). */
  type?: AgentEventType | AgentEventType[];
  since?: number;
  until?: number;
  limit?: number;
  offset?: number;
  /** Default desc (newest first). */
  order?: 'asc' | 'desc';
}

export interface BadgeCountsOpts {
  since?: number;
  types?: AgentEventType[];
}

export function resolveAgentEventsPath(
  workspaceRoot: string | null,
  repoRoot = defaultRepoRoot(),
): string {
  return path.join(resolveChannelLogDir(workspaceRoot, repoRoot), AGENT_EVENTS_FILENAME);
}

function newEventId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeTypes(type?: AgentEventType | AgentEventType[]): AgentEventType[] | null {
  if (type == null) return null;
  return Array.isArray(type) ? type : [type];
}

function matchesQuery(ev: AgentEvent, q: AgentEventQuery, types: AgentEventType[] | null): boolean {
  if (q.agentId && ev.agentId !== q.agentId && ev.fromId !== q.agentId && ev.toId !== q.agentId) {
    return false;
  }
  if (types && !types.includes(ev.type)) return false;
  if (q.since != null && ev.ts < q.since) return false;
  if (q.until != null && ev.ts > q.until) return false;
  return true;
}

export class AgentEventStore {
  private events: AgentEvent[] = [];
  /** agentId → event indices (ascending ts order). */
  private byAgent = new Map<string, number[]>();
  /** type → event indices. */
  private byType = new Map<AgentEventType, number[]>();
  private filePath: string;
  private writeChain: Promise<void> = Promise.resolve();
  /** Path last successfully loaded from (null = never loaded). */
  private loadedPath: string | null = null;
  /** When true, skip disk I/O (unit tests). */
  private readonly memoryOnly: boolean;
  /** In-flight load (serialized). */
  private loadGate: Promise<void> = Promise.resolve();
  private loading = false;
  /**
   * Appends that arrived while load() was clearing/reading disk.
   * Re-applied after load so early writers are not lost and do not
   * falsely mark the store as loaded before disk history is in memory.
   */
  private pendingAppends: AgentEvent[] = [];

  constructor(
    workspaceRoot: string | null = null,
    private repoRoot = defaultRepoRoot(),
    opts: { memoryOnly?: boolean } = {},
  ) {
    this.memoryOnly = opts.memoryOnly === true;
    this.filePath = this.memoryOnly
      ? path.join(os.tmpdir(), 'agent-events-memory.jsonl')
      : resolveAgentEventsPath(workspaceRoot, repoRoot);
    if (this.memoryOnly) this.loadedPath = this.filePath;
  }

  /** Current JSONL path (for tests / diagnostics). */
  get path(): string {
    return this.filePath;
  }

  get size(): number {
    return this.events.length;
  }

  get isLoaded(): boolean {
    return this.loadedPath === this.filePath && !this.loading;
  }

  /** Await the current (or last) load before depending on query/append indexes. */
  async whenReady(): Promise<void> {
    await this.loadGate;
  }

  /** Switch workspace/repo roots and clear in-memory state (caller should load()). */
  setRoots(workspaceRoot: string | null, repoRoot = this.repoRoot): void {
    this.repoRoot = repoRoot;
    this.filePath = this.memoryOnly
      ? this.filePath
      : resolveAgentEventsPath(workspaceRoot, repoRoot);
    this.clearMemory();
    this.pendingAppends = [];
    this.loadedPath = this.memoryOnly ? this.filePath : null;
  }

  clearMemory(): void {
    this.events = [];
    this.byAgent.clear();
    this.byType.clear();
  }

  /**
   * Rebuild indexes from disk. Missing file → empty store.
   * Never truncates or rewrites the JSONL.
   * Serializes with prior loads; buffers concurrent appends until done.
   */
  async load(): Promise<{ path: string; count: number }> {
    let result: { path: string; count: number } = { path: this.filePath, count: 0 };
    const run = async () => {
      this.loading = true;
      this.loadedPath = null;
      this.clearMemory();
      let ok = false;
      try {
        if (this.memoryOnly) {
          ok = true;
          return;
        }
        let raw = '';
        try {
          raw = await fs.readFile(this.filePath, 'utf8');
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === 'ENOENT') {
            ok = true;
            return;
          }
          throw err;
        }
        for (const line of raw.split('\n')) {
          const t = line.trim();
          if (!t) continue;
          try {
            const ev = JSON.parse(t) as AgentEvent;
            if (!ev?.id || !ev.agentId || typeof ev.ts !== 'number' || !ev.type) continue;
            this.indexInMemory(ev);
          } catch {
            /* skip corrupt line */
          }
        }
        ok = true;
      } finally {
        // Re-apply appends that raced the disk read (skip ids already on disk).
        const pending = this.pendingAppends.splice(0);
        if (ok) {
          const seen = new Set(this.events.map((e) => e.id));
          for (const ev of pending) {
            if (seen.has(ev.id)) continue;
            this.indexInMemory(ev);
            this.enqueueWrite(ev);
            seen.add(ev.id);
          }
          this.loadedPath = this.filePath;
        } else {
          // Keep pending for a successful retry.
          this.pendingAppends = pending;
        }
        this.loading = false;
        result = { path: this.filePath, count: this.events.length };
      }
    };
    this.loadGate = this.loadGate.then(run, run);
    await this.loadGate;
    return result;
  }

  /** Persist + index. Sync for callers; disk write is chained async. */
  append(input: AppendAgentEventInput): AgentEvent {
    const ts = input.ts ?? Date.now();
    const event: AgentEvent = {
      id: input.id ?? newEventId(input.type === 'probe' ? 'prb' : 'evt'),
      agentId: input.agentId,
      ts,
      iso: new Date(ts).toISOString(),
      type: input.type,
      text: input.text,
      fromId: input.fromId,
      toId: input.toId,
      mode: input.mode,
      emote: input.emote ?? null,
      tags: input.tags ? [...input.tags] : undefined,
      finding: input.finding ? { ...input.finding } : undefined,
    };
    // During load, do not mark loaded or mutate indexes that load() is rebuilding.
    if (this.loading || (!this.memoryOnly && this.loadedPath !== this.filePath)) {
      this.pendingAppends.push(event);
      return event;
    }
    this.indexInMemory(event);
    this.enqueueWrite(event);
    return event;
  }

  /**
   * Filter + sort. Default: newest first.
   * Uses type/agent indexes when provided to avoid full scans on large logs.
   */
  query(q: AgentEventQuery = {}): AgentEvent[] {
    const types = normalizeTypes(q.type);
    const limit = q.limit != null && q.limit > 0 ? q.limit : 100;
    const offset = q.offset != null && q.offset > 0 ? q.offset : 0;
    const order = q.order ?? 'desc';

    let candidates: AgentEvent[];
    if (q.agentId && this.byAgent.has(q.agentId)) {
      const idxs = this.byAgent.get(q.agentId)!;
      candidates = idxs.map((i) => this.events[i]!);
    } else if (types && types.length === 1 && this.byType.has(types[0]!)) {
      const idxs = this.byType.get(types[0]!)!;
      candidates = idxs.map((i) => this.events[i]!);
    } else if (types && types.length > 1) {
      const seen = new Set<number>();
      const out: AgentEvent[] = [];
      for (const t of types) {
        for (const i of this.byType.get(t) ?? []) {
          if (seen.has(i)) continue;
          seen.add(i);
          out.push(this.events[i]!);
        }
      }
      candidates = out;
    } else {
      candidates = this.events.slice();
    }

    const filtered = candidates.filter((ev) => matchesQuery(ev, q, types));
    filtered.sort((a, b) => (order === 'asc' ? a.ts - b.ts : b.ts - a.ts));
    return filtered.slice(offset, offset + limit);
  }

  /** Recent event counts per agentId (primary actor) for 3D head badges. */
  badgeCounts(opts: BadgeCountsOpts = {}): Record<string, number> {
    const since = opts.since ?? Date.now() - 15 * 60_000;
    const types = opts.types ?? (['whisper', 'probe', 'banter'] as AgentEventType[]);
    const typeSet = new Set(types);
    const counts: Record<string, number> = {};
    for (const ev of this.events) {
      if (ev.ts < since) continue;
      if (!typeSet.has(ev.type)) continue;
      counts[ev.agentId] = (counts[ev.agentId] ?? 0) + 1;
    }
    return counts;
  }

  /** Agents with at least one matching recent event. */
  agentsWithRecent(opts: { since: number; types?: AgentEventType[] }): string[] {
    const counts = this.badgeCounts({ since: opts.since, types: opts.types });
    return Object.keys(counts).sort();
  }

  /** Newest probe event (optionally for one agent). */
  getLatestProbe(agentId?: string): AgentEvent | null {
    const list = this.query({
      type: 'probe',
      agentId,
      limit: 1,
      order: 'desc',
    });
    return list[0] ?? null;
  }

  private indexInMemory(ev: AgentEvent): void {
    const idx = this.events.length;
    this.events.push(ev);

    const add = (map: Map<string, number[]>, key: string) => {
      let arr = map.get(key);
      if (!arr) {
        arr = [];
        map.set(key, arr);
      }
      arr.push(idx);
    };

    add(this.byAgent, ev.agentId);
    if (ev.fromId && ev.fromId !== ev.agentId) add(this.byAgent, ev.fromId);
    if (ev.toId && ev.toId !== ev.agentId && ev.toId !== ev.fromId) add(this.byAgent, ev.toId);

    let typeArr = this.byType.get(ev.type);
    if (!typeArr) {
      typeArr = [];
      this.byType.set(ev.type, typeArr);
    }
    typeArr.push(idx);
  }

  private enqueueWrite(event: AgentEvent): void {
    if (this.memoryOnly) return;
    const file = this.filePath;
    const line = `${JSON.stringify(event)}\n`;
    this.writeChain = this.writeChain
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.appendFile(file, line, 'utf8');
      })
      .catch(() => {
        /* disk errors must not break chat / patrol loops */
      });
  }

  /** Await pending disk writes (tests). */
  async flush(): Promise<void> {
    await this.writeChain;
  }
}

/** Process singleton — wired by runner / app on boot. */
let singleton: AgentEventStore | null = null;

export function getAgentEventStore(): AgentEventStore {
  if (!singleton) singleton = new AgentEventStore(null);
  return singleton;
}

/** Replace singleton (tests). */
export function setAgentEventStore(store: AgentEventStore | null): void {
  singleton = store;
}

/** Fresh in-memory store for unit tests (no disk I/O). */
export function createMemoryAgentEventStore(): AgentEventStore {
  return new AgentEventStore(null, defaultRepoRoot(), { memoryOnly: true });
}

export function appendAgentEvent(input: AppendAgentEventInput): AgentEvent {
  return getAgentEventStore().append(input);
}

export function queryAgentEvents(q?: AgentEventQuery): AgentEvent[] {
  return getAgentEventStore().query(q);
}

export function badgeCounts(opts?: BadgeCountsOpts): Record<string, number> {
  return getAgentEventStore().badgeCounts(opts);
}

export function agentsWithRecent(opts: { since: number; types?: AgentEventType[] }): string[] {
  return getAgentEventStore().agentsWithRecent(opts);
}

/** In-flight module load so runner/app can await one shared gate. */
let sharedLoad: Promise<AgentEventStore> | null = null;

/** Ensure store points at the right roots and is loaded from disk. */
export async function loadAgentEventStore(
  workspaceRoot: string | null,
  repoRoot = defaultRepoRoot(),
): Promise<AgentEventStore> {
  const run = async (): Promise<AgentEventStore> => {
    const store = getAgentEventStore();
    const nextPath = resolveAgentEventsPath(workspaceRoot, repoRoot);
    if (store.path !== nextPath) {
      store.setRoots(workspaceRoot, repoRoot);
    }
    if (!store.isLoaded) {
      await store.load();
    } else {
      await store.whenReady();
    }
    return store;
  };
  sharedLoad = sharedLoad ? sharedLoad.then(run, run) : run();
  try {
    return await sharedLoad;
  } finally {
    // Clear only if we are the last scheduled load (no chain waiters left).
    // Keep the settled promise until the next call starts a new one.
  }
}

/** Await the latest loadAgentEventStore call (no-op if never started). */
export async function whenAgentEventStoreReady(): Promise<AgentEventStore> {
  if (sharedLoad) return sharedLoad;
  return loadAgentEventStore(null);
}
