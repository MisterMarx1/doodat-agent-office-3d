/**
 * Session whisper helpers — map pool ids ↔ office agent keys and derive unread badges.
 */

export interface SessionWhisper {
  id: string;
  ts: number;
  from: string;
  fromId: string;
  to: string;
  toId: string;
  text: string;
  mode: string;
  emote?: string;
}

/** Stable 3D / store key for a pool (or matthew) id. */
export function agentKeyFromPoolId(id: string): string {
  if (id === 'matthew') return 'ollama:pool-ceo';
  if (id.startsWith('ollama:')) return id;
  return `ollama:${id}`;
}

/** Pool ids that count as the same office character for a store key. */
export function poolIdsForAgentKey(agentKey: string): string[] {
  const id = agentKey.startsWith('ollama:') ? agentKey.slice('ollama:'.length) : agentKey;
  if (id === 'pool-ceo' || id === 'matthew') return ['pool-ceo', 'matthew'];
  return [id];
}

export function whisperInvolvesAgent(w: SessionWhisper, agentKey: string): boolean {
  const ids = poolIdsForAgentKey(agentKey);
  return ids.includes(w.fromId) || ids.includes(w.toId);
}

export function whispersForAgent(whispers: readonly SessionWhisper[], agentKey: string): SessionWhisper[] {
  return whispers.filter((w) => whisperInvolvesAgent(w, agentKey));
}

/** True when the agent has whispers newer than the last time Matthew opened their panel. */
export function hasUnreadWhispers(
  whispers: readonly SessionWhisper[],
  agentKey: string,
  seenAt: number | undefined,
): boolean {
  const seen = seenAt ?? 0;
  return whispers.some((w) => whisperInvolvesAgent(w, agentKey) && w.ts > seen);
}

/** Agent keys that currently have unread whisper activity. */
export function unreadWhisperKeys(
  whispers: readonly SessionWhisper[],
  seenAtByKey: Record<string, number>,
): Set<string> {
  const keys = new Set<string>();
  for (const w of whispers) {
    for (const id of [w.fromId, w.toId]) {
      const key = agentKeyFromPoolId(id);
      if (hasUnreadWhispers(whispers, key, seenAtByKey[key])) keys.add(key);
    }
  }
  return keys;
}
