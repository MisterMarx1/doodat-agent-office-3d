/**
 * Live agent roster — role title, activity, face/emote — as its own collapsible
 * overlay (independent of the company-channel panel).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../i18n/index.ts';
import { useOfficeStore } from '../state/store.ts';
import {
  rosterStatusFingerprint,
  subscribeLocalAgentStatus,
  type LocalAgentStatusPayload,
  type LocalAgentStatusPoolMember,
} from './localAgentStatus.ts';
import { cx } from './ui.tsx';

type PoolMember = LocalAgentStatusPoolMember;

interface AgentRosterProps {
  className?: string;
}

const COLLAPSED_KEY = 'dodat-agent-roster-collapsed';

function readCollapsed(): boolean {
  try {
    // Default collapsed on first visit — only expand when user explicitly chose '0'.
    const v = localStorage.getItem(COLLAPSED_KEY);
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

function agentKeyFor(id: string): string {
  if (id === 'matthew') return 'ollama:pool-ceo';
  if (id.startsWith('pool-')) return `ollama:${id}`;
  return `ollama:${id}`;
}

function activityLabel(m: PoolMember, taskPhase?: string): string {
  if (m.status === 'busy') {
    if (taskPhase) return taskPhase;
    return 'working';
  }
  return 'idle';
}

function phasesFromStatus(body: LocalAgentStatusPayload): Record<string, string> {
  const phases: Record<string, string> = {};
  for (const task of Object.values(body.tasks ?? {})) {
    if (task.agentId && task.phase) phases[task.agentId] = task.phase;
  }
  return phases;
}

export function AgentRoster({ className }: AgentRosterProps) {
  const t = useT();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [pool, setPool] = useState<PoolMember[]>([]);
  const [taskPhaseById, setTaskPhaseById] = useState<Record<string, string>>({});
  const fpRef = useRef('');
  const speechByKey = useOfficeStore((s) => s.speechByKey);
  const showLabels = useOfficeStore((s) => s.settings.showLabels);
  const showSpeechBubbles = useOfficeStore((s) => s.settings.showSpeechBubbles);
  const updateSettings = useOfficeStore((s) => s.updateSettings);
  const select = useOfficeStore((s) => s.select);
  const focus = useOfficeStore((s) => s.focus);

  const applyStatus = useCallback((body: LocalAgentStatusPayload | null) => {
    if (!body) return;
    const fp = rosterStatusFingerprint(body.pool, body.tasks);
    if (fp === fpRef.current) return;
    fpRef.current = fp;
    setPool(body.pool ?? []);
    setTaskPhaseById(phasesFromStatus(body));
  }, []);

  useEffect(() => subscribeLocalAgentStatus(applyStatus), [applyStatus]);

  const toggleCollapsed = () => {
    setCollapsed((c) => {
      const next = !c;
      writeCollapsed(next);
      return next;
    });
  };

  const busyCount = useMemo(() => pool.filter((m) => m.status === 'busy').length, [pool]);

  return (
    <section
      className={cx(
        'pointer-events-auto absolute top-12 left-3 z-20 flex flex-col rounded-lg border border-ink-700 bg-ink-950/92 shadow-xl backdrop-blur-sm',
        collapsed ? 'w-[min(14rem,calc(100%-1.5rem))]' : 'w-[min(18rem,calc(100%-1.5rem))]',
        className,
      )}
      aria-label={t('app.roster.label')}
    >
      <div
        className={cx(
          'flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2.5 py-1.5',
          !collapsed && 'border-b border-ink-800',
        )}
      >
        <h2 className="min-w-0 truncate font-mono text-[10px] font-semibold tracking-wide text-ink-200 uppercase">
          {t('app.roster.title')}
        </h2>
        <div className="flex max-w-full flex-wrap items-center justify-end gap-1">
          <button
            type="button"
            onClick={() => updateSettings({ showLabels: !showLabels })}
            className={cx(
              'rounded border px-1 py-px font-mono text-[9px] uppercase leading-none hover:border-ink-500 hover:text-ink-100',
              showLabels ? 'border-ink-500 text-ink-100' : 'border-ink-700 text-ink-300',
            )}
            aria-pressed={showLabels}
            title={t('app.settings.labels')}
          >
            {t('app.roster.labels')}
          </button>
          <button
            type="button"
            onClick={() => updateSettings({ showSpeechBubbles: !showSpeechBubbles })}
            className={cx(
              'rounded border px-1 py-px font-mono text-[9px] uppercase leading-none hover:border-ink-500 hover:text-ink-100',
              showSpeechBubbles ? 'border-ink-500 text-ink-100' : 'border-ink-700 text-ink-300',
            )}
            aria-pressed={showSpeechBubbles}
            title={t('app.settings.speechBubbles')}
          >
            {t('app.roster.bubbles')}
          </button>
          <button
            type="button"
            onClick={toggleCollapsed}
            className="rounded border border-ink-700 px-1 py-px font-mono text-[9px] uppercase leading-none text-ink-300 hover:border-ink-500 hover:text-ink-100"
            aria-expanded={!collapsed}
            aria-controls="agent-roster-body"
            title={collapsed ? t('app.roster.expand') : t('app.roster.collapse')}
          >
            {collapsed ? t('app.roster.expand') : t('app.roster.collapse')}
          </button>
        </div>
      </div>

      {collapsed ? (
        <p className="px-3 pb-2 font-mono text-[10px] leading-snug text-ink-500">
          {pool.length} agents · {busyCount} busy
        </p>
      ) : (
        <ul
          id="agent-roster-body"
          className="max-h-[min(40vh,22rem)] space-y-1 overflow-y-auto px-2 py-2"
          aria-label={t('app.task.crew')}
        >
          {pool.length === 0 ? (
            <li className="px-1 font-mono text-[10px] text-ink-500">{t('app.roster.empty')}</li>
          ) : (
            pool.map((m) => {
              const key = agentKeyFor(m.id);
              const speech = speechByKey[key];
              const live = speech && speech.until > Date.now();
              const icon = live ? speech.face : m.face || '◇';
              const emote = live ? speech.emote : undefined;
              const activity = live ? 'speaking' : activityLabel(m, taskPhaseById[m.id]);
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => {
                      select(key);
                      focus(key);
                    }}
                    className={cx(
                      'flex w-full items-start gap-2 rounded border px-2 py-1.5 text-left transition-colors hover:border-ink-500',
                      m.status === 'busy' || live
                        ? 'border-state-working/40 bg-ink-900/60'
                        : 'border-ink-800 bg-transparent',
                    )}
                    title={m.roleLabel}
                  >
                    <span className="flex shrink-0 flex-col items-center gap-0.5" aria-hidden="true">
                      <span className="flex h-5 w-5 items-center justify-center rounded border border-ink-700 bg-ink-900 font-mono text-[12px] text-ink-200">
                        {icon}
                      </span>
                      {emote ? <span className="text-sm leading-none" title="mood">{emote}</span> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-[11px] font-medium text-ink-100">{m.name}</span>
                      <span
                        className={cx(
                          'block truncate font-mono text-[10px]',
                          m.status === 'busy' || live ? 'text-state-working' : 'text-ink-500',
                        )}
                      >
                        {activity}
                        {m.roleLabel ? ` · ${m.roleLabel}` : ''}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>
      )}
    </section>
  );
}
