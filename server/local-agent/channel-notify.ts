/**
 * Broadcast channel notification layer.
 *
 * Every company-channel line pings **all** office agents first (busy or idle).
 * Each agent then independently decides whether to *read* or *ignore* based on
 * activity — notification is universal; reading is optional (not a forced read).
 *
 * Pattern: thin local pub/sub inbox (WoW-style “chat exists” awareness), not a
 * forced mention fan-out.
 */
import type { PoolAgentStatus } from './pool.ts';

export interface ChannelPing {
  messageId: string;
  channel: string;
  fromId: string;
  from: string;
  kind: string;
  textPreview: string;
  ts: number;
}

export interface ChannelNotice {
  ping: ChannelPing;
  /** True when the agent chose to read after being notified. */
  read: boolean;
  reason: string;
  decidedAt: number;
}

export interface ChannelNotifyAgent {
  id: string;
  status: PoolAgentStatus;
  /** Crowd activity when known (`type` | `play` | `idle` | …). */
  activity?: string | null;
}

const MAX_PER_AGENT = 24;

/**
 * Per-agent read decision *after* the universal ping.
 * Busy / deep-focus agents mostly ignore; idle agents usually read.
 */
export function decideChannelRead(opts: {
  agentId: string;
  status: PoolAgentStatus;
  activity?: string | null;
  fromId: string;
  text: string;
  kind: string;
  rng?: () => number;
}): { read: boolean; reason: string } {
  const rng = opts.rng ?? Math.random;
  if (opts.kind === 'system' && opts.fromId === 'system') {
    return { read: false, reason: 'system_skip' };
  }

  const t = opts.text.toLowerCase();
  const greeting = /\b(hi|hello|hey|yo|good\s+(morning|afternoon|evening))\b/.test(t);
  const question = t.includes('?');
  const addressedRoom = /\b(everyone|anybody|anyone|team|crew|office)\b/.test(t);
  const act = (opts.activity || '').toLowerCase();
  const deepFocus =
    opts.status === 'busy' ||
    act === 'type' ||
    act === 'laptop' ||
    act === 'play' ||
    act === 'work';

  if (deepFocus) {
    // Still notified; only read when the line looks room-relevant or light.
    if (greeting || addressedRoom) {
      if (rng() < 0.55) return { read: true, reason: 'busy_room_aware' };
      return { read: false, reason: 'busy_focus' };
    }
    if (question && rng() < 0.2) return { read: true, reason: 'busy_glance' };
    return { read: false, reason: 'busy_focus' };
  }

  // Idle / light activity — usually read.
  if (greeting || addressedRoom || question) return { read: true, reason: 'idle_attend' };
  if (rng() < 0.72) return { read: true, reason: 'idle_read' };
  return { read: false, reason: 'idle_ignore' };
}

export class ChannelNotifyInbox {
  private byAgent = new Map<string, ChannelNotice[]>();

  /**
   * Universal ping → then per-agent read decision.
   * Speaker is skipped (they already know what they posted).
   */
  broadcast(
    ping: ChannelPing,
    agents: readonly ChannelNotifyAgent[],
    rng?: () => number,
  ): ChannelNotice[] {
    const out: ChannelNotice[] = [];
    for (const a of agents) {
      if (!a.id || a.id === ping.fromId) continue;
      // Ping always lands; read is optional.
      const decision = decideChannelRead({
        agentId: a.id,
        status: a.status,
        activity: a.activity,
        fromId: ping.fromId,
        text: ping.textPreview,
        kind: ping.kind,
        rng,
      });
      const notice: ChannelNotice = {
        ping,
        read: decision.read,
        reason: decision.reason,
        decidedAt: Date.now(),
      };
      const q = this.byAgent.get(a.id) ?? [];
      q.push(notice);
      if (q.length > MAX_PER_AGENT) q.splice(0, q.length - MAX_PER_AGENT);
      this.byAgent.set(a.id, q);
      out.push(notice);
    }
    return out;
  }

  /** Notices this agent was pinged about (read + ignored). */
  peek(agentId: string): ChannelNotice[] {
    return [...(this.byAgent.get(agentId) ?? [])];
  }

  /** Drain only the ones they chose to read (for mid-task context). */
  drainRead(agentId: string): ChannelNotice[] {
    const q = this.byAgent.get(agentId) ?? [];
    const read = q.filter((n) => n.read);
    this.byAgent.set(
      agentId,
      q.filter((n) => !n.read),
    );
    return read;
  }

  /** Drop ignored leftovers so queues don't grow forever. */
  pruneIgnored(agentId: string, olderThanMs = 60_000, now = Date.now()): void {
    const q = this.byAgent.get(agentId) ?? [];
    this.byAgent.set(
      agentId,
      q.filter((n) => n.read || now - n.decidedAt < olderThanMs),
    );
  }

  formatReadContext(notices: ChannelNotice[]): string | null {
    if (!notices.length) return null;
    const lines = notices.slice(-6).map((n) => {
      const p = n.ping;
      return `- [${p.channel}] ${p.from}: "${p.textPreview.slice(0, 160)}" (you chose to read; reason=${n.reason})`;
    });
    return [
      '[Company channel notices — you were pinged on every line; these are ones you chose to read.]',
      'Factor them in if relevant. Do not abandon your current task.',
      ...lines,
    ].join('\n');
  }

  clear(): void {
    this.byAgent.clear();
  }
}
