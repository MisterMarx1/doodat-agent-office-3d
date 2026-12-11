/**
 * Hot-standby Chief of Staff — three closet backups, leader election, state
 * replication, and a circuit breaker that queues model/chat work during failover
 * instead of dropping it.
 *
 * Visual: all standbys are Chief of Staff; each wears a numbered ball cap (1–3).
 * See CosCloset in the 3D scene.
 */
export const COS_PRIMARY_ID = 'pool-cos';
export const COS_STANDBY_COUNT = 3;

/**
 * Visual quirk: every standby is Chief of Staff (same role) wearing a ball cap
 * numbered 1 / 2 / 3 — not distinct costume hats.
 */
export type CosStandbyHat = {
  style: 'ballcap';
  /** Cap body color (shared scheme; number is the identifier). */
  color: string;
  /** Number on the cap face: 1 | 2 | 3. */
  number: 1 | 2 | 3;
  /** Human label for channel / UI. */
  label: string;
};

/** Exactly three standbys — real redundancy without overcrowding the closet. */
export const COS_STANDBY_HATS: readonly CosStandbyHat[] = [
  { style: 'ballcap', color: '#1e293b', number: 1, label: 'ball cap #1' },
  { style: 'ballcap', color: '#1e293b', number: 2, label: 'ball cap #2' },
  { style: 'ballcap', color: '#1e293b', number: 3, label: 'ball cap #3' },
] as const;

export type CosReplicaId = typeof COS_PRIMARY_ID | `cos-standby-${0 | 1 | 2}`;

export interface CosReplicaState {
  id: CosReplicaId;
  role: 'primary' | 'standby';
  /** Healthy when heartbeats arrive within the lease. */
  healthy: boolean;
  lastHeartbeatAt: number;
  /** Hat quirk — primary may be bare; standbys always have one. */
  hat: CosStandbyHat | null;
  /** Replicated CoS triage snapshot (workspace intent, last decisions, etc.). */
  context: CosReplicatedContext;
}

export interface CosReplicatedContext {
  version: number;
  workspace: string | null;
  workMode: 'repo' | 'dodat';
  lastTriageNote: string;
  pendingSignOffIds: string[];
  updatedAt: number;
}

export type CosFailoverPhase = 'steady' | 'failing' | 'promoting' | 'active_standby' | 'recovering';

export interface CosSupervisorSnapshot {
  phase: CosFailoverPhase;
  activeId: CosReplicaId;
  primaryId: typeof COS_PRIMARY_ID;
  replicas: CosReplicaState[];
  queueDepth: number;
  lastEvent?: string;
}

/**
 * True when `runProtected` wraps a live CoS triage path (office-chat Matthew → CoS).
 * Closet phase/teleport remain; behavioral failover is also live for wrapped paths.
 */
export const isCosStandbyProtectedWired = true as const;

/** Closet + failover contract mode reported on status. */
export type CosStandbyMode = 'visual' | 'protected' | 'failover';

/** Shape the 3D closet reads (`setCosStandby`). Standbys are CoS replicas, not new seats. */
export interface CosStandbyClientState {
  phase: CosFailoverPhase;
  activeId: CosReplicaId;
  /** 0 = in the rec room, 1 = at the primary desk inside the rec room. */
  teleportT: Record<string, number>;
  /**
   * Closet + failover contract mode.
   * `protected` = `runProtected` wraps CoS triage (Matthew → chiefOfStaffHandle):
   * during failing/promoting/recovering, work queues; once a replica is active it serves.
   * `visual` remains only for legacy clients / demos that ignore the breaker.
   */
  mode: CosStandbyMode;
}

/** Project a supervisor snapshot into the client closet contract. */
export function cosStandbyClientState(snap: CosSupervisorSnapshot): CosStandbyClientState {
  const teleportT: Record<string, number> = {};
  for (const r of snap.replicas) {
    if (r.role !== 'standby') continue;
    teleportT[r.id] = snap.activeId === r.id ? 1 : 0;
  }
  return {
    phase: snap.phase,
    activeId: snap.activeId,
    teleportT,
    mode: isCosStandbyProtectedWired ? 'protected' : 'visual',
  };
}

type QueuedJob<T> = {
  id: string;
  run: () => Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
};

