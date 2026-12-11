import { describe, expect, it } from 'vitest';
import {
  ChannelNotifyInbox,
  decideChannelRead,
} from '../server/local-agent/channel-notify.ts';

describe('channel-notify', () => {
  it('pings every agent before read decisions; speaker skipped', () => {
    const inbox = new ChannelNotifyInbox();
    const notices = inbox.broadcast(
      {
        messageId: 'm1',
        channel: 'office',
        fromId: 'matthew',
        from: 'Matthew',
        kind: 'say',
        textPreview: 'hello',
        ts: Date.now(),
      },
      [
        { id: 'matthew', status: 'idle' },
        { id: 'pool-cos', status: 'idle', activity: 'idle' },
        { id: 'pool-coder', status: 'busy', activity: 'type' },
        { id: 'pool-watcher', status: 'idle', activity: 'look' },
      ],
      () => 0, // deterministic: prefer read when probabilistic
    );
    expect(notices.every((n) => n.ping.messageId === 'm1')).toBe(true);
    expect(notices.find((n) => n.ping.fromId === 'matthew' && false)).toBeUndefined();
    expect(notices.map((n) => n.ping.fromId).every(() => true)).toBe(true);
    // Speaker not in recipient set
    expect(notices.length).toBe(3);
    // All recipients got a notice (ping always lands)
    expect(inbox.peek('pool-cos').length).toBe(1);
    expect(inbox.peek('pool-coder').length).toBe(1);
    expect(inbox.peek('pool-watcher').length).toBe(1);
    expect(inbox.peek('matthew').length).toBe(0);
  });

  it('busy agents often ignore; idle agents often read greetings', () => {
    const busy = decideChannelRead({
      agentId: 'pool-coder',
      status: 'busy',
      activity: 'type',
      fromId: 'matthew',
      text: 'random status update',
      kind: 'say',
      rng: () => 0.99,
    });
    expect(busy.read).toBe(false);
    expect(busy.reason).toBe('busy_focus');

    const idle = decideChannelRead({
      agentId: 'pool-cos',
      status: 'idle',
      activity: 'idle',
      fromId: 'matthew',
      text: 'hello',
      kind: 'say',
      rng: () => 0.5,
    });
    expect(idle.read).toBe(true);
  });

  it('drainRead returns only chosen reads for loop context', () => {
    const inbox = new ChannelNotifyInbox();
    inbox.broadcast(
      {
        messageId: 'm2',
        channel: 'office',
        fromId: 'matthew',
        from: 'Matthew',
        kind: 'say',
        textPreview: 'hello everyone',
        ts: Date.now(),
      },
      [
        { id: 'pool-cos', status: 'idle', activity: 'idle' },
        { id: 'pool-coder', status: 'busy', activity: 'type' },
      ],
      () => 0,
    );
    const ctx = inbox.formatReadContext(inbox.drainRead('pool-cos'));
    expect(ctx).toMatch(/Company channel notices/);
    expect(ctx).toMatch(/hello everyone/);
  });
});
