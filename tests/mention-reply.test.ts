import { describe, expect, it } from 'vitest';
import { AgentPool } from '../server/local-agent/pool.ts';
import { evaluateMentionReply, extractMentions } from '../server/local-agent/mention-reply.ts';
import { OfficeChat } from '../server/local-agent/office-chat.ts';
import type { WorkMode } from '../server/local-agent/work-mode.ts';

function stubRunner() {
  return {
    enqueueTask: async () => ({ id: 't1', agentId: 'pool-coder', agentName: 'Coder' }),
    setWorkspace: (p: string | null) => p,
    getWorkspace: () => null as string | null,
    setWorkMode: (m: WorkMode) => m,
    getWorkMode: () => 'repo' as WorkMode,
  };
}

describe('extractMentions', () => {
  it('finds named agents and skips the speaker', () => {
    const hits = extractMentions('Hey Watcher — anything moving?', 'pool-coder');
    expect(hits.map((h) => h.id)).toEqual(['pool-watcher']);
  });

  it('does not treat Matthew as an auto-reply target', () => {
    expect(extractMentions('Thanks Matthew', 'pool-cos')).toEqual([]);
  });
});

describe('evaluateMentionReply', () => {
  const always = () => 0; // force accept when otherwise borderline

  it('replies to a direct ask at the named role', () => {
    const d = evaluateMentionReply({
      mentionedId: 'pool-watcher',
      mentionedName: 'Watcher',
      fromId: 'pool-coder',
      fromName: 'Coder',
      text: 'Hey Watcher, anything moving on the board?',
      rng: always,
    });
    expect(d.reply).toBe(true);
    expect(d.text).toMatch(/Coder/);
    expect(d.reason).toBe('direct_ask');
  });

  it('usually stays quiet on a pure name-drop', () => {
    const d = evaluateMentionReply({
      mentionedId: 'pool-reviewer',
      mentionedName: 'Reviewer',
      fromId: 'pool-cto',
      fromName: 'Chief Technology Officer',
      text: 'Talked to Reviewer earlier about process.',
      rng: () => 0.99,
    });
    expect(d.reply).toBe(false);
    expect(d.reason).toBe('name_drop');
  });
});

describe('OfficeChat mention fan-out', () => {
  it('lets ambient-style mention optionally produce a mention-reply line', () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, stubRunner());
    chat.stopAmbientBanter();
    const before = chat.list(200).length;
    const replies = chat.considerMentionReplies(
      {
        id: 'x',
        ts: Date.now(),
        kind: 'say',
        channel: 'office',
        tags: ['banter'],
        from: 'Coder',
        fromId: 'pool-coder',
        text: 'Hey Watcher, anything moving on the board?',
        face: '💻',
        color: '#6EE7D8',
      },
      () => 0,
    );
    expect(replies.length).toBeGreaterThanOrEqual(1);
    expect(replies[0]!.fromId).toBe('pool-watcher');
    expect(replies[0]!.tags).toContain('mention-reply');
    expect(chat.list(200).length).toBe(before + replies.length);
  });

  it('does not loop mention-replies into further fan-out', () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, stubRunner());
    chat.stopAmbientBanter();
    const replies = chat.considerMentionReplies(
      {
        id: 'y',
        ts: Date.now(),
        kind: 'say',
        channel: 'office',
        tags: ['banter', 'mention-reply'],
        from: 'Watcher',
        fromId: 'pool-watcher',
        text: 'Coder — board is quiet.',
        face: '👀',
        color: '#FFB36B',
      },
      () => 0,
    );
    expect(replies).toEqual([]);
  });

  it('does not turn a self-aside into a directed reply', () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, stubRunner());
    chat.stopAmbientBanter();
    const replies = chat.considerMentionReplies(
      {
        id: 'aside-1',
        ts: Date.now(),
        kind: 'aside',
        channel: 'office',
        tags: ['aside', 'banter'],
        from: 'Coder',
        fromId: 'pool-coder',
        text: 'Hey Watcher, one more point. Focus.',
        face: '⌁',
        color: '#6EE7D8',
      },
      () => 0,
    );
    expect(replies).toEqual([]);
    expect(chat.listWhispers()).toEqual([]);
  });
});

describe('postSelfAside', () => {
  it('stores a soft self-whisper for the Wisp tab, not a company-channel aside', () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, stubRunner());
    chat.stopAmbientBanter();
    const before = chat.listAll(50).length;
    const msg = chat.postSelfAside('pool-coder', 'One more point. Focus.');
    expect(msg).not.toBeNull();
    expect(msg?.fromId).toBe('pool-coder');
    expect(msg?.toId).toBe('pool-coder');
    expect(msg?.mode).toBe('soft');
    expect(msg?.tags).toEqual(expect.arrayContaining(['self', 'banter']));
    expect(msg?.text).toBe('One more point. Focus.');
    expect(chat.listWhispers().some((w) => w.id === msg!.id)).toBe(true);
    expect(chat.listAll(50).length).toBe(before);
    expect(chat.listAll(50).every((m) => m.kind !== 'aside')).toBe(true);
  });

  it('accepts patrol tags for probe self-whispers', () => {
    const pool = new AgentPool();
    const chat = new OfficeChat(pool, stubRunner());
    chat.stopAmbientBanter();
    const msg = chat.postSelfAside('pool-sentinel', '[site health] 200 · ok', {
      tags: ['self', 'patrol'],
    });
    expect(msg?.tags).toEqual(expect.arrayContaining(['self', 'patrol']));
    expect(chat.list(100, 'office').some((m) => m.text.includes('[site health]'))).toBe(false);
  });
});
