/**
 * Chief Watch Officer metrics — macro + micro office health.
 * Alerts go to Chief of Staff only (never Founder directly).
 */
import type { DodatProbeResult } from './browse-dodat.ts';
import {
  resolveCosWatchAlertAction,
  watchAlertDelegateTarget,
  type CosWatchAlertAction,
} from './conflict-routing.ts';
import { WATCH_OFFICER_ID, WATCH_OFFICER_NAME, type AgentPool } from './pool.ts';

/** Minimal task shape for metrics (avoids importing runner). */
export type HealthTaskPhase = 'queued' | 'running' | 'done' | 'error';
export interface HealthTaskSlice {
  phase: HealthTaskPhase;
}

export type WatchAlertDomain =
  | 'workload'
  | 'throughput'
  | 'channel'
  | 'escalation'
  | 'conflict'
  | 'stuck'
  | 'banter'
  | 'general';

export interface OfficeHealthMetrics {
  ts: number;
  busyCount: number;
  idleCount: number;
  tasksDone: number;
  tasksError: number;
  tasksRunning: number;
  completionRate: number;
  /** 0..100 composite. */
  healthScore: number;
  dodat?: {
    ok: boolean;
    status?: number;
    title?: string;
    consoleHintCount: number;
  };
  flags: string[];
}

export interface WatchOfficerAlert {
  fromId: string;
  from: string;
  domain: WatchAlertDomain;
  severity: 'info' | 'warn' | 'critical';
  summary: string;
  metrics: OfficeHealthMetrics;
  /** Never Founder — always Chief of Staff. */
  reportToId: 'pool-cos';
  cosAction: CosWatchAlertAction;
  delegate?: { id: string; name: string };
  founderRecommendation?: string;
}

export function computeOfficeHealth(opts: {
  pool: Pick<AgentPool, 'list'>;
  tasks: Iterable<HealthTaskSlice>;
  dodatProbe?: DodatProbeResult | null;
  escalationPending?: number;
  channelMsgRecent?: number;
}): OfficeHealthMetrics {
  const members = opts.pool.list().filter((m) => m.specialty !== 'ceo');
  let busyCount = 0;
  let idleCount = 0;
  for (const m of members) {
    if (m.status === 'busy') busyCount += 1;
    else idleCount += 1;
  }
  let tasksDone = 0;
  let tasksError = 0;
  let tasksRunning = 0;
  for (const t of opts.tasks) {
    if (t.phase === 'done') tasksDone += 1;
    else if (t.phase === 'error') tasksError += 1;
    else if (t.phase === 'running' || t.phase === 'queued') tasksRunning += 1;
  }
  const finished = tasksDone + tasksError;
  const completionRate = finished === 0 ? 1 : tasksDone / finished;
  const flags: string[] = [];
  if (busyCount === members.length && members.length > 0) flags.push('all_busy');
  if (tasksError >= 2) flags.push('error_spike');
  if ((opts.escalationPending ?? 0) > 0) flags.push('escalations_pending');
  if (opts.dodatProbe && !opts.dodatProbe.ok) flags.push('dodat_probe_fail');
  if (opts.dodatProbe && opts.dodatProbe.vitals.consoleHints.length > 2) flags.push('dodat_console_noise');

  let healthScore = Math.round(completionRate * 70 + (idleCount > 0 ? 20 : 5) + (flags.length ? 0 : 10));
  healthScore = Math.max(0, Math.min(100, healthScore - flags.length * 12));

  return {
    ts: Date.now(),
    busyCount,
    idleCount,
    tasksDone,
    tasksError,
    tasksRunning,
    completionRate,
    healthScore,
    dodat: opts.dodatProbe
      ? {
          ok: opts.dodatProbe.ok,
          status: opts.dodatProbe.status,
          title: opts.dodatProbe.title,
          consoleHintCount: opts.dodatProbe.vitals.consoleHints.length,
        }
      : undefined,
    flags,
  };
}

export function buildWatchOfficerAlert(
  metrics: OfficeHealthMetrics,
  domain: WatchAlertDomain = 'general',
): WatchOfficerAlert | null {
  if (metrics.healthScore >= 70 && metrics.flags.length === 0) return null;
  const withinStaffPower = !metrics.flags.includes('all_busy') || metrics.tasksError < 3;
  const cosAction = resolveCosWatchAlertAction({ withinStaffPower });
  const severity: WatchOfficerAlert['severity'] =
    metrics.healthScore < 40 ? 'critical' : metrics.healthScore < 70 ? 'warn' : 'info';
  const delegate = watchAlertDelegateTarget(domain);
  return {
    fromId: WATCH_OFFICER_ID,
    from: WATCH_OFFICER_NAME,
    domain,
    severity,
    summary:
      `Health ${metrics.healthScore}/100 · busy=${metrics.busyCount} idle=${metrics.idleCount} ` +
      `done=${metrics.tasksDone} err=${metrics.tasksError}` +
      (metrics.flags.length ? ` · flags=${metrics.flags.join(',')}` : '') +
      (metrics.dodat ? ` · dodat=${metrics.dodat.ok ? 'ok' : 'fail'}` : ''),
    metrics,
    reportToId: 'pool-cos',
    cosAction,
    delegate: cosAction === 'route' ? delegate : undefined,
    founderRecommendation:
      cosAction === 'escalate_founder'
        ? `Staff saturated or repeated failures — recommend Founder review; route via Chief of Staff.`
        : undefined,
  };
}

export function formatWatchAlertForChannel(alert: WatchOfficerAlert): string {
  const route =
    alert.cosAction === 'route'
      ? `Chief of Staff should route to ${alert.delegate?.name ?? 'an executive'} (thin router — no deep resolve).`
      : `Beyond staff power — Chief of Staff escalate to Founder & CEO with recommendation: ${alert.founderRecommendation}`;
  return `${alert.severity.toUpperCase()} office health alert → Chief of Staff only. ${alert.summary}. ${route}`;
}
