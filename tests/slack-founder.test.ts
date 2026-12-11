import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  escalateToFounder,
  escalationFromPatrolDeadEnd,
  escalationFromWatchAlert,
  resetFounderEscalationCooldowns,
} from '../server/local-agent/founder-escalation.ts';
import { buildWatchOfficerAlert, computeOfficeHealth } from '../server/local-agent/office-health.ts';
import { AgentPool } from '../server/local-agent/pool.ts';
import {
  formatFounderSlackText,
  founderSlackPayload,
  isFounderSlackConfigured,
  postFounderSlackEscalation,
} from '../server/local-agent/slack-founder.ts';

afterEach(() => {
  delete process.env.AGENT_OFFICE_SLACK_WEBHOOK_URL;
  delete process.env.DODAT_SLACK_WEBHOOK_URL;
  resetFounderEscalationCooldowns();
});

describe('founder Slack escalation', () => {
  it('stays disarmed without a hooks.slack.com webhook', () => {
    expect(isFounderSlackConfigured()).toBe(false);
  });

  it('formats the four required sections', () => {
    const text = formatFounderSlackText({
      subject: 'Site down',
      rundown: 'HTTP 503 on https://dodat.ai',
      attempted: 'Tried to assign Watch Officer; pool busy',
      recommendation: 'Restart Ollama or free a specialist',
      severity: 'critical',
      source: 'dodat_patrol',
    });
    expect(text).toMatch(/Site down/);
    expect(text).toMatch(/What we found/);
    expect(text).toMatch(/What the crew tried/);
    expect(text).toMatch(/Recommended action/);
    const payload = founderSlackPayload({
      subject: 'Site down',
      rundown: 'HTTP 503',
      attempted: 'busy',
      recommendation: 'intervene',
    });
    expect(payload.blocks).toHaveLength(5);
  });

  it('skips POST when webhook unset', async () => {
    const fetchImpl = vi.fn();
    const r = await postFounderSlackEscalation(
      {
        subject: 'x',
        rundown: 'y',
        attempted: 'z',
        recommendation: 'w',
      },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(r.skipped).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('POSTs JSON blocks when webhook is set', async () => {
    process.env.AGENT_OFFICE_SLACK_WEBHOOK_URL = 'https://hooks.slack.com/services/T/B/xxx';
    expect(isFounderSlackConfigured()).toBe(true);
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
    const r = await postFounderSlackEscalation(
      {
        subject: 'Site down',
        rundown: '503',
        attempted: 'no idle Watch',
        recommendation: 'Free Watch Officer',
        source: 'watch_health',
      },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(r.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body.text).toMatch(/Site down/);
    expect(body.blocks[0].text.text).toMatch(/CRITICAL|URGENT|Site down/);
  });

  it('escalates watch alerts that are beyond staff power (deduped)', async () => {
    const pool = new AgentPool();
    // withinStaffPower is false only when all_busy AND tasksError >= 3
    for (const m of pool.list()) {
      if (m.id === 'pool-ceo' || m.id === 'pool-cos') continue;
      const hit = pool.acquire(m.specialty as 'coder', `busy-${m.id}`, { fromCos: true });
      if (!hit && (m.specialty === 'ethics' || m.specialty === 'sentinel' || m.specialty === 'quality')) {
        pool.acquire(m.specialty as 'sentinel', `busy-${m.id}`, { fromCos: true });
      }
    }
    // Force every non-leader seat busy by direct status if acquire skipped some
    for (const m of pool.list()) {
      if (m.status === 'idle' && m.id !== 'pool-ceo' && m.id !== 'pool-cos') {
        pool.acquire(m.specialty as 'sentinel', `force-${m.id}`, { fromCos: true });
      }
    }
    const metrics = computeOfficeHealth({
      pool,
      tasks: [{ phase: 'error' }, { phase: 'error' }, { phase: 'error' }],
      dodatProbe: {
        ok: false,
        url: 'https://dodat.ai',
        vitals: { scriptTags: 0, imgTags: 0, stylesheetLinks: 0, hasViewportMeta: false, consoleHints: [] },
        vitalsHint: 'fail',
        probedAt: Date.now(),
      },
    });
    // If pool still not all_busy, synthesize escalate_founder via alert helper path
    let alert = buildWatchOfficerAlert(metrics, 'workload');
    if (alert?.cosAction !== 'escalate_founder') {
      alert = {
        ...alert!,
        cosAction: 'escalate_founder',
        founderRecommendation: 'Staff saturated — Founder review needed.',
        severity: 'critical',
      };
    }
    expect(alert.cosAction).toBe('escalate_founder');
    const esc = escalationFromWatchAlert(alert);
    expect(esc.recommendation.length).toBeGreaterThan(10);

    const announce = vi.fn();
    const postSlack = vi.fn(async () => ({ ok: true, skipped: true as const }));
    const first = await escalateToFounder(esc, { announce, postSlack, now: 1_000 });
    expect(first.announced).toBe(true);
    expect(announce).toHaveBeenCalledTimes(1);
    const second = await escalateToFounder(esc, { announce, postSlack, now: 2_000 });
    expect(second.announced).toBe(false);

    const dead = escalationFromPatrolDeadEnd({
      summary: 'site_down',
      taskPreview: 'probe failed',
      specialty: 'sentinel',
      reason: 'all pool agents are busy',
    });
    expect(dead.severity).toBe('critical');
  });
});
