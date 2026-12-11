/**
 * CoS → Founder urgent escalation (company channel + optional Slack).
 */
import type { WatchOfficerAlert } from './office-health.ts';
import {
  formatFounderSlackText,
  isFounderSlackConfigured,
  postFounderSlackEscalation,
  type FounderSlackEscalation,
} from './slack-founder.ts';

export type { FounderSlackEscalation };

/** Cooldown so Slack / channel are not flooded for the same subject. */
export const FOUNDER_ESCALATION_COOLDOWN_MS = 10 * 60_000;

const lastByKey = new Map<string, number>();

export function resetFounderEscalationCooldowns(): void {
  lastByKey.clear();
}

function cooldownAllows(key: string, now: number): boolean {
  const prev = lastByKey.get(key);
  if (prev != null && now - prev < FOUNDER_ESCALATION_COOLDOWN_MS) return false;
  lastByKey.set(key, now);
  return true;
}

export function escalationFromWatchAlert(alert: WatchOfficerAlert): FounderSlackEscalation {
  return {
    subject: `Office health ${alert.severity}: staff cannot clear flags`,
    rundown: alert.summary,
    attempted:
      `Chief Watch Officer raised a ${alert.severity} alert (${alert.domain}). ` +
      `Chief of Staff action=${alert.cosAction}. Flags: ${alert.metrics.flags.join(', ') || 'none'}. ` +
      `Busy=${alert.metrics.busyCount} idle=${alert.metrics.idleCount} err=${alert.metrics.tasksError}.`,
    recommendation:
      alert.founderRecommendation?.trim() ||
      'Review saturated crew / repeated failures with Chief of Staff; unlock capacity or intervene on the live site.',
    severity: alert.severity === 'critical' ? 'critical' : 'urgent',
    source: 'watch_health',
  };
}

export function escalationFromPatrolDeadEnd(opts: {
  summary: string;
  taskPreview: string;
  specialty: string;
  reason: string;
}): FounderSlackEscalation {
  return {
    subject: `Patrol critical — cannot dispatch: ${opts.summary}`.slice(0, 140),
    rundown: opts.taskPreview.slice(0, 800),
    attempted:
      `Chief of Staff tried to enqueue a ${opts.specialty} task from live-site patrol but failed: ${opts.reason}. ` +
      `Crew is saturated or the local model runtime is unavailable.`,
    recommendation:
      'Check Ollama / free a specialist, or intervene on dodat.ai directly. Reply in the company channel once unblocked.',
    severity: 'critical',
    source: 'dodat_patrol',
  };
}

export interface FounderEscalationSink {
  /** Visible company-channel announcement. */
  announce: (esc: FounderSlackEscalation, slackArmed: boolean) => void;
  /** Optional inject for tests. */
  postSlack?: typeof postFounderSlackEscalation;
  now?: number;
}

/**
 * Deduped CoS→Matthew escalation. Always announces in-channel when allowed by cooldown;
 * Slack fires only when webhook env is set.
 */
export async function escalateToFounder(
  esc: FounderSlackEscalation,
  sink: FounderEscalationSink,
): Promise<{ announced: boolean; slack: Awaited<ReturnType<typeof postFounderSlackEscalation>> }> {
  const now = sink.now ?? Date.now();
  const key = `${esc.source ?? 'cos'}:${esc.subject}`;
  if (!cooldownAllows(key, now)) {
    return { announced: false, slack: { ok: true, skipped: true } };
  }
  const armed = isFounderSlackConfigured();
  sink.announce(esc, armed);
  const post = sink.postSlack ?? postFounderSlackEscalation;
  const slack = await post(esc);
  return { announced: true, slack };
}

/** Test helper — format only. */
export function previewFounderEscalation(esc: FounderSlackEscalation): string {
  return formatFounderSlackText(esc);
}
