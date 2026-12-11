import { describe, expect, it } from 'vitest';
import {
  buildBlockEscalationReport,
  canIssueBlockingWhisper,
  canWhisper,
  escalationChainToFounder,
  formatEscalationReport,
  immediateSuperiorId,
  isSuperior,
  MATTHEW_ID,
  resolveWhisperMode,
} from '../server/local-agent/hierarchy.ts';
import { WhisperInbox } from '../server/local-agent/whisper-inbox.ts';

describe('hierarchy whisper permissions', () => {
  it('allows Matthew to whisper anyone; peers cannot', () => {
    expect(canWhisper(MATTHEW_ID, 'pool-coder')).toBe(true);
    expect(canWhisper('pool-coder', 'pool-watcher')).toBe(false);
    expect(canWhisper('pool-cto', 'pool-coder')).toBe(true);
    expect(canWhisper('pool-coder', 'pool-cto')).toBe(true);
  });

  it('allows any superior to issue blocking whispers — not CoS-only', () => {
    expect(canIssueBlockingWhisper(MATTHEW_ID, 'pool-cos')).toBe(true);
    expect(canIssueBlockingWhisper('pool-cos', 'pool-cto')).toBe(true);
    expect(canIssueBlockingWhisper('pool-cto', 'pool-coder')).toBe(true);
    expect(canIssueBlockingWhisper('pool-coder', 'pool-cto')).toBe(false);
    expect(isSuperior('pool-cfo', 'pool-reviewer')).toBe(true);
  });

  it('resolves soft by default and rejects blocking from subordinates', () => {
    expect(resolveWhisperMode('pool-cto', 'pool-coder', 'soft')).toEqual({ ok: true, mode: 'soft' });
    expect(resolveWhisperMode('pool-coder', 'pool-cto', 'blocking').ok).toBe(false);
    expect(resolveWhisperMode('pool-cos', 'pool-cmo', 'blocking')).toEqual({ ok: true, mode: 'blocking' });
  });
});

describe('blocking escalation (no draft / no restart)', () => {
  it('preps the chain to Founder & CEO', () => {
    expect(immediateSuperiorId('pool-coder')).toBe('pool-cos');
    expect(immediateSuperiorId('pool-cto')).toBe('pool-cos');
    expect(immediateSuperiorId('pool-cos')).toBe(MATTHEW_ID);
    expect(immediateSuperiorId(MATTHEW_ID)).toBeNull();
    expect(escalationChainToFounder('pool-coder')).toEqual(['pool-cos', MATTHEW_ID]);
    expect(escalationChainToFounder('pool-cos')).toEqual([MATTHEW_ID]);
  });

  it('builds an upward report with task, reason, and chain', () => {
    const r = buildBlockEscalationReport({
      blockerId: 'pool-cto',
      subordinateId: 'pool-coder',
      taskSummary: 'Rewrite landing hero',
      blockReason: 'Off-brand palette',
      context: 'Touched DESIGN tokens',
    });
    expect(r.reportToId).toBe('pool-cos');
    expect(r.chainAbove).toEqual([MATTHEW_ID]);
    expect(r.decision).toBe('pending');
    expect(formatEscalationReport(r)).toMatch(/Chief Technology Officer blocked Coder/);
    expect(formatEscalationReport(r)).toMatch(/Off-brand palette/);
    expect(formatEscalationReport(r)).not.toMatch(/draft|restart/i);
  });

  it('delivers blocking whisper as escalation, not a draft restart', () => {
    const inbox = new WhisperInbox();
    const report = inbox.deliver({
      id: 'w1',
      ts: Date.now(),
      fromId: 'pool-cos',
      from: 'Chief of Staff',
      toId: 'pool-coder',
      to: 'Coder',
      text: 'Stop — wrong folder',
      mode: 'blocking',
      taskSummary: 'Edit README',
    });
    expect(report?.reportToId).toBe(MATTHEW_ID);
    expect(inbox.peekBlocking('pool-coder')).toBeTruthy();
    expect(inbox.listEscalations(MATTHEW_ID).length).toBe(1);

    const passed = inbox.resolveEscalation(MATTHEW_ID, 'pool-coder', 'pass_up');
    // Founder is top — pass_up stays pending at Founder
    expect(passed?.decision).toBe('pending');

    const absorbed = inbox.resolveEscalation(MATTHEW_ID, 'pool-coder', 'absorb');
    expect(absorbed?.decision).toBe('absorb');
    expect(inbox.peekBlocking('pool-coder')).toBeUndefined();
  });

  it('formats soft mid-task context for the agent loop and drains the queue', () => {
    const inbox = new WhisperInbox();
    inbox.deliver({
      id: 's1',
      ts: Date.now(),
      fromId: 'pool-cos',
      from: 'Chief of Staff',
      toId: 'pool-coder',
      to: 'Coder',
      text: 'Prefer the smaller hero copy',
      mode: 'soft',
    });
    inbox.deliver({
      id: 's2',
      ts: Date.now(),
      fromId: 'pool-cto',
      from: 'Chief Technology Officer',
      toId: 'pool-coder',
      to: 'Coder',
      text: 'Keep the interface thin',
      mode: 'soft',
    });
    const soft = inbox.drainSoft('pool-coder');
    expect(soft).toHaveLength(2);
    const ctx = inbox.formatSoftContext(soft);
    expect(ctx).toMatch(/WHISPERS \(soft mid-task context/);
    expect(ctx).toMatch(/Prefer the smaller hero copy/);
    expect(ctx).toMatch(/Keep the interface thin/);
    expect(ctx).toMatch(/do not abandon/);
    expect(inbox.drainSoft('pool-coder')).toEqual([]);
  });

  it('pass_up walks the full chain to Founder & CEO', () => {
    const inbox = new WhisperInbox();
    // C-suite blocks hands-on → report lands on Chief of Staff
    inbox.deliver({
      id: 'w2',
      ts: Date.now(),
      fromId: 'pool-cto',
      from: 'Chief Technology Officer',
      toId: 'pool-coder',
      to: 'Coder',
      text: 'Wrong abstraction',
      mode: 'blocking',
      taskSummary: 'Refactor auth',
    });
    expect(inbox.listEscalations('pool-cos')).toHaveLength(1);
    const forwarded = inbox.resolveEscalation('pool-cos', 'pool-coder', 'pass_up');
    expect(forwarded?.reportToId).toBe(MATTHEW_ID);
    expect(inbox.listEscalations(MATTHEW_ID).some((r) => r.decision === 'pending')).toBe(true);
    expect(inbox.peekBlocking('pool-coder')).toBeTruthy();
  });
});
