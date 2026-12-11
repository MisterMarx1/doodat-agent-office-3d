import { describe, expect, it } from 'vitest';
import { AGENT_ICONS, agentIconFor, isAgentIcon } from '../server/local-agent/agent-icons.ts';
import { isFaceEmote, SPEAK_EMOTES } from '../server/local-agent/face-emotes.ts';
import { DEFAULT_CREW } from '../server/local-agent/pool.ts';
import { OfficeChat, GROK_BUILD_RELAY } from '../server/local-agent/office-chat.ts';
import { AgentPool } from '../server/local-agent/pool.ts';
import type { WorkMode } from '../server/local-agent/work-mode.ts';

describe('agent identity icons', () => {
  it('gives every default crew member a unique non-face identity icon', () => {
    const icons = DEFAULT_CREW.map((c) => agentIconFor(c.id));
    expect(new Set(icons).size).toBeGreaterThanOrEqual(12);
    for (const icon of icons) {
      expect(isFaceEmote(icon)).toBe(false);
      expect(SPEAK_EMOTES.includes(icon as (typeof SPEAK_EMOTES)[number])).toBe(false);
      expect(isAgentIcon(icon)).toBe(true);
    }
  });

  it('keeps Founder, CoS, Quality, Ethics, Watch distinct', () => {
    expect(agentIconFor('matthew')).toBe('◆');
    expect(agentIconFor('pool-cos')).toBe('◈');
    expect(agentIconFor('pool-quality')).toBe('◇');
    expect(agentIconFor('pool-ethics')).toBe('⚖');
    expect(agentIconFor('pool-sentinel')).toBe('◎');
    expect(agentIconFor('pool-coder')).toBe('⌁');
  });

  it('channel posts use role icons for face and face-emojis only on emote', async () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, {
      enqueueTask: async () => ({ id: 't1', agentId: 'pool-coder', agentName: 'Coder' }),
      setWorkspace: (p) => p,
      getWorkspace: () => null,
      setWorkMode: (m: WorkMode) => m,
      getWorkMode: () => 'repo' as WorkMode,
    });
    chat.stopAmbientBanter();
    const ok = await chat.postFounderMessage('Hello crew', { matthewPermission: true });
    expect(ok.ok).toBe(true);
    const founder = ok.messages.find((m) => m.fromId === 'matthew');
    expect(founder?.face).toBe(AGENT_ICONS.matthew);
    expect(isFaceEmote(founder!.face)).toBe(false);
    expect(founder?.emote && isFaceEmote(founder.emote)).toBe(true);
    expect(founder?.relayVia).toBe(GROK_BUILD_RELAY.via);
  });
});
