/**
 * Bottom-left WoW-style company channel — absorbs former TaskIntake features:
 * model pick, crew status, progress, run-after-typing, Ollama badge, preferred model.
 * Messages go to Chief of Staff; workspace lock + task routing happen server-side.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useT } from '../i18n/index.ts';
import { useOfficeStore } from '../state/store.ts';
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

interface AgentStatus {
  busy?: boolean;
  workspace?: string | null;
  workMode?: 'repo' | 'doodat';
  activeTaskId?: string | null;
  tasks?: Record<string, TaskStatusRecord>;
  pool?: PoolMember[];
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

const PREFERRED_KEY = 'doodat-preferred-ollama-model';
const COLLAPSED_KEY = 'doodat-company-chat-collapsed';
const COLLAPSED_KEY_LEGACY = 'doodat-cocompany-chat-collapsed';

function readCollapsed(): boolean {
  try {
    const v = localStorage.getItem(COLLAPSED_KEY) ?? localStorage.getItem(COLLAPSED_KEY_LEGACY);
    return v === '1';
  } catch {
    return false;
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
    const raw = sessionStorage.getItem('doodat-hmr-draft');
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

const ChatRow = memo(function ChatRow({
  m,
  showTime = false,
  onWhisper,
}: {
  m: ChatMessage;
  showTime?: boolean;
  onWhisper?: (agentId: string, name: string) => void;
}) {
  const via = m.relayLabel || (m.relayVia === 'grok-build' ? 'Grok Build' : m.relayVia);
  return (
    <li className="flex gap-2 text-[11px] leading-snug">
      <span className="shrink-0 text-sm" aria-hidden="true">
        {m.face}
      </span>
      <div className="min-w-0">
        {showTime ? (
          <span className="mr-1.5 font-mono text-[9px] text-ink-500">{formatChatTime(m.ts)}</span>
        ) : null}
        <span className="font-mono text-[10px] font-semibold" style={{ color: m.color }}>
          {m.from}
        </span>
        {via ? (
          <span
            className="ml-1 rounded border border-ink-600 px-1 py-px font-mono text-[9px] uppercase tracking-wide text-ink-400"
            title={`Relayed via ${via}`}
          >
            via {via}
          </span>
        ) : null}
        {m.emote ? (
          <span className="ml-1 inline-block text-[12px] leading-none" aria-label={`emote ${m.emote}`} title="emote">
            {m.emote}
          </span>
        ) : null}
        {m.kind === 'emote' ? (
          <span className="text-ink-400 italic"> {m.text}</span>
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
  const workMode = useOfficeStore((s) => s.workMode);
  const pushSpeech = useOfficeStore((s) => s.pushSpeech);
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
  const [whispers, setWhispers] = useState<
    Array<{ id: string; ts: number; from: string; to: string; text: string; mode: string; emote?: string }>
  >([]);
  const [whisperTarget, setWhisperTarget] = useState<{ id: string; name: string } | null>(null);
  const [whisperDraft, setWhisperDraft] = useState('');
  const [whisperMode, setWhisperMode] = useState<'soft' | 'blocking'>('soft');
  const logRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const seenSpeech = useRef(new Set<string>());
  const pollInflight = useRef(false);
  const messagesFp = useRef('');
  const statusFp = useRef('');

  const refreshStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/local-agent/status');
      if (!r.ok) return;
      const body = (await r.json()) as AgentStatus;
      const fp = `${body.workspace ?? ''}|${body.workMode ?? ''}|${body.activeTaskId ?? ''}|${body.busy ? 1 : 0}|${body.last?.phase ?? ''}|${body.pool?.map((p) => `${p.id}:${p.status}`).join(',') ?? ''}`;
      if (fp !== statusFp.current) {
        statusFp.current = fp;
        setStatus(body);
      }
      setWorkspacePath(body.workspace ?? null);
      if (body.workMode === 'doodat' || body.workMode === 'repo') setWorkMode(body.workMode);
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
    } catch {
      /* offline */
    }
  }, [setWorkspacePath, setWorkMode]);

  const refreshChat = useCallback(async () => {
    try {
      const r = await fetch('/api/local-agent/chat');
      if (!r.ok) return;
      const body = (await r.json()) as {
        messages?: ChatMessage[];
        workspace?: string | null;
        workMode?: 'repo' | 'doodat';
      };
      const list = body.messages ?? [];
      const fp = list.length ? `${list.length}:${list[list.length - 1]?.id ?? ''}` : '0';
      if (fp !== messagesFp.current) {
        messagesFp.current = fp;
        setMessages(list);
      }
      if (body.workspace !== undefined) setWorkspacePath(body.workspace);
      if (body.workMode === 'doodat' || body.workMode === 'repo') setWorkMode(body.workMode);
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

  const refreshWhispers = useCallback(async () => {
    try {
      const r = await fetch('/api/local-agent/whispers');
      if (!r.ok) return;
      const body = (await r.json()) as { whispers?: typeof whispers };
      setWhispers(body.whispers ?? []);
    } catch {
      /* offline */
    }
  }, []);

  const openWhisperTo = useCallback((id: string, name: string) => {
    setWhisperTarget({ id, name });
    setPanel('whispers');
    if (collapsed) {
      setCollapsed(false);
      writeCollapsed(false);
    }
    void refreshWhispers();
  }, [collapsed, refreshWhispers]);

  const sendWhisper = useCallback(async () => {
    if (!whisperTarget || !whisperDraft.trim()) return;
    try {
      const r = await fetch('/api/local-agent/whispers', {
        method: 'POST',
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
      await refreshWhispers();
    } catch {
      setErr('whisper_offline');
    }
  }, [whisperDraft, whisperMode, whisperTarget, refreshWhispers]);

  useEffect(() => {
    const poll = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (pollInflight.current) return;
      pollInflight.current = true;
      try {
        await Promise.all([refreshStatus(), refreshChat()]);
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
  }, [refreshStatus, refreshChat]);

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
      const res = await fetch('/api/local-agent/chat', {
        method: 'POST',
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
      if ((body as { workMode?: string }).workMode === 'doodat' || (body as { workMode?: string }).workMode === 'repo') {
        setWorkMode((body as { workMode: 'repo' | 'doodat' }).workMode);
      }
      setText('');
      await refreshChat();
      await refreshStatus();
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
  const progressLines = (liveTask?.progress ?? []).slice(-6);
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
          'flex items-center justify-between gap-2 px-3 py-2',
          !collapsed && 'border-b border-ink-800',
        )}
      >
        <h2 className="font-mono text-[11px] font-semibold tracking-wide text-ink-200 uppercase">
          Office company channel
        </h2>
        <div className="flex items-center gap-1.5">
          <span
            className={cx(
              'rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase',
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
              'rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase hover:border-ink-500 hover:text-ink-100',
              panel === 'history'
                ? 'border-ink-500 text-ink-100'
                : 'border-ink-700 text-ink-300',
            )}
            aria-pressed={panel === 'history'}
            title={panel === 'history' ? 'Back to live channel' : 'Open channel history log'}
          >
            History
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
              void refreshWhispers();
            }}
            className={cx(
              'rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase hover:border-ink-500 hover:text-ink-100',
              panel === 'whispers' ? 'border-ink-500 text-ink-100' : 'border-ink-700 text-ink-300',
            )}
            aria-pressed={panel === 'whispers'}
            title="Private whispers"
          >
            Whisper
          </button>
          <button
            type="button"
            onClick={toggleCollapsed}
            className="rounded border border-ink-700 px-1.5 py-0.5 font-mono text-[10px] text-ink-300 uppercase hover:border-ink-500 hover:text-ink-100"
            aria-expanded={!collapsed}
            aria-controls="company-chat-body"
            title={collapsed ? 'Expand company channel' : 'Collapse company channel'}
          >
            {collapsed ? 'Expand' : 'Collapse'}
          </button>
        </div>
      </div>

      {collapsed ? (
        <p className="px-3 pb-2 font-mono text-[10px] leading-snug text-ink-500">
          {workMode === 'doodat' ? 'doodat.ai' : ws ? 'repo locked' : 'no workspace'} · {messages.length} msgs · Chief of Staff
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
          {workMode === 'doodat'
            ? 'mode · doodat.ai (LED TV)'
            : ws
              ? `workspace · ${ws}`
              : 'workspace · none (path or doodat.ai)'}
        </p>
        {status?.pool && status.pool.length > 0 && (
          <ul className="flex flex-wrap gap-1" aria-label={t('app.task.crew')}>
            {status.pool.map((m) => (
              <li
                key={m.id}
                title={m.roleLabel}
                className={cx(
                  'rounded border px-1.5 py-0.5 font-mono text-[10px]',
                  m.status === 'busy' ? 'border-state-working/50 text-state-working' : 'border-ink-700 text-ink-300',
                )}
              >
                {m.name}
                <span className="text-ink-500"> · {m.status}</span>
              </li>
            ))}
          </ul>
        )}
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
          {messages.map((m) => (
            <ChatRow key={m.id} m={m} onWhisper={openWhisperTo} />
          ))}
        </ul>
      </div>
      )}

      {progressLines.length > 0 && (
        <div className="max-h-20 overflow-y-auto border-t border-ink-800 px-3 py-1.5" aria-live="polite">
          <p className="mb-0.5 font-mono text-[9px] tracking-wide text-ink-500 uppercase">{t('app.task.progress')}</p>
          <ul className="space-y-0.5 font-mono text-[10px] leading-snug text-ink-300">
            {progressLines.map((p, i) => (
              <li key={`${p.ts}-${p.event}-${i}`} className="truncate" title={p.detail || p.event}>
                <span className="text-ink-500">{new Date(p.ts).toLocaleTimeString()}</span>{' '}
                <span className="text-brand">{p.event}</span>
                {p.detail ? ` · ${p.detail}` : ''}
              </li>
            ))}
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
            title={workMode === 'repo' && !ws ? 'Lock a workspace first (or say doodat.ai)' : t('app.task.submit')}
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
