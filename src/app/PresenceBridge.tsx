/**
 * Syncs crowd station/activity to the server for grounded banter,
 * and occasionally posts self-aside lines when an agent is engaged with an object.
 */
import { useEffect, useRef } from 'react';
import { useOfficeStore } from '../state/store.ts';
import { ensureLocalAgentSession } from './localAgentStatus.ts';

const ASIDE_LINES: Record<string, string[]> = {
  play: ['Alright — keep the rallies clean.', 'One more point. Focus.'],
  type: ['Just this one function…', 'Okay, compile gods, be kind.'],
  mug: ['Mm. Needed that.', 'Warm cup, clearer head.'],
  read: ['Hmm — that paragraph again.', 'Marking this bit.'],
  arcade: ['High score or bust.', 'One more credit.'],
  drink: ['Sip. Reset. Go.'],
  work: ['Stay on the thread.', 'Almost there.'],
};

function poolIdFromKey(key: string): string {
  return key.startsWith('ollama:') ? key.slice('ollama:'.length) : key;
}

export function PresenceBridge() {
  const lastAside = useRef<Record<string, number>>({});
  const tick = useRef(0);

  // Empty deps: do NOT rebind the interval on every agentPositions identity change.
  useEffect(() => {
    let cancelled = false;
    let id = 0;
    void ensureLocalAgentSession().then((ok) => {
      if (!ok || cancelled) return;
      id = window.setInterval(() => {
        tick.current += 1;
        // Always read latest store — avoid posting a stale positions snapshot.
        const live = useOfficeStore.getState().agentPositions;
        const agents = Object.entries(live).map(([key, p]) => {
          return {
            agentId: poolIdFromKey(key),
            x: p.x,
            z: p.z,
            activity: p.activity ?? null,
            stationId: p.stationId ?? null,
            place: p.place ?? null,
          };
        });
        if (!agents.length) return;

        const asides: Array<{ agentId: string; text: string }> = [];
        if (tick.current % 4 === 0) {
          for (const a of agents) {
            const act = (a.activity || '').toLowerCase();
            if (!act || act === 'idle') continue;
            const lines = ASIDE_LINES[act];
            if (!lines?.length) continue;
            const now = Date.now();
            if ((lastAside.current[a.agentId] ?? 0) + 28_000 > now) continue;
            lastAside.current[a.agentId] = now;
            asides.push({ agentId: a.agentId, text: lines[Math.floor(Math.random() * lines.length)]! });
            if (asides.length >= 2) break;
          }
        }

        void fetch('/api/local-agent/presence', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agents, asides }),
        }).catch(() => {});
      }, 2500);
    });
    return () => {
      cancelled = true;
      if (id) window.clearInterval(id);
    };
  }, []);

  return null;
}