const HEARTBEAT_MS = 3_000;
const LEASE_MS = 8_000;

export function emptyCosContext(
  patch: Partial<CosReplicatedContext> = {},
): CosReplicatedContext {
  return {
    version: 0,
    workspace: null,
    workMode: 'repo',
    lastTriageNote: '',
    pendingSignOffIds: [],
    updatedAt: Date.now(),
    ...patch,
  };
}

function standbyId(i: 0 | 1 | 2): CosReplicaId {
  return `cos-standby-${i}`;
}

/**
 * Supervisor: leader election + hot state replication across primary + 3 standbys.
 * Circuit breaker queues work while promoting so zero requests are dropped.
 */
export class CosStandbySupervisor {
  private phase: CosFailoverPhase = 'steady';
  private activeId: CosReplicaId = COS_PRIMARY_ID;
  private replicas: CosReplicaState[];
  private queue: QueuedJob<unknown>[] = [];
  private draining = false;
  private lastEvent = 'boot';
  private nowFn: () => number;

  constructor(opts?: { now?: () => number; context?: CosReplicatedContext }) {
    this.nowFn = opts?.now ?? Date.now;
    const ctx = opts?.context ?? emptyCosContext();
    this.replicas = [
      {
        id: COS_PRIMARY_ID,
        role: 'primary',
        healthy: true,
        lastHeartbeatAt: this.nowFn(),
        hat: null,
        context: { ...ctx },
      },
      ...([0, 1, 2] as const).map((i) => ({
        id: standbyId(i),
        role: 'standby' as const,
        healthy: true,
        lastHeartbeatAt: this.nowFn(),
        hat: COS_STANDBY_HATS[i]!,
        context: { ...ctx },
      })),
    ];
  }

  snapshot(): CosSupervisorSnapshot {
    return {
      phase: this.phase,
      activeId: this.activeId,
      primaryId: COS_PRIMARY_ID,
      replicas: this.replicas.map((r) => ({
        ...r,
        context: { ...r.context, pendingSignOffIds: [...r.context.pendingSignOffIds] },
        hat: r.hat ? { ...r.hat } : null,
      })),
      queueDepth: this.queue.length,
      lastEvent: this.lastEvent,
    };
  }

  /** Active CoS for triage / channel attribution during failover. */
  activeCos(): CosReplicaState {
    return this.replicas.find((r) => r.id === this.activeId) ?? this.replicas[0]!;
  }

  /** Replicate context to every replica (hot standby — zero lost context on promotion). */
  replicate(patch: Partial<CosReplicatedContext>): CosReplicatedContext {
    const base = this.activeCos().context;
    const next: CosReplicatedContext = {
      ...base,
      ...patch,
      version: base.version + 1,
      pendingSignOffIds: patch.pendingSignOffIds
        ? [...patch.pendingSignOffIds]
        : [...base.pendingSignOffIds],
      updatedAt: this.nowFn(),
    };
    for (const r of this.replicas) r.context = { ...next, pendingSignOffIds: [...next.pendingSignOffIds] };
    this.lastEvent = `replicate v${next.version}`;
    return next;
  }

  heartbeat(id: CosReplicaId, healthy = true): void {
    const r = this.replicas.find((x) => x.id === id);
    if (!r) return;
    r.lastHeartbeatAt = this.nowFn();
    r.healthy = healthy;
    this.evaluate();
  }

  /**
   * Drive leader election from one primary health sample.
   * In-process standbys stay leased so a failed primary can promote immediately.
   * Recovery is explicit — a later healthy sample demotes the active standby.
   */
  notePrimaryHealth(healthy: boolean, reason = 'health_check_failed'): CosSupervisorSnapshot {
    const now = this.nowFn();
    for (const r of this.replicas) {
      if (r.role !== 'standby') continue;
      r.healthy = true;
      r.lastHeartbeatAt = now;
    }
    if (!healthy) return this.failPrimary(reason);
    if (this.activeId !== COS_PRIMARY_ID || this.phase === 'failing' || this.phase === 'recovering') {
      return this.recoverPrimary();
    }
    const primary = this.replicas.find((r) => r.id === COS_PRIMARY_ID)!;
    primary.healthy = true;
    primary.lastHeartbeatAt = now;
    if (this.phase !== 'steady') {
      this.phase = 'steady';
      this.lastEvent = 'primary_heartbeat';
    }
    return this.snapshot();
  }

