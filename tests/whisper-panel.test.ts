import { describe, expect, it } from 'vitest';
import {
  agentKeyFromPoolId,
  hasUnreadWhispers,
  poolIdsForAgentKey,
  unreadWhisperKeys,
  whispersForAgent,
  type SessionWhisper,
} from '../src/state/whispers.ts';

const sample = (partial: Partial<SessionWhisper> & Pick<SessionWhisper, 'id' | 'fromId' | 'toId' | 'ts'>): SessionWhisper => ({
  from: partial.from ?? partial.fromId,
  to: partial.to ?? partial.toId,
  text: partial.text ?? 'hello',
  mode: partial.mode ?? 'soft',
  ...partial,
});

describe('whisper key mapping', () => {
  it('maps matthew and pool-ceo to the same office key', () => {
    expect(agentKeyFromPoolId('matthew')).toBe('ollama:pool-ceo');
    expect(agentKeyFromPoolId('pool-coder')).toBe('ollama:pool-coder');
    expect(poolIdsForAgentKey('ollama:pool-ceo')).toEqual(['pool-ceo', 'matthew']);
  });
});

describe('whisper unread + filter', () => {
  const whispers = [
    sample({ id: '1', ts: 1000, fromId: 'pool-coder', toId: 'pool-cos', text: 'ping' }),
    sample({ id: '2', ts: 2000, fromId: 'matthew', toId: 'pool-coder', text: 'ack' }),
  ];

  it('lists whispers involving the agent (from or to)', () => {
    const coder = whispersForAgent(whispers, 'ollama:pool-coder');
    expect(coder.map((w) => w.id)).toEqual(['1', '2']);
    expect(whispersForAgent(whispers, 'ollama:pool-cos').map((w) => w.id)).toEqual(['1']);
    expect(whispersForAgent(whispers, 'ollama:pool-ceo').map((w) => w.id)).toEqual(['2']);
  });

  it('marks unread until seenAt catches up', () => {
    expect(hasUnreadWhispers(whispers, 'ollama:pool-coder', undefined)).toBe(true);
    expect(hasUnreadWhispers(whispers, 'ollama:pool-coder', 1500)).toBe(true);
    expect(hasUnreadWhispers(whispers, 'ollama:pool-coder', 2000)).toBe(false);
    expect(hasUnreadWhispers(whispers, 'ollama:pool-watcher', undefined)).toBe(false);
  });

  it('collects unread keys for badge sweep', () => {
    const keys = unreadWhisperKeys(whispers, { 'ollama:pool-cos': 5000 });
    expect(keys.has('ollama:pool-coder')).toBe(true);
    expect(keys.has('ollama:pool-ceo')).toBe(true);
    expect(keys.has('ollama:pool-cos')).toBe(false);
  });
});
