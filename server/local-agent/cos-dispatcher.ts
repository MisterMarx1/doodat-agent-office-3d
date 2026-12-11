/**
 * Chief of Staff unified pending-items dispatcher (event-driven).
 *
 * Ethics board-conflict rulings and Watch Officer metric alerts share one queue
 * with explicit precedence — never last-ad-hoc, never silent drops.
 *
 * Precedence (production practice):
 *   1. Critical system-wide watch alerts can preempt non-urgent ethics deliberation
 *   2. Otherwise safety/ethics conflicts outrank metric alerts
 *      (a bad ruling is worse than a slow metric)
 *   3. Same band → earlier enqueue timestamp first (FIFO within band)
 *
 * Both officers see each other's pending items (shared situational awareness).
 * Lower-priority items stay queued with timestamps; channel acknowledges enqueue.
 *
 * @experimental unwired — library + unit tests only; not imported from runner /
 * office-chat / board-sync production paths yet. See `isCosDispatcherWired`
 * and `server/local-agent/stubs/README.md`. Do not claim implemented.
 */
import { ETHICS_OFFICER_ID, ETHICS_OFFICER_NAME, WATCH_OFFICER_ID, WATCH_OFFICER_NAME } from './pool.ts';

export type CosPendingKind = 'ethics_ruling' | 'watch_alert';

export type CosPendingStatus =
  | 'queued'
  | 'acknowledged'
  | 'in_progress'
  | 'preempted'
  | 'resolved'
  | 'cancelled';

export type CosPriorityBand =
  | 'critical_watch' // system-wide failure — may preempt non-urgent ethics
  | 'ethics_safety' // board conflict / charter ruling
  | 'watch_metric'; // normal / warn health alerts

export interface CosPendingItem {
  id: string;
  kind: CosPendingKind;
  band: CosPriorityBand;
  /** Lower sorts first. */
  priority: number;
  status: CosPendingStatus;
  enqueuedAt: number;
  acknowledgedAt?: number;
  startedAt?: number;
  resolvedAt?: number;
  /** Ethics conflict id or watch alert id. */
  refId: string;
  summary: string;
  /** Owning officer. */
  fromId: string;
  fromName: string;
  /** Cross-links the other officer already flagged. */
  relatedIds: string[];
  urgency: 'low' | 'normal' | 'high' | 'critical';
}

export type CosDispatcherEvent =
  | { type: 'enqueue'; item: CosPendingItem }
  | { type: 'acknowledge'; id: string }
  | { type: 'start'; id: string }
  | { type: 'preempt'; id: string; byId: string }
  | { type: 'resolve'; id: string }
  | { type: 'cancel'; id: string; reason: string };

export type CosDispatcherListener = (ev: CosDispatcherEvent, snapshot: CosPendingItem[]) => void;

const BAND_PRIORITY: Record<CosPriorityBand, number> = {
  critical_watch: 0,
  ethics_safety: 1,
  watch_metric: 2,
};

function bandFor(kind: CosPendingKind, urgency: CosPendingItem['urgency']): CosPriorityBand {
  if (kind === 'watch_alert' && urgency === 'critical') return 'critical_watch';
  if (kind === 'ethics_ruling') return 'ethics_safety';
  return 'watch_metric';
}

function sortKey(a: CosPendingItem, b: CosPendingItem): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  return a.enqueuedAt - b.enqueuedAt;
}

/**
 * Single event-driven dispatcher — CoS processes in priority order;
 * nothing is dropped; officers share full pending visibility.
 */
export class CosPendingDispatcher {
  private items = new Map<string, CosPendingItem>();
  private listeners = new Set<CosDispatcherListener>();
  private seq = 0;
  private nowFn: () => number;

  constructor(opts?: { now?: () => number }) {
    this.nowFn = opts?.now ?? Date.now;
  }

