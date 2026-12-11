/**
 * Single shared poller for `/api/local-agent/status`.
 * OfficeChat / AgentRoster / TaskIntake subscribe instead of each owning an interval.
 *
 * Also owns the one-shot loopback session handshake (`POST /api/local-agent/session`)
 * so SPA mutating POSTs get the HttpOnly cookie before they fire.
 */
import { useEffect, useRef, useState } from 'react';

export const LOCAL_AGENT_STATUS_INTERVAL_MS = 2000;

export interface LocalAgentStatusPoolMember {
  id: string;
  name: string;
  specialty: string;
  roleLabel: string;
  status: string;
  face?: string;
  currentTaskId?: string | null;
}

export interface LocalAgentStatusTaskProgress {
  ts: number;
  event: string;
  detail?: string;
}

export interface LocalAgentStatusTask {
  id?: string;
  phase?: string;
  error?: string;
  agentId?: string;
  agentName?: string;
  progress?: LocalAgentStatusTaskProgress[];
  result?: { summary?: string; ok?: boolean };
}

export interface LocalAgentStatusPayload {
  busy?: boolean;
  workspace?: string | null;
  workMode?: 'repo' | 'dodat';
  activeTaskId?: string | null;
  tasks?: Record<string, LocalAgentStatusTask>;
  pool?: LocalAgentStatusPoolMember[];
  cosStandby?: unknown;
  /** True when agent-events.jsonl is indexed (ops). */
  eventStoreLoaded?: boolean;
  /** Dodat patrol next-due map from the scheduler. */
  patrol?: { nextDueByAgent?: Record<string, number> };
  /** Active named office realm (WoW-style continuity). */
  realm?: { id: string; name: string; createdAt?: number; lastOpenedAt?: number } | null;
  /** Stored boot preference: `default` = Mission Control; `dodat` = Dodat brand. */
  bootPreference?: 'default' | 'dodat';
  ollama?: {
    ok?: boolean;
    model?: string | null;
    chatModels?: string[];
    chatModelDetails?: Array<{
      name: string;
      label?: string;
      sizeBytes?: number | null;
      contextLength?: number | null;
      parameterSize?: string | null;
    }>;
    models?: string[];
    error?: string;
  };
  runtimes?: {
    ollama?: { available?: boolean; note?: string };
    lookatmyquant?: { available?: boolean; note?: string };
  };
  last?: LocalAgentStatusTask;
}

export type LocalAgentStatusListener = (status: LocalAgentStatusPayload | null) => void;

let latest: LocalAgentStatusPayload | null = null;
let inflight = false;
let intervalId: number | null = null;
let visibilityBound = false;
const listeners = new Set<LocalAgentStatusListener>();
/** In-flight / completed handshake — null until first ensureLocalAgentSession call. */
let sessionPromise: Promise<boolean> | null = null;

/**
 * Loopback-only session bootstrap. Issues HttpOnly `agent_office_token` cookie.
 * Idempotent: one POST per page load. Call before mutating local-agent POSTs.
 */
export function ensureLocalAgentSession(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (!sessionPromise) {
    sessionPromise = (async () => {
      try {
        const r = await fetch('/api/local-agent/session', {
          method: 'POST',
          credentials: 'same-origin',
        });
        return r.ok;
      } catch {
        sessionPromise = null;
        return false;
      }
    })();
  }
  return sessionPromise;
}

/** Fingerprint pool membership + busy/idle + per-agent task phase (roster). */
export function rosterStatusFingerprint(
  pool: LocalAgentStatusPoolMember[] | undefined,
  tasks: Record<string, LocalAgentStatusTask> | undefined,
): string {
  const phaseByAgent: string[] = [];
  for (const task of Object.values(tasks ?? {})) {
    if (task.agentId && task.phase) phaseByAgent.push(`${task.agentId}:${task.phase}`);
  }
  phaseByAgent.sort();
  const poolPart = (pool ?? []).map((m) => `${m.id}:${m.status}:${m.face ?? ''}`).join(',');
  return `${poolPart}|${phaseByAgent.join(',')}`;
}

