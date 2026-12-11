/**
 * Bottom-left WoW-style company channel — absorbs former TaskIntake features:
 * model pick, progress, run-after-typing, Ollama badge, preferred model.
 * Live crew roster lives in AgentRoster (separate collapsible panel).
 * Messages go to Chief of Staff; workspace lock + task routing happen server-side.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useT } from '../i18n/index.ts';
import { useOfficeStore, type SessionWhisper } from '../state/store.ts';
import {
  ensureLocalAgentSession,
  officeChatStatusFingerprint,
  refreshLocalAgentStatus,
  subscribeLocalAgentStatus,
  type LocalAgentStatusPayload,
} from './localAgentStatus.ts';
import { cx } from './ui.tsx';

interface ChatModelDetail {
  name: string;
  label?: string;
  sizeBytes?: number | null;
  contextLength?: number | null;
  parameterSize?: string | null;
}

interface TaskProgressEntry {
  ts: number;
  event: string;
  detail?: string;
}

interface TaskStatusRecord {
  id?: string;
  phase?: string;
  error?: string;
  agentId?: string;
  agentName?: string;
  progress?: TaskProgressEntry[];
  result?: { summary?: string; ok?: boolean };
}

interface PoolMember {
  id: string;
  name: string;
  specialty: string;
  roleLabel: string;
  status: string;
}

type CosStandbyPhase = 'steady' | 'failing' | 'promoting' | 'active_standby' | 'recovering';

const COS_STANDBY_PHASES = new Set<CosStandbyPhase>([
  'steady',
  'failing',
  'promoting',
  'active_standby',
  'recovering',
]);

type CosStandbyMode = 'visual' | 'protected' | 'failover';

interface CosStandbyStatus {
  phase: CosStandbyPhase;
  activeId: string;
  teleportT: Record<string, number>;
  mode?: CosStandbyMode;
}

function readCosStandbyMode(raw: unknown): CosStandbyMode {
  if (raw === 'visual' || raw === 'protected' || raw === 'failover') return raw;
  return 'protected';
}

function readCosStandby(raw: unknown): CosStandbyStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const phase = o.phase;
  const activeId = o.activeId;
  if (typeof phase !== 'string' || !COS_STANDBY_PHASES.has(phase as CosStandbyPhase)) return null;
  if (typeof activeId !== 'string' || !activeId) return null;
  const teleportT: Record<string, number> = {};
  if (o.teleportT && typeof o.teleportT === 'object') {
    for (const [k, v] of Object.entries(o.teleportT as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) teleportT[k] = v;
    }
  }
  return { phase: phase as CosStandbyPhase, activeId, teleportT, mode: readCosStandbyMode(o.mode) };
}

function sameCosStandby(
  prev: { phase: string; activeId: string; teleportT: Record<string, number>; mode?: string } | null,
  next: CosStandbyStatus,
): boolean {
  if (!prev || prev.phase !== next.phase || prev.activeId !== next.activeId) return false;
  if ((prev.mode ?? 'protected') !== (next.mode ?? 'protected')) return false;
  const prevKeys = Object.keys(prev.teleportT);
  const nextKeys = Object.keys(next.teleportT);
  if (prevKeys.length !== nextKeys.length) return false;
  return nextKeys.every((k) => prev.teleportT[k] === next.teleportT[k]);
}

interface AgentStatus {
  busy?: boolean;
  workspace?: string | null;
  workMode?: 'repo' | 'dodat';
  activeTaskId?: string | null;
  tasks?: Record<string, TaskStatusRecord>;
  pool?: PoolMember[];
  /** Hot-standby closet: phase, active replica, teleport weights. */
  cosStandby?: unknown;
  ollama?: {
    ok?: boolean;
    model?: string | null;
    chatModels?: string[];
    chatModelDetails?: ChatModelDetail[];
    models?: string[];
    error?: string;
  };
  runtimes?: {
    ollama?: { available?: boolean; note?: string };
    lookatmyquant?: { available?: boolean; note?: string };
  };
  last?: TaskStatusRecord;
}

interface ChatMessage {
  id: string;
  ts: number;
  kind: string;
  channel?: string;
  tags?: string[];
  from: string;
  fromId: string;
  text: string;
  face: string;
  color: string;
  /** Per-message speaker-chosen face emote (chat + 3D float). */
  emote?: string;
  /** Relay source when author did not type directly (e.g. grok-build). */
  relayVia?: string;
  relayLabel?: string;
  assignTo?: string;
}

interface HistoryRecord {
  id: string;
  ts: number;
  iso: string;
  kind: string;
  tags?: string[];
  author: { id: string; name: string };
  relay: { via: string; label: string } | null;
  text: string;
  emote: string | null;
  face: string;
  color: string;
}

interface OfficeChatProps {
  className?: string;
}

