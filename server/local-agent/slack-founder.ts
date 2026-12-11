/**
 * Urgent Founder escalations → Matthew's Slack (Incoming Webhook).
 *
 * Pattern mirrored from dodatdotai `backend/src/launch/slack.ts`:
 * optional webhook URL, fire-and-forget, never throws into the CoS path.
 *
 * Activate with either:
 *   AGENT_OFFICE_SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
 *   DODAT_SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
 * Unset → no-op (escalations still post in the company channel).
 */

export interface FounderSlackEscalation {
  /** (1) Clear subject line stating the issue. */
  subject: string;
  /** (2) Rundown of what was found. */
  rundown: string;
  /** (3) What agents attempted / why they cannot handle it. */
  attempted: string;
  /** (4) Recommended action for Matthew. */
  recommendation: string;
  severity?: 'urgent' | 'critical';
  /** e.g. patrol, watch_health, cos */
  source?: string;
}

export function founderSlackWebhookUrl(): string {
  return (
    process.env.AGENT_OFFICE_SLACK_WEBHOOK_URL?.trim() ||
    process.env.DODAT_SLACK_WEBHOOK_URL?.trim() ||
    ''
  );
}

export function isFounderSlackConfigured(): boolean {
  return founderSlackWebhookUrl().startsWith('https://hooks.slack.com/');
}

/** Plain-text body (also used as Slack fallback `text`). */
export function formatFounderSlackText(esc: FounderSlackEscalation): string {
  const sev = (esc.severity ?? 'urgent').toUpperCase();
  const src = esc.source ? ` · via ${esc.source}` : '';
  return [
    `*[${sev}] ${esc.subject}*${src}`,
    '',
    '*What we found*',
    esc.rundown.trim(),
    '',
    '*What the crew tried / why stuck*',
    esc.attempted.trim(),
    '',
    '*Recommended action*',
    esc.recommendation.trim(),
  ].join('\n');
}

export function founderSlackPayload(esc: FounderSlackEscalation): Record<string, unknown> {
  const text = formatFounderSlackText(esc);
  const sev = (esc.severity ?? 'urgent').toUpperCase();
  return {
    text,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: `[${sev}] ${esc.subject}`.slice(0, 150), emoji: true },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*What we found*\n${esc.rundown.trim()}`.slice(0, 2900),
        },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*What the crew tried / why stuck*\n${esc.attempted.trim()}`.slice(0, 2900),
        },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Recommended action*\n${esc.recommendation.trim()}`.slice(0, 2900),
        },
      },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `Dodat Agent Office · Chief of Staff → Matthew${esc.source ? ` · ${esc.source}` : ''}`,
          },
        ],
      },
    ],
  };
}

/**
 * Best-effort POST to the Incoming Webhook. Returns skipped when unset.
 * Never throws — callers may void the promise.
 */
export async function postFounderSlackEscalation(
  esc: FounderSlackEscalation,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; skipped?: boolean; status?: number; error?: string }> {
  const url = founderSlackWebhookUrl();
  if (!url) return { ok: true, skipped: true };
  try {
    const { allowlistedFetch } = await import('../core/egress.ts');
    const fetched = await allowlistedFetch(
      url,
      'slack_webhook',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(founderSlackPayload(esc)),
      },
      { fetchImpl: opts.fetchImpl, checkDns: true },
    );
    if (!fetched.ok) {
      return { ok: false, error: fetched.error };
    }
    const res = fetched.response;
    if (res.status < 200 || res.status >= 300) {
      console.warn(`[local-agent] founder Slack webhook non-2xx status=${res.status}`);
      return { ok: false, status: res.status };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[local-agent] founder Slack webhook failed: ${msg}`);
    return { ok: false, error: msg };
  }
}
