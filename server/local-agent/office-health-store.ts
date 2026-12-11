/**
 * Process-local last dodat probe for Chief Watch Officer metrics.
 * Also appends every probe into the queryable agent-event-store.
 */
import { appendAgentEvent, getAgentEventStore, type ProbeFindingMeta } from './agent-event-store.ts';
import type { DodatProbeResult } from './browse-dodat.ts';

let lastProbe: DodatProbeResult | null = null;

export interface RecordDodatProbeMeta {
  /** Probing agent (patrol seat or tool caller). */
  agentId?: string;
  focus?: string;
  specialty?: string;
  severity?: 'warn' | 'critical' | null;
  code?: string;
  escalated?: boolean;
  /** Aside / whisper text; defaults to a compact vitals line. */
  text?: string;
}

function vitalsSummary(result: DodatProbeResult): string {
  const v = result.vitals;
  const hints = v.consoleHints.length;
  return `scripts=${v.scriptTags} imgs=${v.imgTags} css=${v.stylesheetLinks} hints=${hints}`;
}

function defaultProbeText(result: DodatProbeResult, meta?: RecordDodatProbeMeta): string {
  if (meta?.text?.trim()) return meta.text.trim().slice(0, 220);
  const status = result.status != null ? String(result.status) : result.ok ? 'ok' : 'fail';
  const title = result.title ? ` · ${result.title.slice(0, 40)}` : '';
  const focus = meta?.focus ? `[${meta.focus}] ` : '';
  return `${focus}${status}${title}`.slice(0, 200);
}

export function recordDodatProbe(result: DodatProbeResult, meta?: RecordDodatProbeMeta): void {
  lastProbe = result;
  const agentId = meta?.agentId?.trim() || 'pool-sentinel';
  const finding: ProbeFindingMeta = {
    url: result.url,
    status: result.status,
    ok: result.ok,
    focus: meta?.focus,
    specialty: meta?.specialty,
    severity: meta?.severity ?? null,
    code: meta?.code,
    title: result.title,
    vitalsSummary: vitalsSummary(result),
    escalated: meta?.escalated ?? false,
    error: result.error,
  };
  try {
    appendAgentEvent({
      type: 'probe',
      agentId,
      text: defaultProbeText(result, meta),
      ts: result.probedAt || Date.now(),
      finding,
    });
  } catch {
    /* store must not break health metrics */
  }
}

export function getLastDodatProbe(): DodatProbeResult | null {
  return lastProbe;
}

/** Prefer live last-probe; fall back to newest probe event in the store. */
export function getLatestProbeFromStore(): DodatProbeResult | null {
  if (lastProbe) return lastProbe;
  const ev = getAgentEventStore().getLatestProbe();
  if (!ev?.finding) return null;
  return {
    ok: ev.finding.ok,
    url: ev.finding.url,
    status: ev.finding.status,
    title: ev.finding.title,
    error: ev.finding.error,
    vitals: {
      scriptTags: 0,
      imgTags: 0,
      stylesheetLinks: 0,
      hasViewportMeta: false,
      consoleHints: [],
    },
    vitalsHint: ev.finding.vitalsSummary ?? ev.text,
    probedAt: ev.ts,
  };
}

export function clearLastDodatProbe(): void {
  lastProbe = null;
}
