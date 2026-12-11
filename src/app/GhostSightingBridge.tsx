/**
 * Turns proximity ghost sightings into speech bubbles.
 * Agents treat Matthew's ghost as a positive, funny good omen.
 * (Client-local copy of lines — avoids bundling server/local-agent into the UI.)
 */
import { useEffect } from 'react';
import { useOfficeStore } from '../state/store.ts';

const LINES: Record<string, string[]> = {
  cos: [
    "Whoa — Matthew's ghost just floated past. Friendly haunt; I'll keep the floor clear.",
    "Positive spectral ping: Founder vibes in translucent mode. Love that for us.",
  ],
  coder: [
    "Is that… Matthew's ghost? Hi boss. Don't mind me, just shipping through the ectoplasm.",
    "Ghost Founder spotted. If he clicks my desk I'm taking it as a code review.",
  ],
  watcher: ["Motion alert, but soft: translucent Matthew on the floor. Tagging it as good omen."],
  reviewer: ['Approved: ghost Matthew. No findings. Please haunt the happy path.'],
  cmo: ['Brand moment — Founder ghost, soft glow, zero spook. Keeping the tone sunny.'],
  chro: ["Hello, friendly ghost. Boundaries still apply, but you're always welcome on the floor."],
  cfo: ['Spectral Founder costs zero attention budget. Allowing it.'],
  cio: ['Ghost Matthew is see-through and kind. Logging a warm note.'],
  general: ["Matthew's ghost just waved through. Good haunt day."],
};

function specialtyFromKey(key: string): string {
  if (key.includes('pool-cos')) return 'cos';
  if (key.includes('pool-coder')) return 'coder';
  if (key.includes('pool-watcher')) return 'watcher';
  if (key.includes('pool-reviewer')) return 'reviewer';
  if (key.includes('pool-cmo')) return 'cmo';
  if (key.includes('pool-chro')) return 'chro';
  if (key.includes('pool-cfo')) return 'cfo';
  if (key.includes('pool-cio')) return 'cio';
  if (key.includes('pool-cto')) return 'cto';
  if (key.includes('pool-coo')) return 'coo';
  return 'general';
}

function pickLine(specialty: string): string {
  const list = LINES[specialty] ?? LINES.general!;
  return list[Math.floor(Math.random() * list.length)]!;
}

export function GhostSightingBridge() {
  const pushSpeech = useOfficeStore((s) => s.pushSpeech);
  const consume = useOfficeStore((s) => s.consumeGhostSightings);
  const sightings = useOfficeStore((s) => s.ghostSightings);

  useEffect(() => {
    if (!sightings.length) return;
    const batch = consume();
    for (const s of batch) {
      const text = pickLine(specialtyFromKey(s.agentKey));
      pushSpeech(s.agentKey, {
        face: '👻',
        text,
        color: '#A8D8FF',
        emote: '😊',
        ttlMs: 7_000,
      });
    }
  }, [sightings, consume, pushSpeech]);

  return null;
}
