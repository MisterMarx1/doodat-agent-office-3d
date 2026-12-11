import { describe, expect, it } from 'vitest';
import {
  BANTER_LEAK_PATTERN,
  banterClaimsFalseLocation,
  composeAmbientBanter,
  composeSceneChangeReactions,
  defaultGroundingFor,
  enforceBanterGrounded,
  enforceBanterSpeakable,
  isBanterSpeakable,
  looksLikeBanterTraitLeak,
  looksLikeMetaChatBanter,
  sanitizeBanterSpeech,
} from '../server/local-agent/ambient-banter.ts';
import { AgentPool, DEFAULT_CREW } from '../server/local-agent/pool.ts';
import {
  isFaceEmote,
  OfficeChat,
  sanitizeFaceEmote,
  SPEAK_EMOTES,
} from '../server/local-agent/office-chat.ts';
import type { WorkMode } from '../server/local-agent/work-mode.ts';

function mockChat() {
  const pool = new AgentPool();
  const chat = new OfficeChat(pool, {
    enqueueTask: async () => ({ id: 't1', agentId: 'pool-coder', agentName: 'Coder' }),
    setWorkspace: (p) => p,
    getWorkspace: () => null,
    setWorkMode: (m: WorkMode) => m,
    getWorkMode: () => 'repo' as WorkMode,
  });
  chat.stopAmbientBanter();
  return { pool, chat };
}

