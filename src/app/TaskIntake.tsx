/**
 * Live-mode task box: pick an Ollama chat model (with size/context labels) and enqueue work.
 * Switching models is per-task — no server restart required.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useT } from '../i18n/index.ts';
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
  workspace?: string;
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

interface TaskIntakeProps {
  className?: string;
}

const PREFERRED_KEY = 'doodat-preferred-ollama-model';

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

export function TaskIntake({ className }: TaskIntakeProps) {
  const t = useT();
  const draft = readHmrDraft();
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [task, setTask] = useState(draft.task || 'Create hello.txt with exactly the text: hi');
  const [model, setModel] = useState(draft.model || readPreferredModel());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/local-agent/status');
      if (!r.ok) return;
      const body = (await r.json()) as AgentStatus;
      setStatus(body);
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
        // Prefer huihui-qwen35 when present so Matthew's compact Qwen is one click away
        const huihui = names.find((n) => /huihui-qwen35/i.test(n));
        if (huihui) return huihui;
        return body.ollama?.model || names[0] || '';
      });
    } catch {
      /* offline */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), 2500);
    return () => window.clearInterval(id);
  }, [refresh]);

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

  const submit = async () => {
    setErr(null);
    setMsg(null);
    setBusy(true);
    writePreferredModel(model);
    try {
      const res = await fetch('/api/local-agent/task', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task, model: model || undefined }),
      });
      const body = (await res.json()) as {
        accepted?: boolean;
        id?: string;
        model?: string;
        agentName?: string;
        error?: string;
      };
      if (!res.ok || !body.accepted || !body.id) {
        setErr(body.error || `Request failed (${res.status})`);
        return;
      }
      const who = body.agentName ? ` · ${body.agentName}` : '';
      setMsg(`${t('app.task.queued', { id: body.id, model: body.model || model })}${who}`);
      void refresh();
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
  const progressLines = (liveTask?.progress ?? []).slice(-8);

  return (
    <section
      className={cx(
        'pointer-events-auto absolute bottom-3 left-3 z-20 w-[min(24rem,calc(100%-1.5rem))] rounded-lg border border-ink-700 bg-ink-950/92 p-3 shadow-xl backdrop-blur-sm',
        className,
      )}
      aria-label={t('app.task.label')}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="font-mono text-[11px] font-semibold tracking-wide text-ink-200 uppercase">{t('app.task.title')}</h2>
        <span
          className={cx(
            'rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase',
            ollamaOk ? 'border-state-available/50 text-state-available' : 'border-state-error/50 text-state-error',
          )}
        >
          {ollamaOk ? t('app.task.ollamaOk') : t('app.task.ollamaDown')}
        </span>
      </div>

      <label className="mb-1 block font-mono text-[10px] tracking-wide text-ink-400 uppercase" htmlFor="task-model">
        {t('app.task.model')}
      </label>
      <select
        id="task-model"
        className="mb-1 w-full rounded border border-ink-700 bg-ink-900 px-2 py-1.5 font-mono text-[11px] text-ink-100"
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
        <p className="mb-2 font-mono text-[10px] leading-snug text-ink-500">
          {selectedMeta.label || selectedMeta.name}
          {/huihui-qwen35/i.test(selectedMeta.name) ? ` · ${t('app.task.huihuiHint')}` : ''}
        </p>
      )}

      {status?.pool && status.pool.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-1" aria-label={t('app.task.crew')}>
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

      <p className="mb-2 text-[10px] leading-snug text-ink-500" title={status?.runtimes?.lookatmyquant?.note}>
        {t('app.task.lamqNote')}
      </p>

      <label className="mb-1 block font-mono text-[10px] tracking-wide text-ink-400 uppercase" htmlFor="task-text">
        {t('app.task.prompt')}
      </label>
      <textarea
        id="task-text"
        rows={3}
        value={task}
        onChange={(e) => setTask(e.target.value)}
        disabled={busy || agentBusy}
        className="mb-2 w-full resize-y rounded border border-ink-700 bg-ink-900 px-2 py-1.5 text-xs text-ink-100 placeholder:text-ink-600"
        placeholder={t('app.task.placeholder')}
      />

      <button
        type="button"
        onClick={() => void submit()}
        disabled={!ollamaOk || !task.trim() || busy || agentBusy}
        className={cx(
          'w-full rounded border px-2 py-1.5 font-mono text-[11px] font-semibold tracking-wide uppercase transition',
          !ollamaOk || !task.trim() || busy || agentBusy
            ? 'cursor-not-allowed border-ink-700 text-ink-600'
            : 'border-brand/60 bg-brand/15 text-brand hover:bg-brand/25',
        )}
      >
        {agentBusy || busy ? t('app.task.running') : t('app.task.submit')}
      </button>

      {msg && (
        <p role="status" className="mt-2 text-[11px] text-state-available">
          {msg}
        </p>
      )}
      {err && (
        <p role="alert" className="mt-2 text-[11px] text-state-error">
          {err}
        </p>
      )}
      {progressLines.length > 0 && (
        <div className="mt-2 max-h-28 overflow-y-auto rounded border border-ink-800 bg-ink-900/80 px-2 py-1.5" aria-live="polite">
          <p className="mb-1 font-mono text-[9px] tracking-wide text-ink-500 uppercase">{t('app.task.progress')}</p>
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
        <p className="mt-2 line-clamp-3 text-[11px] text-ink-400">{status.last.result.summary}</p>
      )}
      {status?.last?.phase === 'error' && status.last.error && (
        <p className="mt-2 text-[11px] text-state-error">{status.last.error}</p>
      )}
    </section>
  );
}