const PREFERRED_KEY = 'dodat-preferred-ollama-model';
const COLLAPSED_KEY = 'dodat-company-chat-collapsed';
const COLLAPSED_KEY_LEGACY = 'dodat-cocompany-chat-collapsed';

function readCollapsed(): boolean {
  try {
    // Default collapsed on first visit — only expand when user explicitly chose '0'.
    const v = localStorage.getItem(COLLAPSED_KEY) ?? localStorage.getItem(COLLAPSED_KEY_LEGACY);
    return v !== '0';
  } catch {
    return true;
  }
}

function writeCollapsed(collapsed: boolean) {
  try {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    /* ignore */
  }
}

function readHmrDraft(): { task?: string; model?: string } {
  try {
    const raw = sessionStorage.getItem('dodat-hmr-draft');
    if (!raw) return {};
    return JSON.parse(raw) as { task?: string; model?: string };
  } catch {
    return {};
  }
}

function readPreferredModel(): string {
  try {
    return localStorage.getItem(PREFERRED_KEY) || '';
  } catch {
    return '';
  }
}

function writePreferredModel(name: string) {
  try {
    if (name) localStorage.setItem(PREFERRED_KEY, name);
  } catch {
    /* ignore */
  }
}

function agentKeyFor(fromId: string): string {
  if (fromId === 'matthew') return 'ollama:pool-ceo';
  if (fromId.startsWith('pool-')) return `ollama:${fromId}`;
  return `ollama:${fromId}`;
}

function formatChatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

/** WoW-style name mentions — longest names first. */
const MENTION_TARGETS: ReadonlyArray<{ id: string; name: string; color: string }> = [
  { id: 'pool-ceo', name: 'Founder & CEO', color: '#E8C547' },
  { id: 'pool-cos', name: 'Chief of Staff', color: '#A78BFA' },
  { id: 'matthew', name: 'Matthew', color: '#E8C547' },
  { id: 'pool-reviewer', name: 'Reviewer', color: '#7FB8FF' },
  { id: 'pool-watcher', name: 'Watcher', color: '#FFB36B' },
  { id: 'pool-coder', name: 'Coder', color: '#6EE7D8' },
  { id: 'pool-chro', name: 'Chief Human Resources Officer', color: '#FBBF24' },
  { id: 'pool-cmo', name: 'Chief Marketing Officer', color: '#F472B6' },
  { id: 'pool-cio', name: 'Chief Information Officer', color: '#C084FC' },
  { id: 'pool-cto', name: 'Chief Technology Officer', color: '#38BDF8' },
  { id: 'pool-coo', name: 'Chief Operating Officer', color: '#FB923C' },
  { id: 'pool-cfo', name: 'Chief Financial Officer', color: '#34D399' },
].sort((a, b) => b.name.length - a.name.length);

/** Self-aside: agent talking to themselves, not a directed whisper. */
export function isSelfAside(m: { kind?: string; tags?: string[] }): boolean {
  return m.kind === 'aside' || Boolean(m.tags?.includes('aside'));
}

/**
 * Soft self-talk that belongs in whispers / Hist, not the live company list.
 * Defense-in-depth: server may already route asides to whispers; hide if they leak.
 * Patrol vitals stay visible (styled distinctly); ordinary banter stays on-channel.
 */
export function isLiveFeedHidden(m: { kind?: string; tags?: string[] }): boolean {
  return isSelfAside(m);
}

/** Patrol probe / escalation vitals — keep visible, never mute like fluff. */
export function isPatrolVital(m: { tags?: string[] }): boolean {
  return Boolean(m.tags?.includes('patrol'));
}

export type ProgressRole = 'parent' | 'delegate' | 'child';

export interface ProgressDisplayLine {
  entry: TaskProgressEntry;
  role: ProgressRole;
  childLabel?: string;
  active: boolean;
  done: boolean;
}