describe('ambient banter voice', () => {
  it('spells C-suite titles fully on the crew roster', () => {
    const names = DEFAULT_CREW.map((c) => c.name);
    expect(names).toContain('Chief Financial Officer');
    expect(names).toContain('Chief Operating Officer');
    expect(names).toContain('Chief Technology Officer');
    expect(names).toContain('Chief Information Officer');
    expect(names).toContain('Chief Marketing Officer');
    expect(names).toContain('Chief Human Resources Officer');
    expect(names.some((n) => n === 'CFO' || n === 'COO' || n === 'CTO' || n === 'CIO' || n === 'CMO' || n === 'CHRO')).toBe(
      false,
    );
  });

  it('CANARY: exact CIO trait-leak string never reaches the company channel', () => {
    const leaked =
      'chief information officer, Goot check at the ping pong corner: bouncing a ball once, watching the paddle rack, half-lidded, least privilege for gossip, max warmth for people, secrets stay boring on purpose';
    expect(looksLikeBanterTraitLeak(leaked)).toBe(true);
    expect(isBanterSpeakable(leaked)).toBe(false);
    expect(sanitizeBanterSpeech(leaked)).toBe('');

    const cleaned = enforceBanterSpeakable(leaked, 'the ping-pong corner', 'bouncing a ball once', () => 0.2);
    expect(isBanterSpeakable(cleaned)).toBe(true);
    expect(looksLikeBanterTraitLeak(cleaned)).toBe(false);
    expect(cleaned.toLowerCase()).not.toMatch(BANTER_LEAK_PATTERN);
    expect(cleaned.toLowerCase()).not.toMatch(/half-lidded|least privilege|max warmth|gossip|secrets stay/);

    const { chat } = mockChat();
    // Force a banter-tagged push of the leaked draft through the channel gate.
    const before = chat.list(200).length;
    const posted = (chat as unknown as { push: (p: Record<string, unknown>) => { text: string } }).push({
      kind: 'say',
      tags: ['banter'],
      from: 'Chief Information Officer',
      fromId: 'pool-cio',
      text: leaked,
      face: '🤔',
      color: '#C084FC',
      emote: '🚀',
    });
    expect(posted.text.toLowerCase()).not.toMatch(/half-lidded|least privilege|max warmth|gossip/);
    expect(isBanterSpeakable(posted.text)).toBe(true);
    expect(isFaceEmote(posted.emote ?? '🙂') || posted.emote === undefined).toBe(true);
    expect(sanitizeFaceEmote('🚀')).toBe('🙂');
    expect(chat.list(200).length).toBe(before + 1);
    const last = chat.list(1)[0]!;
    expect(last.text).toBe(posted.text);
    expect(looksLikeBanterTraitLeak(last.text)).toBe(false);
  });

  it('sanitizeBanterSpeech / enforceBanterSpeakable reject trait dumps', () => {
    const leaked =
      'Lingering at the ping-pong corner, chief human resources officer, energy, warm, hello, clear boundary.';
    expect(looksLikeBanterTraitLeak(leaked)).toBe(true);
    expect(sanitizeBanterSpeech(leaked)).toBe('');
    const cleaned = enforceBanterSpeakable(leaked, 'the ping-pong corner', 'lingering', () => 0.1);
    expect(cleaned.toLowerCase()).not.toMatch(/\benergy\b/);
    expect(isBanterSpeakable(cleaned)).toBe(true);
  });

  it('composeAmbientBanter never emits trait-leak or meta chat lines', () => {
    const pool = new AgentPool();
    for (const speaker of pool.list().filter((m) => m.id !== 'pool-ceo')) {
      for (let i = 0; i < 8; i++) {
        const grounding = defaultGroundingFor(speaker);
        const line = composeAmbientBanter({
          speaker,
          present: pool.list(),
          workMode: i % 2 === 0 ? 'repo' : 'dodat',
          workspace: i % 3 === 0 ? String.raw`C:\coding\other-project` : null,
          grounding,
          emote: SPEAK_EMOTES[i % SPEAK_EMOTES.length],
          rng: () => (i * 0.11 + 0.07) % 1,
        });
        expect(isBanterSpeakable(line.text), `${speaker.id}: ${line.text}`).toBe(true);
        expect(looksLikeBanterTraitLeak(line.text), line.text).toBe(false);
        expect(looksLikeMetaChatBanter(line.text)).toBe(false);
        expect(banterClaimsFalseLocation(line.text, grounding), line.text).toBe(false);
        expect(line.text).not.toMatch(/\b(CFO|COO|CTO|CIO|CMO|CHRO)\b/);
        expect(line.text).not.toMatch(/half-lidded|least privilege|max warmth|warm hello|clear boundary/i);
        expect(line.text.toLowerCase()).not.toMatch(/lounge sofa|ping-pong|arcade glow|cafe table/);
        expect(line.place).toBe('my desk');
      }
    }
  });

  it('rejects banter that claims lounge sofa when agent is actually at desk', () => {
    const grounding = {
      place: 'my desk',
      activity: 'taking a quiet beat',
      lookingAt: 'the monitor glow',
      stationId: 'desk',
    };
    const falseLine =
      'half watching the room at the lounge sofa. I\'ll nudge if anyone drifts';
    expect(banterClaimsFalseLocation(falseLine, grounding)).toBe(true);
    const fixed = enforceBanterGrounded(falseLine, grounding, () => 0.2);
    expect(banterClaimsFalseLocation(fixed, grounding)).toBe(false);
    expect(fixed.toLowerCase()).not.toMatch(/lounge sofa|half-watching the room|half watching the room/);
    expect(fixed.toLowerCase()).toMatch(/desk|quiet beat/);

    const line = composeAmbientBanter({
      speaker: {
        id: 'pool-cos',
        name: 'Chief of Staff',
        specialty: 'cos',
        roleLabel: 'Routes chat',
        status: 'idle',
      },
      present: [],
      workMode: 'repo',
      workspace: null,
      grounding,
      rng: () => 0.15,
    });
    expect(line.place).toBe('my desk');
    expect(line.text.toLowerCase()).not.toContain('lounge sofa');
    expect(banterClaimsFalseLocation(line.text, grounding)).toBe(false);
  });

  it('Chief Information Officer lines stay speakable (no privilege/warmth slogans)', () => {
    const pool = new AgentPool();
    const cio = pool.list().find((m) => m.id === 'pool-cio')!;
    expect(cio.name).toBe('Chief Information Officer');
    const line = composeAmbientBanter({
      speaker: cio,
      present: pool.list(),
      workMode: 'repo',
      workspace: null,
      emote: '🧐',
      rng: () => 0.1,
    });
    expect(isBanterSpeakable(line.text)).toBe(true);
    expect(line.text).not.toMatch(/least privilege|max warmth|secrets stay|half-lidded/i);
    expect(line.text.length).toBeGreaterThan(12);
  });

  it('tickAmbientBanter posts a speakable line for an idle speaker', () => {
    const { chat } = mockChat();
    const msg = chat.tickAmbientBanter(Date.now() + 60_000, () => 0.3);
    expect(msg).not.toBeNull();
    expect(msg!.tags).toContain('banter');
    expect(isBanterSpeakable(msg!.text)).toBe(true);
    expect(looksLikeMetaChatBanter(msg!.text)).toBe(false);
    expect(msg!.emote && isFaceEmote(msg!.emote)).toBe(true);
    // Identity is a role icon — not a face emoji.
    expect(isFaceEmote(msg!.face)).toBe(false);
  });

  it('fluffy self-thinking (postSelfAside) goes to whispers, not the company channel', () => {
    const { chat } = mockChat();
    const channelBefore = chat.listAll(100).length;
    const whisper = chat.postSelfAside('pool-coder', 'Just this one function…');
    expect(whisper).not.toBeNull();
    expect(whisper!.mode).toBe('soft');
    expect(whisper!.fromId).toBe(whisper!.toId);
    expect(whisper!.tags).toEqual(expect.arrayContaining(['self', 'banter']));
    expect(chat.listWhispers().some((w) => w.id === whisper!.id)).toBe(true);
    expect(chat.listAll(100).length).toBe(channelBefore);
  });

  it('composeSceneChangeReactions fires a riffing group for dodat / repo / clear', () => {
    const pool = new AgentPool();
    const present = pool.list();
    const rng = () => 0.25;
    for (const kind of ['dodat_on', 'repo_lock', 'repo_clear', 'repo_mode'] as const) {
      const reactions = composeSceneChangeReactions(
        { kind, label: kind === 'repo_lock' ? 'other-project' : null },
        present,
        rng,
      );
      expect(reactions.length).toBeGreaterThanOrEqual(2);
      expect(reactions.every((r) => isBanterSpeakable(r.text))).toBe(true);
      expect(reactions.some((r) => /dodat|Mission Control|repo|wall|mode/i.test(r.text))).toBe(true);
      expect(reactions.every((r) => !/\b(CFO|COO|CTO|CIO|CMO|CHRO)\b/.test(r.text))).toBe(true);
    }
  });

  it('noteSceneChange posts tagged mode banter into the company channel', () => {
    const { chat } = mockChat();
    const posted = chat.noteSceneChange({ kind: 'dodat_on' }, () => 0.4);
    expect(posted.length).toBeGreaterThanOrEqual(2);
    expect(posted.every((m) => m.tags.includes('mode') && m.tags.includes('banter'))).toBe(true);
    expect(posted.every((m) => isBanterSpeakable(m.text))).toBe(true);
    expect(posted.some((m) => /dodat/i.test(m.text))).toBe(true);
  });
});