  subscribe(fn: CosDispatcherListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(ev: CosDispatcherEvent): void {
    const snap = this.list();
    for (const fn of this.listeners) fn(ev, snap);
  }

  list(filter?: { status?: CosPendingStatus[]; kind?: CosPendingKind }): CosPendingItem[] {
    let rows = [...this.items.values()];
    if (filter?.status?.length) {
      const set = new Set(filter.status);
      rows = rows.filter((i) => set.has(i.status));
    }
    if (filter?.kind) rows = rows.filter((i) => i.kind === filter.kind);
    return rows.sort(sortKey).map((i) => ({ ...i, relatedIds: [...i.relatedIds] }));
  }

  /** Shared situational awareness for both officers. */
  awarenessFor(officerId: string): {
    mine: CosPendingItem[];
    theirs: CosPendingItem[];
    allOpen: CosPendingItem[];
  } {
    const open = this.list({
      status: ['queued', 'acknowledged', 'in_progress', 'preempted'],
    });
    const mine = open.filter((i) => i.fromId === officerId);
    const theirs = open.filter((i) => i.fromId !== officerId);
    return { mine, theirs, allOpen: open };
  }

  /**
   * Enqueue ethics ruling or watch alert. Cross-links related open items
   * so committee/watcher can see overlapping work.
   */
  enqueue(input: {
    kind: CosPendingKind;
    refId: string;
    summary: string;
    urgency?: CosPendingItem['urgency'];
    fromId?: string;
    fromName?: string;
  }): CosPendingItem {
    const urgency = input.urgency ?? (input.kind === 'ethics_ruling' ? 'high' : 'normal');
    const band = bandFor(input.kind, urgency);
    const fromId =
      input.fromId ?? (input.kind === 'ethics_ruling' ? ETHICS_OFFICER_ID : WATCH_OFFICER_ID);
    const fromName =
      input.fromName ?? (input.kind === 'ethics_ruling' ? ETHICS_OFFICER_NAME : WATCH_OFFICER_NAME);

    const open = this.list({
      status: ['queued', 'acknowledged', 'in_progress', 'preempted'],
    });
    // Shared awareness: link to the other kind's open items (and same-ref duplicates).
    const relatedIds = open
      .filter(
        (i) =>
          i.refId === input.refId ||
          (input.kind === 'ethics_ruling' && i.kind === 'watch_alert') ||
          (input.kind === 'watch_alert' && i.kind === 'ethics_ruling'),
      )
      .map((i) => i.id);

    const item: CosPendingItem = {
      id: `cos-pending-${++this.seq}-${this.nowFn().toString(36)}`,
      kind: input.kind,
      band,
      priority: BAND_PRIORITY[band],
      status: 'queued',
      enqueuedAt: this.nowFn(),
      refId: input.refId,
      summary: input.summary.trim().slice(0, 400),
      fromId,
      fromName,
      relatedIds,
      urgency,
    };
    this.items.set(item.id, item);

    // Bidirectional link on existing open items.
    for (const rid of relatedIds) {
      const other = this.items.get(rid);
      if (other && !other.relatedIds.includes(item.id)) {
        other.relatedIds = [...other.relatedIds, item.id];
      }
    }

    this.emit({ type: 'enqueue', item: { ...item, relatedIds: [...item.relatedIds] } });
    return { ...item, relatedIds: [...item.relatedIds] };
  }

  /** Channel-facing ack so nothing is silently lost. */
  acknowledge(id: string): CosPendingItem | null {
    const item = this.items.get(id);
    if (!item || (item.status !== 'queued' && item.status !== 'preempted')) return null;
    item.status = 'acknowledged';
    item.acknowledgedAt = this.nowFn();
    this.emit({ type: 'acknowledge', id });
    return { ...item, relatedIds: [...item.relatedIds] };
  }

  /**
   * CoS starts the next work item by priority.
   * Critical watch may preempt an in-progress non-urgent ethics item.
   */
  startNext(): { started: CosPendingItem | null; preempted: CosPendingItem | null } {
    const open = this.list({
      status: ['queued', 'acknowledged', 'preempted'],
    });
    const next = open[0] ?? null;
    if (!next) return { started: null, preempted: null };

    let preempted: CosPendingItem | null = null;
    const inProgress = [...this.items.values()].find((i) => i.status === 'in_progress');
    if (inProgress && next.id !== inProgress.id) {
      const canPreempt =
        next.band === 'critical_watch' &&
        inProgress.band === 'ethics_safety' &&
        inProgress.urgency !== 'critical';
      if (canPreempt) {
        inProgress.status = 'preempted';
        preempted = { ...inProgress, relatedIds: [...inProgress.relatedIds] };
        this.emit({ type: 'preempt', id: inProgress.id, byId: next.id });
      } else {
        // Busy on higher/equal work — do not steal.
        return { started: null, preempted: null };
      }
    }

    next.status = 'in_progress';
    next.startedAt = this.nowFn();
    if (!next.acknowledgedAt) next.acknowledgedAt = next.startedAt;
    this.emit({ type: 'start', id: next.id });
    return { started: { ...next, relatedIds: [...next.relatedIds] }, preempted };
  }

  resolve(id: string): CosPendingItem | null {
    const item = this.items.get(id);
    if (!item || item.status === 'resolved' || item.status === 'cancelled') return null;
    item.status = 'resolved';
    item.resolvedAt = this.nowFn();
    this.emit({ type: 'resolve', id });
    return { ...item, relatedIds: [...item.relatedIds] };
  }

  cancel(id: string, reason: string): CosPendingItem | null {
    const item = this.items.get(id);
    if (!item || item.status === 'resolved' || item.status === 'cancelled') return null;
    item.status = 'cancelled';
    item.resolvedAt = this.nowFn();
    item.summary = `${item.summary} [cancelled: ${reason}]`;
    this.emit({ type: 'cancel', id, reason });
    return { ...item, relatedIds: [...item.relatedIds] };
  }

  /** Channel ack line when something is queued behind higher-priority work. */
  formatEnqueueAck(item: CosPendingItem): string {
    const ahead = this.list({
      status: ['queued', 'acknowledged', 'in_progress', 'preempted'],
    }).filter((i) => i.id !== item.id && sortKey(i, item) < 0).length;
    const cross =
      item.relatedIds.length > 0
        ? ` Cross-aware with ${item.relatedIds.length} related pending item(s).`
        : '';
    if (ahead === 0) {
      return (
        `Chief of Staff queue: accepted ${item.kind} (${item.band}) — ${item.summary}. ` +
        `Priority band ${item.band}; processing next.${cross}`
      );
    }
    return (
      `Chief of Staff queue: acknowledged ${item.kind} (${item.band}) at ${new Date(item.enqueuedAt).toISOString()} — ` +
      `${item.summary}. Queued behind ${ahead} higher-priority item(s); nothing dropped.${cross}`
    );
  }

  get(id: string): CosPendingItem | undefined {
    const i = this.items.get(id);
    return i ? { ...i, relatedIds: [...i.relatedIds] } : undefined;
  }
}

/** @experimental unwired — flip when runner/office-chat import getCosDispatcher. */
export const isCosDispatcherWired = false as const;

/** Singleton used by board-sync / watch alerts / OfficeChat when wired. */
let sharedDispatcher: CosPendingDispatcher | null = null;

/** @experimental unwired */
export function getCosDispatcher(): CosPendingDispatcher {
  if (!sharedDispatcher) sharedDispatcher = new CosPendingDispatcher();
  return sharedDispatcher;
}

export function resetCosDispatcher(opts?: { now?: () => number }): CosPendingDispatcher {
  sharedDispatcher = new CosPendingDispatcher(opts);
  return sharedDispatcher;
}
