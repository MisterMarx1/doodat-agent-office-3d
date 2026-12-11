/**
 * Session whisper history for the selected agent (from + to).
 * Fetches the store-indexed per-agent query so the panel stays fast as the
 * log grows; opening the panel clears that agent's 3D unread badge.
 */
import { useEffect, useMemo, useState } from 'react';
import { useT } from '../i18n/index.ts';
import { useOfficeStore, poolIdsForAgentKey, whispersForAgent, type SessionWhisper } from '../state/store.ts';
import { formatClock } from './format.ts';
import { cx } from './ui.tsx';

function normalizeWhisper(raw: unknown): SessionWhisper | null {
  if (!raw || typeof raw !== 'object') return null;
  const w = raw as Record<string, unknown>;
  const id = typeof w.id === 'string' ? w.id : null;
  const ts = typeof w.ts === 'number' ? w.ts : null;
  const from = typeof w.from === 'string' ? w.from : null;
  const fromId = typeof w.fromId === 'string' ? w.fromId : null;
  const to = typeof w.to === 'string' ? w.to : null;
  const toId = typeof w.toId === 'string' ? w.toId : null;
  const text = typeof w.text === 'string' ? w.text : null;
  const mode = typeof w.mode === 'string' ? w.mode : 'soft';
  if (!id || ts == null || !from || !fromId || !to || !toId || !text) return null;
  return {
    id,
    ts,
    from,
    fromId,
    to,
    toId,
    text,
    mode,
    emote: typeof w.emote === 'string' ? w.emote : undefined,
  };
}

export function AgentWhisperPanel({ agentKey }: { agentKey: string }) {
  const t = useT();
  const whispers = useOfficeStore((s) => s.whispers);
  const setWhispers = useOfficeStore((s) => s.setWhispers);
  const markWhispersSeen = useOfficeStore((s) => s.markWhispersSeen);
  const [agentRows, setAgentRows] = useState<SessionWhisper[] | null>(null);

  const poolId = poolIdsForAgentKey(agentKey)[0];

  useEffect(() => {
    let cancelled = false;
    const pull = async () => {
      if (!poolId) return;
      try {
        const r = await fetch(
          `/api/local-agent/whispers?agentId=${encodeURIComponent(poolId)}&limit=100`,
        );
        if (!r.ok || cancelled) return;
        const body = (await r.json()) as { whispers?: unknown[] };
        const list = (body.whispers ?? [])
          .map(normalizeWhisper)
          .filter((w): w is SessionWhisper => !!w);
        if (cancelled) return;
        setAgentRows(list);
        // Merge into session store so 3D badges stay accurate.
        const existing = useOfficeStore.getState().whispers;
        const byId = new Map(existing.map((w) => [w.id, w]));
        for (const w of list) byId.set(w.id, w);
        setWhispers([...byId.values()].sort((a, b) => a.ts - b.ts));
      } catch {
        /* offline — fall back to store filter */
        if (!cancelled) setAgentRows(null);
      }
    };
    void pull();
    return () => {
      cancelled = true;
    };
  }, [poolId, setWhispers]);

  const list = useMemo(() => {
    if (agentRows) return agentRows.slice().reverse();
    return whispersForAgent(whispers, agentKey).slice().reverse();
  }, [agentRows, whispers, agentKey]);

  useEffect(() => {
    markWhispersSeen(agentKey);
  }, [agentKey, markWhispersSeen]);

  // Keep the badge clear while the panel stays open and new whispers arrive.
  useEffect(() => {
    if (!list.length) return;
    markWhispersSeen(agentKey);
  }, [agentKey, list.length, markWhispersSeen]);

  return (
    <section aria-labelledby="agent-whisper-heading" className="mb-5">
      <h3
        id="agent-whisper-heading"
        className="mb-2 font-mono text-[10px] tracking-wide text-ink-400 uppercase"
      >
        {t('app.whisper.history')} ({list.length})
      </h3>
      {list.length === 0 ? (
        <p className="text-xs text-ink-400">{t('app.whisper.empty')}</p>
      ) : (
        <ul className="space-y-2.5">
          {list.map((w) => (
            <li key={w.id} className="rounded border border-ink-800 bg-ink-950/40 px-2.5 py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <time
                  className="font-mono text-[10px] text-ink-500"
                  dateTime={new Date(w.ts).toISOString()}
                >
                  {formatClock(w.ts)}
                </time>
                <span className="text-xs font-semibold text-ink-200">
                  {w.from}
                  <span className="mx-1 font-normal text-ink-500">→</span>
                  {w.to}
                </span>
                <span
                  className={cx(
                    'rounded border px-1 font-mono text-[9px] uppercase tracking-wide',
                    w.mode === 'blocking'
                      ? 'border-state-waiting/50 text-state-waiting'
                      : 'border-ink-700 text-ink-400',
                  )}
                >
                  {w.mode}
                </span>
                {w.emote ? <span className="text-sm leading-none">{w.emote}</span> : null}
              </div>
              <p className="mt-1 text-sm leading-snug text-ink-100">{w.text}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
