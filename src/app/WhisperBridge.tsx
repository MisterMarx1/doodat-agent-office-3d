/**
 * Polls the durable agent-event store (via whispers + badges APIs) so 3D head
 * badges and the agent whisper panel stay live without depending on the
 * company-channel Wisp tab.
 */
import { useEffect } from 'react';
import { useOfficeStore, type SessionWhisper } from '../state/store.ts';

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

export function WhisperBridge() {
  const setWhispers = useOfficeStore((s) => s.setWhispers);

  useEffect(() => {
    let cancelled = false;
    const pull = async () => {
      try {
        // Store-backed (agent-events.jsonl): whisper|banter, hydrated names.
        const r = await fetch('/api/local-agent/whispers?limit=200');
        if (!r.ok || cancelled) return;
        const body = (await r.json()) as { whispers?: unknown[] };
        const list = (body.whispers ?? []).map(normalizeWhisper).filter((w): w is SessionWhisper => !!w);
        if (!cancelled) setWhispers(list);

        // Warm the indexed badges endpoint so it stays exercised; unread still
        // uses per-agent seenAt against the hydrated whisper list above.
        const seenMap = useOfficeStore.getState().whisperSeenAtByKey;
        const oldestSeen = Object.values(seenMap).reduce<number | null>((min, v) => {
          if (typeof v !== 'number') return min;
          return min == null || v < min ? v : min;
        }, null);
        const since = oldestSeen ?? Date.now() - 15 * 60_000;
        void fetch(`/api/local-agent/events/badges?since=${since}&type=whisper,banter`);
      } catch {
        /* offline */
      }
    };
    void pull();
    const id = window.setInterval(() => void pull(), 2500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [setWhispers]);

  return null;
}