/** Structural + live-progress fingerprint for OfficeChat / TaskIntake. */
export function officeChatStatusFingerprint(body: LocalAgentStatusPayload): string {
  const active = body.activeTaskId ? body.tasks?.[body.activeTaskId] : undefined;
  const live =
    active ||
    (body.busy && body.tasks ? Object.values(body.tasks)[0] : undefined) ||
    body.last;
  const progress = live?.progress ?? [];
  const lastProg = progress.length ? progress[progress.length - 1] : undefined;
  const poolPart = body.pool?.map((p) => `${p.id}:${p.status}`).join(',') ?? '';
  return [
    body.workspace ?? '',
    body.workMode ?? '',
    body.activeTaskId ?? '',
    body.busy ? 1 : 0,
    body.last?.phase ?? '',
    body.last?.id ?? '',
    progress.length,
    lastProg ? `${lastProg.ts}:${lastProg.event}` : '',
    poolPart,
  ].join('|');
}

export function getLocalAgentStatus(): LocalAgentStatusPayload | null {
  return latest;
}

function notify(): void {
  for (const listener of listeners) listener(latest);
}

async function pollOnce(): Promise<void> {
  if (typeof document !== 'undefined' && document.hidden) return;
  if (inflight) return;
  inflight = true;
  try {
    await ensureLocalAgentSession();
    const r = await fetch('/api/local-agent/status', { credentials: 'same-origin' });
    if (!r.ok) return;
    latest = (await r.json()) as LocalAgentStatusPayload;
    notify();
  } catch {
    /* offline — keep last good snapshot */
  } finally {
    inflight = false;
  }
}

function onVisibility(): void {
  if (typeof document !== 'undefined' && !document.hidden) void pollOnce();
}

function ensurePolling(): void {
  if (typeof window === 'undefined') return;
  if (intervalId == null) {
    void pollOnce();
    intervalId = window.setInterval(() => void pollOnce(), LOCAL_AGENT_STATUS_INTERVAL_MS);
  }
  if (!visibilityBound && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
    visibilityBound = true;
  }
}

function maybeStopPolling(): void {
  if (listeners.size > 0) return;
  if (intervalId != null) {
    window.clearInterval(intervalId);
    intervalId = null;
  }
  if (visibilityBound && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibility);
    visibilityBound = false;
  }
}

/** Subscribe to the shared status snapshot. Starts the ~2s poller while anyone listens. */
export function subscribeLocalAgentStatus(listener: LocalAgentStatusListener): () => void {
  listeners.add(listener);
  if (latest) listener(latest);
  ensurePolling();
  return () => {
    listeners.delete(listener);
    maybeStopPolling();
  };
}

/** Force a status refresh (e.g. after enqueue). No-op when nothing is subscribed. */
export function refreshLocalAgentStatus(): Promise<void> {
  ensurePolling();
  return pollOnce();
}

/**
 * React hook over the shared poller. Optionally gate setState with a fingerprint
 * so unchanged payloads do not re-render (AgentRoster / OfficeChat).
 */
export function useLocalAgentStatus(
  fingerprint: (status: LocalAgentStatusPayload) => string = officeChatStatusFingerprint,
): LocalAgentStatusPayload | null {
  const [status, setStatus] = useState<LocalAgentStatusPayload | null>(() => getLocalAgentStatus());
  const fpRef = useRef(status ? fingerprint(status) : '');

  useEffect(() => {
    return subscribeLocalAgentStatus((next) => {
      if (!next) {
        setStatus(null);
        fpRef.current = '';
        return;
      }
      const fp = fingerprint(next);
      if (fp === fpRef.current) return;
      fpRef.current = fp;
      setStatus(next);
    });
  }, [fingerprint]);

  return status;
}

/** Test / HMR helper — clears poller state without touching the network. */
export function __resetLocalAgentStatusForTests(): void {
  latest = null;
  inflight = false;
  sessionPromise = null;
  listeners.clear();
  maybeStopPolling();
}