/** Extract child agent name from delegate.* detail (`Parent → Child …`). */
export function parseDelegateChildLabel(detail?: string): string | undefined {
  if (!detail) return undefined;
  const m = detail.match(/→\s*([^(]+?)(?:\s*\(|\s+task=|$)/);
  const name = m?.[1]?.trim();
  return name || undefined;
}

/**
 * Annotate flat `TaskRecord.progress` with parent vs child roles.
 * Nested work is not a separate TaskRecord tree — child loops pipe into the parent
 * progress array via shared `onProgress`, delimited by `delegate.pool` / `delegate.ephemeral`
 * and closed by `tool.ok|tool.err` on `delegate_task`.
 */
export function annotateProgressLines(entries: TaskProgressEntry[]): ProgressDisplayLine[] {
  let inChild = false;
  let childLabel: string | undefined;
  const out: ProgressDisplayLine[] = [];
  for (const entry of entries) {
    const ev = entry.event;
    if (ev === 'delegate.pool' || ev === 'delegate.ephemeral') {
      inChild = true;
      childLabel = parseDelegateChildLabel(entry.detail);
      out.push({ entry, role: 'delegate', childLabel, active: false, done: false });
      continue;
    }
    if (ev === 'loop.start') {
      const depthMatch = entry.detail?.match(/depth=(\d+)/);
      const depth = depthMatch ? Number(depthMatch[1]) : 0;
      inChild = depth > 0;
      if (!inChild) childLabel = undefined;
      out.push({
        entry,
        role: inChild ? 'child' : 'parent',
        childLabel: inChild ? childLabel : undefined,
        active: false,
        done: false,
      });
      continue;
    }
    if ((ev === 'tool.ok' || ev === 'tool.err') && /^delegate_task\b/i.test(entry.detail ?? '')) {
      out.push({ entry, role: 'delegate', childLabel, active: false, done: true });
      inChild = false;
      childLabel = undefined;
      continue;
    }
    out.push({
      entry,
      role: inChild ? 'child' : 'parent',
      childLabel: inChild ? childLabel : undefined,
      active: false,
      done: false,
    });
  }
  if (out.length) {
    const last = out[out.length - 1]!;
    last.active = true;
    for (let i = 0; i < out.length - 1; i++) out[i]!.done = true;
  }
  return out;
}

function renderMentionText(
  text: string,
  onWhisper?: (agentId: string, name: string) => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let rest = text;
  let key = 0;
  while (rest.length) {
    let hit: { index: number; name: string; id: string; color: string } | null = null;
    for (const t of MENTION_TARGETS) {
      const idx = rest.toLowerCase().indexOf(t.name.toLowerCase());
      if (idx >= 0 && (hit == null || idx < hit.index)) {
        hit = { index: idx, name: rest.slice(idx, idx + t.name.length), id: t.id, color: t.color };
      }
    }
    if (!hit) {
      nodes.push(<span key={`t${key++}`}>{rest}</span>);
      break;
    }
    if (hit.index > 0) nodes.push(<span key={`t${key++}`}>{rest.slice(0, hit.index)}</span>);
    const target = hit;
    nodes.push(
      <button
        key={`m${key++}`}
        type="button"
        className="mx-0.5 inline border-0 bg-transparent p-0 font-semibold underline decoration-dotted underline-offset-2 hover:brightness-110"
        style={{ color: target.color }}
        title={`Whisper ${target.name}`}
        onClick={() => onWhisper?.(target.id, target.name)}
      >
        {target.name}
      </button>,
    );
    rest = rest.slice(hit.index + hit.name.length);
  }
  return nodes;
}

export const ChatRow = memo(function ChatRow({
  m,
  showTime = false,
  onWhisper,
}: {
  m: ChatMessage;
  showTime?: boolean;
  onWhisper?: (agentId: string, name: string) => void;
}) {
  const via = m.relayLabel || (m.relayVia === 'grok-build' ? 'Grok Build' : m.relayVia);
  const aside = isSelfAside(m);
  const patrol = !aside && isPatrolVital(m);
  return (
    <li
      className={cx(
        'flex gap-2 text-[11px] leading-snug',
        aside && 'ml-2 border-l border-ink-700 pl-2',
        patrol && 'rounded border border-state-working/35 bg-state-working/5 px-1.5 py-0.5',
      )}
      data-aside={aside ? 'true' : undefined}
      data-patrol={patrol ? 'true' : undefined}
    >
      <span
        className={cx(
          'flex h-5 w-5 shrink-0 items-center justify-center rounded border border-ink-700 bg-ink-900 font-mono text-[12px] text-ink-200',
          aside && 'opacity-70',
          patrol && 'border-state-working/50 text-state-working',
        )}
        aria-hidden="true"
        title="role icon"
      >
        {m.face}
      </span>
      <div className="min-w-0">
        {showTime ? (
          <span className="mr-1.5 font-mono text-[9px] text-ink-500">{formatChatTime(m.ts)}</span>
        ) : null}
        <span className={cx('font-mono text-[10px] font-semibold', aside && 'italic')} style={{ color: m.color }}>
          {m.from}
        </span>
        {aside ? (
          <span
            className="ml-1 rounded border border-ink-700 px-1 py-px font-mono text-[9px] uppercase tracking-wide text-ink-500"
            title="Talking to themselves"
          >
            aside
          </span>
        ) : null}
        {patrol ? (
          <span
            className="ml-1 rounded border border-state-working/50 px-1 py-px font-mono text-[9px] uppercase tracking-wide text-state-working"
            title="Patrol probe vital"
          >
            patrol
          </span>
        ) : null}
        {via ? (
          <span
            className="ml-1 rounded border border-ink-600 px-1 py-px font-mono text-[9px] uppercase tracking-wide text-ink-400"
            title={`Relayed via ${via}`}
          >
            via {via}
          </span>
        ) : null}
        {m.emote ? (
          <span className="ml-1 inline-block text-[12px] leading-none" aria-label={`mood ${m.emote}`} title="mood emote">
            {m.emote}
          </span>
        ) : null}
        {m.kind === 'emote' ? (
          <span className="italic text-ink-400"> {m.text}</span>
        ) : aside ? (
          <span className="italic text-ink-400"> {m.text}</span>
        ) : patrol ? (
          <span className="text-ink-100"> {renderMentionText(m.text, onWhisper)}</span>
        ) : (
          <span className="text-ink-200"> {renderMentionText(m.text, onWhisper)}</span>
        )}
      </div>
    </li>
  );
});

function historyToChatMessage(r: HistoryRecord): ChatMessage {
  return {
    id: r.id,
    ts: r.ts,
    kind: r.kind,
    tags: r.tags,
    from: r.author.name,
    fromId: r.author.id,
    text: r.text,
    face: r.face,
    color: r.color,
    emote: r.emote ?? undefined,
    relayVia: r.relay?.via,
    relayLabel: r.relay?.label,
  };
}

export function OfficeChat({ className }: OfficeChatProps) {
  const t = useT();
  const setWorkspacePath = useOfficeStore((s) => s.setWorkspacePath);
  const setWorkMode = useOfficeStore((s) => s.setWorkMode);
  const setCosStandby = useOfficeStore((s) => s.setCosStandby);
  const workMode = useOfficeStore((s) => s.workMode);
  const pushSpeech = useOfficeStore((s) => s.pushSpeech);
  const whispers = useOfficeStore((s) => s.whispers);
  const setStoreWhispers = useOfficeStore((s) => s.setWhispers);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState(() => readHmrDraft().task || '');
  const [model, setModel] = useState(() => readHmrDraft().model || readPreferredModel());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(() => readCollapsed());
  const [panel, setPanel] = useState<'live' | 'history' | 'whispers'>('live');
  const [history, setHistory] = useState<HistoryRecord[]>([]);
  const [historyPath, setHistoryPath] = useState<string | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [whisperTarget, setWhisperTarget] = useState<{ id: string; name: string } | null>(null);
  const [whisperDraft, setWhisperDraft] = useState('');
  const [whisperMode, setWhisperMode] = useState<'soft' | 'blocking'>('soft');
  const logRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const seenSpeech = useRef(new Set<string>());
  const pollInflight = useRef(false);
  const messagesFp = useRef('');
  const statusFp = useRef('');

  const applyStatus = useCallback(
    (body: LocalAgentStatusPayload | null) => {
      if (!body) return;
      const fp = officeChatStatusFingerprint(body);
      if (fp !== statusFp.current) {
        statusFp.current = fp;
        setStatus(body as AgentStatus);
      }
      setWorkspacePath(body.workspace ?? null);
      if (body.workMode === 'dodat' || body.workMode === 'repo') setWorkMode(body.workMode);
      const standby = readCosStandby(body.cosStandby);
      if (standby && !sameCosStandby(useOfficeStore.getState().cosStandby, standby)) {
        setCosStandby(standby);
      }
      setModel((prev) => {
        const details = body.ollama?.chatModelDetails ?? [];
        const names =
          details.length > 0
            ? details.map((d) => d.name)
            : body.ollama?.chatModels?.length
              ? body.ollama.chatModels
              : body.ollama?.models?.filter((m) => !/embed|llava/i.test(m)) ?? [];
        if (prev && names.includes(prev)) return prev;
        const preferred = readPreferredModel();
        if (preferred && names.includes(preferred)) return preferred;
        const huihui = names.find((n) => /huihui-qwen35/i.test(n));
        if (huihui) return huihui;
        return body.ollama?.model || names[0] || '';
      });
    },
    [setCosStandby, setWorkspacePath, setWorkMode],
  );

  const refreshChat = useCallback(async () => {
    try {
      const r = await fetch('/api/local-agent/chat');
      if (!r.ok) return;
      const body = (await r.json()) as {
        messages?: ChatMessage[];
        workspace?: string | null;
        workMode?: 'repo' | 'dodat';
      };
      const list = body.messages ?? [];
      const fp = list.length ? `${list.length}:${list[list.length - 1]?.id ?? ''}` : '0';
      if (fp !== messagesFp.current) {
        messagesFp.current = fp;
        setMessages(list);
      }
      if (body.workspace !== undefined) setWorkspacePath(body.workspace);
      if (body.workMode === 'dodat' || body.workMode === 'repo') setWorkMode(body.workMode);
      for (const m of list) {
        if (seenSpeech.current.has(m.id)) continue;
        if (m.kind === 'system' && !m.assignTo) continue;
        seenSpeech.current.add(m.id);
        if (m.fromId === 'system') continue;
        pushSpeech(agentKeyFor(m.assignTo || m.fromId), {
          face: m.face,
          text: m.text,
          color: m.color,
          emote: m.emote,
          viaLabel: m.relayLabel || (m.relayVia === 'grok-build' ? 'Grok Build' : m.relayVia),
          aside: isSelfAside(m),
          ttlMs: m.kind === 'task' ? 12_000 : 8_000,
        });
      }
    } catch {
      /* offline */
    }
  }, [pushSpeech, setWorkspacePath, setWorkMode]);

  const refreshHistory = useCallback(async () => {
    setHistoryBusy(true);
    try {
      const r = await fetch('/api/local-agent/chat/history?limit=500');
      if (!r.ok) return;
      const body = (await r.json()) as { records?: HistoryRecord[]; path?: string };
      setHistory(body.records ?? []);
      setHistoryPath(typeof body.path === 'string' ? body.path : null);
    } catch {
      /* offline */
    } finally {
      setHistoryBusy(false);
    }
  }, []);

  /** One-shot into the shared store (WhisperBridge already polls; used after POST). */
  const pullWhispersIntoStore = useCallback(async () => {
    try {
      const r = await fetch('/api/local-agent/whispers?limit=200');
      if (!r.ok) return;
      const body = (await r.json()) as { whispers?: SessionWhisper[] };
      setStoreWhispers(body.whispers ?? []);
    } catch {
      /* offline */
    }
  }, [setStoreWhispers]);

  const openWhisperTo = useCallback((id: string, name: string) => {
    setWhisperTarget({ id, name });
    setPanel('whispers');
    if (collapsed) {
      setCollapsed(false);
      writeCollapsed(false);
    }
  }, [collapsed]);

  const sendWhisper = useCallback(async () => {
    if (!whisperTarget || !whisperDraft.trim()) return;
    try {
      await ensureLocalAgentSession();
      const r = await fetch('/api/local-agent/whispers', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fromId: 'matthew',
          toId: whisperTarget.id,
          text: whisperDraft.trim(),
          mode: whisperMode,
        }),
      });
      const body = (await r.json()) as { ok?: boolean; error?: string };
      if (!r.ok || !body.ok) {
        setErr(body.error || 'whisper_failed');
        return;
      }
      setWhisperDraft('');
      setErr(null);
      await pullWhispersIntoStore();
    } catch {
      setErr('whisper_offline');
    }
  }, [whisperDraft, whisperMode, whisperTarget, pullWhispersIntoStore]);

  // Shared status poller (~2s) — no duplicate /status interval here.
  useEffect(() => subscribeLocalAgentStatus(applyStatus), [applyStatus]);

  // Chat log still polls independently (different endpoint).
  useEffect(() => {
    const poll = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (pollInflight.current) return;
      pollInflight.current = true;
      try {
        await refreshChat();
      } finally {
        pollInflight.current = false;
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 2500);
    const onVis = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [refreshChat]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const modelOptions = useMemo(() => {
    const details = status?.ollama?.chatModelDetails;
    if (details?.length) return details;
    const names = status?.ollama?.chatModels?.length
      ? status.ollama.chatModels
      : status?.ollama?.models?.filter((m) => !/embed|llava/i.test(m)) ?? [];
    return names.map((name) => ({ name, label: name }));
  }, [status]);

  const onModelChange = (name: string) => {
    setModel(name);
    writePreferredModel(name);
  };

  const send = async (forceTask = false) => {
    const payload = text.trim();
    if (!payload) return;
    setErr(null);
    setBusy(true);
    writePreferredModel(model);
    try {
      await ensureLocalAgentSession();
      const res = await fetch('/api/local-agent/chat', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: payload, model: model || undefined, forceTask }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        error?: string;
        messages?: ChatMessage[];
        workspace?: string | null;
      };
      if (!res.ok || body.ok === false) {
        setErr(body.error || `Request failed (${res.status})`);
        return;
      }
      if (body.workspace !== undefined) setWorkspacePath(body.workspace);
      if ((body as { workMode?: string }).workMode === 'dodat' || (body as { workMode?: string }).workMode === 'repo') {
        setWorkMode((body as { workMode: 'repo' | 'dodat' }).workMode);
      }
      setText('');
      await refreshChat();
      await refreshLocalAgentStatus();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const ollamaOk = Boolean(status?.ollama?.ok && modelOptions.length);
  const agentBusy = Boolean(status?.busy);
  const selectedMeta = modelOptions.find((m) => m.name === model);
  const liveTask =
    (status?.activeTaskId && status.tasks?.[status.activeTaskId]) ||
    (status?.busy && status.tasks ? Object.values(status.tasks)[0] : undefined) ||
    status?.last;
  const liveFeedMessages = useMemo(() => messages.filter((m) => !isLiveFeedHidden(m)), [messages]);
  const progressLines = useMemo(
    () => annotateProgressLines((liveTask?.progress ?? []).slice(-10)),
    [liveTask?.progress],
  );
  const progressAgent =
    liveTask?.agentName ||
    status?.pool?.find((p) => p.id === liveTask?.agentId)?.name ||
    null;
  const ws = status?.workspace;

  const toggleCollapsed = () => {
    setCollapsed((c) => {
      const next = !c;
      writeCollapsed(next);
      return next;
    });
  };

  const openHistory = () => {
    setPanel('history');
    if (collapsed) {
      setCollapsed(false);
      writeCollapsed(false);
    }
    void refreshHistory();
  };

  return (
    <section
      className={cx(
        'pointer-events-auto absolute bottom-3 left-3 z-20 flex flex-col rounded-lg border border-ink-700 bg-ink-950/92 shadow-xl backdrop-blur-sm',
        collapsed ? 'w-[min(18rem,calc(100%-1.5rem))]' : 'w-[min(26rem,calc(100%-1.5rem))]',
        className,
      )}
      aria-label="Office company channel"
    >
      <div
        className={cx(
          'flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2.5 py-1.5',
          !collapsed && 'border-b border-ink-800',
        )}
      >
        <h2 className="min-w-0 truncate font-mono text-[10px] font-semibold tracking-wide text-ink-200 uppercase">
          Company channel
        </h2>
        <div className="flex max-w-full flex-wrap items-center justify-end gap-1">
          <span
            className={cx(
              'rounded border px-1 py-px font-mono text-[9px] uppercase leading-none',
              ollamaOk ? 'border-state-available/50 text-state-available' : 'border-state-error/50 text-state-error',
            )}
          >
            {ollamaOk ? t('app.task.ollamaOk') : t('app.task.ollamaDown')}
          </span>
          <button
            type="button"
            onClick={() => {
              if (panel === 'history') {
                setPanel('live');
                return;
              }
              openHistory();
            }}
            className={cx(
              'rounded border px-1 py-px font-mono text-[9px] uppercase leading-none hover:border-ink-500 hover:text-ink-100',
              panel === 'history'
                ? 'border-ink-500 text-ink-100'
                : 'border-ink-700 text-ink-300',
            )}
            aria-pressed={panel === 'history'}
            title={panel === 'history' ? 'Back to live channel' : 'Open channel history log'}
          >
            Hist
          </button>
          <button
            type="button"
            onClick={() => {
              if (panel === 'whispers') {
                setPanel('live');
                return;
              }
              setPanel('whispers');
              if (collapsed) {
                setCollapsed(false);
                writeCollapsed(false);
              }
            }}
            className={cx(
              'rounded border px-1 py-px font-mono text-[9px] uppercase leading-none hover:border-ink-500 hover:text-ink-100',
              panel === 'whispers' ? 'border-ink-500 text-ink-100' : 'border-ink-700 text-ink-300',
            )}
            aria-pressed={panel === 'whispers'}
            title="Private whispers"
          >
            Wisp
          </button>
          <button
            type="button"
            onClick={toggleCollapsed}
            className="rounded border border-ink-700 px-1 py-px font-mono text-[9px] uppercase leading-none text-ink-300 hover:border-ink-500 hover:text-ink-100"
            aria-expanded={!collapsed}
            aria-controls="company-chat-body"
            title={collapsed ? 'Expand company channel' : 'Collapse company channel'}
          >
            {collapsed ? '+' : '−'}
          </button>
        </div>
      </div>

      {collapsed ? (
        <p className="px-3 pb-2 font-mono text-[10px] leading-snug text-ink-500">
          {workMode === 'dodat' ? 'dodat.ai' : ws ? 'repo locked' : 'no workspace'} · {liveFeedMessages.length} msgs · Chief of Staff
        </p>
      ) : (
      <div id="company-chat-body">
      <div className="space-y-1.5 border-b border-ink-800 px-3 py-2">
        <label className="block font-mono text-[10px] tracking-wide text-ink-400 uppercase" htmlFor="chat-model">
          {t('app.task.model')}
        </label>
        <select
          id="chat-model"
          className="w-full rounded border border-ink-700 bg-ink-900 px-2 py-1.5 font-mono text-[11px] text-ink-100"
          value={model}
          onChange={(e) => onModelChange(e.target.value)}
          disabled={!modelOptions.length || busy}
          title={selectedMeta?.label || model}
        >
          {!modelOptions.length && <option value="">{t('app.task.noModels')}</option>}
          {modelOptions.map((m) => (
            <option key={m.name} value={m.name}>
              {m.label || m.name}
            </option>
          ))}
        </select>
        {selectedMeta && (
          <p className="font-mono text-[10px] leading-snug text-ink-500">
            {selectedMeta.label || selectedMeta.name}
            {/huihui-qwen35/i.test(selectedMeta.name) ? ` · ${t('app.task.huihuiHint')}` : ''}
          </p>
        )}
        <p className="truncate font-mono text-[10px] text-ink-400" title={ws || undefined}>
          {workMode === 'dodat'
            ? 'mode · dodat.ai'
            : ws
              ? `workspace · ${ws}`
              : 'workspace · none (path or dodat.ai)'}
        </p>
        <p className="text-[10px] leading-snug text-ink-500" title={status?.runtimes?.lookatmyquant?.note}>
          {t('app.task.lamqNote')}
        </p>
      </div>

      {panel === 'history' ? (
        <div className="border-b border-ink-800 px-3 py-2">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <p className="font-mono text-[10px] uppercase tracking-wide text-ink-400">Channel history</p>
            <button
              type="button"
              onClick={() => void refreshHistory()}
              className="rounded border border-ink-700 px-1.5 py-0.5 font-mono text-[10px] text-ink-300 uppercase hover:border-ink-500 hover:text-ink-100"
              disabled={historyBusy}
            >
              {historyBusy ? 'Loading…' : 'Refresh'}
            </button>
          </div>
          {historyPath ? (
            <p className="mb-1.5 truncate font-mono text-[9px] text-ink-500" title={historyPath}>
              {historyPath}
            </p>
          ) : null}
          <div ref={historyRef} className="max-h-56 min-h-[8rem] overflow-y-auto" aria-live="polite">
            {history.length === 0 ? (
              <p className="font-mono text-[10px] text-ink-500">No persisted messages yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {history.map((r) => (
                  <ChatRow key={r.id} m={historyToChatMessage(r)} showTime onWhisper={openWhisperTo} />
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : panel === 'whispers' ? (
        <div className="border-b border-ink-800 px-3 py-2">
          <p className="mb-1.5 font-mono text-[10px] uppercase tracking-wide text-ink-400">
            Private whispers · soft mid-task · blocking escalates up
          </p>
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10px] text-ink-400">
              To: {whisperTarget ? whisperTarget.name : 'click a name in chat'}
            </span>
            <select
              className="rounded border border-ink-700 bg-ink-900 px-1 py-0.5 font-mono text-[10px] text-ink-200"
              value={whisperMode}
              onChange={(e) => setWhisperMode(e.target.value === 'blocking' ? 'blocking' : 'soft')}
              title="Soft = context; Blocking = superior pause + escalate"
            >
              <option value="soft">soft</option>
              <option value="blocking">blocking</option>
            </select>
          </div>
          <div className="mb-2 flex gap-1.5">
            <input
              className="min-w-0 flex-1 rounded border border-ink-700 bg-ink-900 px-2 py-1 font-mono text-[11px] text-ink-100"
              value={whisperDraft}
              onChange={(e) => setWhisperDraft(e.target.value)}
              placeholder={whisperTarget ? `Whisper ${whisperTarget.name}…` : 'Pick a target first'}
              disabled={!whisperTarget}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void sendWhisper();
                }
              }}
            />
            <button
              type="button"
              onClick={() => void sendWhisper()}
              disabled={!whisperTarget || !whisperDraft.trim()}
              className="rounded border border-ink-600 px-2 py-1 font-mono text-[10px] uppercase text-ink-200 disabled:opacity-40"
            >
              Send
            </button>
          </div>
          <div className="max-h-40 min-h-[6rem] overflow-y-auto">
            {whispers.length === 0 ? (
              <p className="font-mono text-[10px] text-ink-500">No whispers yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {whispers.map((w) => (
                  <li key={w.id} className="text-[11px] leading-snug text-ink-300">
                    <span className="font-mono text-[9px] text-ink-500">{formatChatTime(w.ts)}</span>{' '}
                    <span className="font-semibold text-ink-200">
                      {w.from} → {w.to}
                    </span>{' '}
                    <span className="rounded border border-ink-700 px-1 font-mono text-[9px] uppercase text-ink-400">
                      {w.mode}
                    </span>
                    {w.emote ? <span className="ml-1">{w.emote}</span> : null}
                    <div className="text-ink-200">{w.text}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : (
      <div ref={logRef} className="max-h-48 min-h-[8rem] overflow-y-auto px-3 py-2" aria-live="polite">
        <ul className="space-y-1.5">
          {liveFeedMessages.map((m) => (
            <ChatRow key={m.id} m={m} onWhisper={openWhisperTo} />
          ))}
        </ul>
      </div>
      )}

      {progressLines.length > 0 && (
        <div className="max-h-28 overflow-y-auto border-t border-ink-800 px-3 py-1.5" aria-live="polite">
          <p className="mb-0.5 flex flex-wrap items-center gap-x-1.5 font-mono text-[9px] tracking-wide text-ink-500 uppercase">
            <span>{t('app.task.progress')}</span>
            {progressAgent ? <span className="normal-case tracking-normal text-ink-400">· {progressAgent}</span> : null}
          </p>
          <ul className="space-y-0.5 font-mono text-[10px] leading-snug">
            {progressLines.map((p, i) => {
              const nested = p.role === 'child' || p.role === 'delegate';
              const title = [p.entry.detail || p.entry.event, p.childLabel ? `via ${p.childLabel}` : '']
                .filter(Boolean)
                .join(' · ');
              return (
                <li
                  key={`${p.entry.ts}-${p.entry.event}-${i}`}
                  className={cx(
                    'truncate',
                    nested && 'ml-2 border-l border-ink-600 pl-1.5',
                    p.active ? 'text-ink-100' : p.done ? 'text-ink-500' : 'text-ink-300',
                  )}
                  title={title}
                  data-progress-role={p.role}
                  data-progress-active={p.active ? 'true' : undefined}
                >
                  <span className="text-ink-500">{new Date(p.entry.ts).toLocaleTimeString()}</span>{' '}
                  {p.role === 'delegate' ? (
                    <span className="text-state-working">
                      {p.done ? '↩' : '↳'} {p.childLabel || t('app.task.progressChild')}
                    </span>
                  ) : p.role === 'child' ? (
                    <span className="text-state-working/90">{p.childLabel ? `${p.childLabel} · ` : ''}{p.entry.event}</span>
                  ) : (
                    <span className={p.active ? 'text-brand' : 'text-brand/70'}>{p.entry.event}</span>
                  )}
                  {p.active ? (
                    <span className="ml-1 rounded border border-brand/40 px-1 py-px text-[8px] uppercase tracking-wide text-brand">
                      {t('app.task.progressLive')}
                    </span>
                  ) : null}
                  {p.entry.detail && p.role !== 'delegate' ? (
                    <span className={p.active ? 'text-ink-300' : 'text-ink-600'}>{` · ${p.entry.detail}`}</span>
                  ) : p.role === 'delegate' && p.entry.detail ? (
                    <span className="text-ink-500">{` · ${p.entry.event}`}</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {status?.last?.phase === 'done' && status.last.result?.summary && (
        <p className="line-clamp-2 border-t border-ink-800 px-3 py-1.5 text-[11px] text-ink-400">{status.last.result.summary}</p>
      )}
      {status?.last?.phase === 'error' && status.last.error && (
        <p className="border-t border-ink-800 px-3 py-1.5 text-[11px] text-state-error">{status.last.error}</p>
      )}

      <div className="border-t border-ink-800 p-2">
        <textarea
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send(false);
            }
          }}
          disabled={busy}
          className="mb-2 w-full resize-y rounded border border-ink-700 bg-ink-900 px-2 py-1.5 text-xs text-ink-100 placeholder:text-ink-600"
          placeholder="Chat with Chief of Staff… /wave · paste a folder path · or ask for work"
        />
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void send(false)}
            disabled={!ollamaOk || !text.trim() || busy}
            className={cx(
              'flex-1 rounded border px-2 py-1.5 font-mono text-[11px] font-semibold tracking-wide uppercase transition',
              !ollamaOk || !text.trim() || busy
                ? 'cursor-not-allowed border-ink-700 text-ink-600'
                : 'border-brand/60 bg-brand/15 text-brand hover:bg-brand/25',
            )}
          >
            {busy || agentBusy ? t('app.task.running') : 'Send'}
          </button>
          <button
            type="button"
            onClick={() => void send(true)}
            disabled={!ollamaOk || !text.trim() || busy || agentBusy || (workMode === 'repo' && !ws)}
            title={workMode === 'repo' && !ws ? 'Lock a workspace first (or say dodat.ai)' : t('app.task.submit')}
            className={cx(
              'rounded border px-2 py-1.5 font-mono text-[11px] font-semibold tracking-wide uppercase transition',
              !ollamaOk || !text.trim() || busy || agentBusy || (workMode === 'repo' && !ws)
                ? 'cursor-not-allowed border-ink-700 text-ink-600'
                : 'border-ink-600 text-ink-200 hover:border-brand/50 hover:text-brand',
            )}
          >
            {t('app.task.submit')}
          </button>
        </div>
        {err && (
          <p role="alert" className="mt-2 text-[11px] text-state-error">
            {err}
          </p>
        )}
      </div>
      </div>
      )}
    </section>
  );
}