  /** Mark primary unhealthy (failed health check). */
  failPrimary(reason = 'health_check_failed'): CosSupervisorSnapshot {
    const primary = this.replicas.find((r) => r.id === COS_PRIMARY_ID)!;
    primary.healthy = false;
    primary.lastHeartbeatAt = this.nowFn() - LEASE_MS - 1;
    this.lastEvent = reason;
    this.evaluate();
    return this.snapshot();
  }

  /** Primary recovers — demote active standby back to closet. */
  recoverPrimary(): CosSupervisorSnapshot {
    const primary = this.replicas.find((r) => r.id === COS_PRIMARY_ID)!;
    primary.healthy = true;
    primary.lastHeartbeatAt = this.nowFn();
    if (this.activeId !== COS_PRIMARY_ID) {
      this.phase = 'recovering';
      this.lastEvent = 'primary_recovering';
      // Instant logical cutover; 3D plays the teleport-back animation.
      this.activeId = COS_PRIMARY_ID;
      this.phase = 'steady';
      this.lastEvent = 'primary_restored';
      void this.drainQueue();
    } else {
      this.phase = 'steady';
    }
    return this.snapshot();
  }

  /** Elect highest-priority healthy standby (0 → 1 → 2). */
  private promoteStandby(): void {
    const candidate = this.replicas.find(
      (r) => r.role === 'standby' && r.healthy && this.nowFn() - r.lastHeartbeatAt <= LEASE_MS,
    );
    if (!candidate) {
      this.phase = 'failing';
      this.lastEvent = 'no_standby_available';
      return;
    }
    this.phase = 'promoting';
    this.lastEvent = `promoting:${candidate.id}:${candidate.hat?.label ?? 'hat'}`;
    // Hot standby already has replicated context — cut over.
    this.activeId = candidate.id;
    this.phase = 'active_standby';
    this.lastEvent = `active:${candidate.id}`;
    void this.drainQueue();
  }

  private evaluate(): void {
    const now = this.nowFn();
    for (const r of this.replicas) {
      if (now - r.lastHeartbeatAt > LEASE_MS) r.healthy = false;
    }
    const primary = this.replicas.find((r) => r.id === COS_PRIMARY_ID)!;
    if (!primary.healthy && this.activeId === COS_PRIMARY_ID) {
      this.phase = 'failing';
      this.promoteStandby();
      return;
    }
    if (this.activeId !== COS_PRIMARY_ID) {
      const active = this.replicas.find((r) => r.id === this.activeId);
      if (!active?.healthy) {
        this.phase = 'failing';
        this.promoteStandby();
      }
    }
  }

  /**
   * Circuit breaker: during failover/promoting/recovering, queue the job; otherwise run
   * on the active replica (primary or elected standby). Never drops requests.
   *
   * Wired from office-chat CoS triage (`chiefOfStaffHandle` via StandbyHandler).
   * Status reports `cosStandby.mode: 'protected'` while `isCosStandbyProtectedWired`.
   */
  async runProtected<T>(run: () => Promise<T>): Promise<T> {
    const open =
      this.phase === 'failing' ||
      this.phase === 'promoting' ||
      this.phase === 'recovering' ||
      (!this.activeCos().healthy && this.activeId === COS_PRIMARY_ID);
    if (!open) return run();

    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        id: `q-${this.nowFn().toString(36)}`,
        run: run as () => Promise<unknown>,
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.lastEvent = `queued depth=${this.queue.length}`;
    });
  }

  private async drainQueue(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length) {
        const job = this.queue.shift()!;
        try {
          job.resolve(await job.run());
        } catch (err) {
          job.reject(err);
        }
      }
    } finally {
      this.draining = false;
    }
  }

  /** Test helper — expire leases artificially. */
  tick(now = this.nowFn()): CosSupervisorSnapshot {
    // Refresh "now" perception by re-checking leases.
    void now;
    this.evaluate();
    return this.snapshot();
  }

  getHeartbeatIntervalMs(): number {
    return HEARTBEAT_MS;
  }
}
