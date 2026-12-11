/**
 * Office side-chat — WoW-inspired company channel (scroll log + emotes + assignments).
 *
 * Patterns reused (prefer-existing-oss, not vendored):
 *   - DeanSingh/chief-of-staff-mcp — CoS triage/delegate; agents don't self-claim the role
 *   - Petriccone/sage-team Dispatcher — goal → specialty assignment
 *   - WoW chat addons (Glassy / iChat) — scrollable log, emote slash-commands, bubbles
 *
 * Channel model (ship one, split-ready):
 *   - Every message carries `channel` (today always `office`) + `tags` (task|banter|…).
 *   - Task traffic and freeform banter share the same channel now; tags let us split later.
 *
 * Routing:
 *   - Matthew → Chief of Staff only. CoS triages (workspace / work / banter) and replies.
 *   - Workers never post raw output. CoS quality-gates drafts; on fail CoS reports and can
 *     request a fix; on pass CoS posts (possibly adjusted) *as* the worker in the channel.
 */
import {
  appendAgentEvent,
  queryAgentEvents,
  type AgentEvent,
} from './agent-event-store.ts';
import {
  appendChannelMessage,
  readChannelLog,
  type ChannelLogRecord,
} from './company-channel-log.ts';
import {
  getHierarchyFacade,
  MATTHEW_ID,
  resolveWhisperMode,
  resolveWhisperTarget,
  type BlockEscalationReport,
  type WhisperMode,
} from './hierarchy.ts';
import {
  banterClaimsFalseLocation,
  composeAmbientBanter,
  composeSceneChangeReactions,
  defaultGroundingFor,
  enforceBanterGrounded,
  enforceBanterSpeakable,
  isBanterSpeakable,
  looksLikeBanterTraitLeak,
  looksLikeMetaChatBanter,
  type BanterGrounding,
  type SceneChangeEvent,
} from './ambient-banter.ts';
import {
  cosRoutesFromReport,
  formatQualityReportForCos,
  looksLikeRawToolCallDump,
  reviewChannelTranscript,
} from './channel-quality.ts';
import { AGENT_ICONS, agentIconFor, DEFAULT_AGENT_ICON } from './agent-icons.ts';
import {
  chooseEmote,
  isFaceEmote,
  NEUTRAL_FACE_EMOTE,
  sanitizeFaceEmote,
  SPEAK_EMOTES,
  stripNonFaceEmoji,
} from './face-emotes.ts';
import { parseFounderIntents } from './founder-intents.ts';
import { evaluateMentionReply, extractMentions } from './mention-reply.ts';
import { ChannelNotifyInbox } from './channel-notify.ts';
import { formatLlmVitalsForChannel, getLlmVitals } from './llm-metrics.ts';
import {
  csuiteName,
  inferSpecialty,
  isCsuiteSpecialty,
  QUALITY_OFFICER_ID,
  QUALITY_OFFICER_NAME,
  WATCH_OFFICER_ID,
  WATCH_OFFICER_NAME,
  type AgentPool,
  type AgentSpecialty,
} from './pool.ts';
import type { PendingWhisper } from './whisper-inbox.ts';
import { DODAT_SITE_URL, type WorkMode } from './work-mode.ts';

/** @deprecated Use AGENT_ICONS — identity is icons; faces are mood-only. */
export const AGENT_FACES = AGENT_ICONS;

export {
  AGENT_ICONS,
  agentIconFor,
  DEFAULT_AGENT_ICON,
  chooseEmote,
  isFaceEmote,
  NEUTRAL_FACE_EMOTE,
  sanitizeFaceEmote,
  SPEAK_EMOTES,
  stripNonFaceEmoji,
};

/** Known voice / external relays that may post as Matthew with permission. */
export const GROK_BUILD_RELAY = {
  via: 'grok-build',
  label: 'Grok Build',
} as const;

export type ChatRelayVia = typeof GROK_BUILD_RELAY.via;

/** Minimal runner surface so chat does not circular-import LocalAgentRunner. */
export type TaskEnqueuer = {
  enqueueTask(
    task: string,
    opts?: { model?: string; specialty?: string; fromCos?: boolean },
  ): Promise<{ id: string; agentId: string; agentName: string }>;
  setWorkspace(path: string | null): string | null;
  getWorkspace(): string | null;
  setWorkMode(mode: WorkMode): WorkMode;
  getWorkMode(): WorkMode;
  /** Optional: CoS asks a worker to fix after a failed quality gate. */
  requestWorkerFix?(agentId: string, reason: string): void;
  /** Soft / blocking whisper delivery into the agent loop inbox. */
  deliverWhisper?(w: PendingWhisper): BlockEscalationReport | null;
  addressBlockingWhisper?(agentId: string, whisperId?: string): boolean;
  /** Live 3D station / place for grounded banter (optional). */
  getBanterGrounding?(agentId: string): BanterGrounding | null;
  /** Mid-task drain of channel lines this agent chose to read after a broadcast ping. */
  drainChannelNotices?(agentId: string): string | null;
};

/**
 * WoW-style company chat channels.
 * - office: main company channel (Matthew ↔ CoS ↔ crew)
 * - founder: Matthew's founder-room channel
 * - uplift: Uplift room (Watch Officer critical gatherings)
 * - cos-rec: CoS rec / backups room (standby Chiefs of Staff)
 */
export type ChatChannelId = 'office' | 'founder' | 'uplift' | 'cos-rec';

export const CHAT_CHANNELS: ReadonlyArray<{
  id: ChatChannelId;
  label: string;
  short: string;
}> = [
  { id: 'office', label: 'office company', short: 'Company' },
  { id: 'founder', label: 'my office', short: 'My office' },
  { id: 'uplift', label: 'uplift', short: 'Uplift' },
  { id: 'cos-rec', label: 'backups', short: 'Backups' },
] as const;

/** Soft tags for future multi-channel views without a schema rewrite. */
export type ChatTag =
  | 'task'
  | 'banter'
  | 'progress'
  | 'workspace'
  | 'mode'
  | 'emote'
  | 'system'
  | 'relay'
  | 'review'
  | 'founder'
  | 'mention-reply'
  | 'aside';

export type ChatKind = 'say' | 'emote' | 'task' | 'system' | 'aside';

export interface OfficeChatMessage {
  id: string;
  ts: number;
  kind: ChatKind;
  /** Logical channel (office / founder / uplift / cos-rec). */
  channel: ChatChannelId;
  /** Filter/split hints (task vs banter, etc.). */
  tags: ChatTag[];
  /** Display name (Founder & CEO, Chief of Staff, Coder, …) — the author. */
  from: string;
  /** Pool session id when from an agent; "matthew" for the user (author id). */
  fromId: string;
  text: string;
  /**
   * Identity icon (role glyph) shown left of the bubble — never a face emoji.
   * Mood faces live exclusively on `emote`.
   */
  face: string;
  color: string;
  /**
   * Per-message emote chosen by the speaker (not a fixed role map).
   * Shown next to the name in chat and floating above the 3D character.
   */
  emote?: string;
  /**
   * Relay source id when the author did not type directly (e.g. `grok-build`).
   * Stored separately from author for logs / triage / UI badges.
   */
  relayVia?: ChatRelayVia | string;
  /** Human label for the relay (e.g. "Grok Build"). */
  relayLabel?: string;
  /** Optional assignment target for task lines. */
  assignTo?: string;
}

/** Identity icons keyed by agent id. */
const FACES = AGENT_ICONS;

const COLORS: Record<string, string> = {
  matthew: '#E8C547',
  'pool-ceo': '#E8C547',
  'pool-cos': '#A78BFA',
  'pool-cfo': '#34D399',
  'pool-coo': '#FB923C',
  'pool-cto': '#38BDF8',
  'pool-cio': '#C084FC',
  'pool-cmo': '#F472B6',
  'pool-chro': '#FBBF24',
  'pool-ethics': '#C4B5FD',
  'pool-sentinel': '#94A3B8',
  'pool-quality': '#A3E8A3',
  'pool-coder': '#6EE7D8',
  'pool-watcher': '#FFB36B',
  'pool-reviewer': '#7FB8FF',
  system: '#94A3B8',
};

const EMOTES: Record<string, string> = {
  wave: 'waves.',
  dance: 'breaks into a little dance.',
  cheer: 'cheers!',
  shrug: 'shrugs.',
  think: 'rubs their chin thoughtfully.',
  coffee: 'sips coffee.',
  salute: 'salutes the Founder & CEO.',
};

const MAX_LOG = 200;
const USER_COOLDOWN_MS = 800;
const AGENT_BANTER_COOLDOWN_MS = 4_000;
/** Ambient freeform banter — independent of workspace / dodat / quality gate. */
const AMBIENT_MIN_MS = 14_000;
const AMBIENT_JITTER_MS = 18_000;
/** Chief Watch Officer LLM vitals cadence (latency / throughput / errors). */
const LLM_VITALS_MS = 120_000;
const DEFAULT_CHANNEL: ChatChannelId = 'office';

/** Soft tags for self-talk / patrol probes shown in the Wisp tab. */
export type WhisperTag = 'self' | 'patrol' | 'banter';

export interface WhisperMessage {
  id: string;
  ts: number;
  from: string;
  fromId: string;
  to: string;
  toId: string;
  text: string;
  mode: WhisperMode;
  emote?: string;
  /** Optional labels (self / patrol / banter) for the Wisp panel. */
  tags?: WhisperTag[];
}

/** Map a store event back to the whisper-tab shape. */
export function eventToWhisperMessage(ev: AgentEvent): WhisperMessage {
  return {
    id: ev.id,
    ts: ev.ts,
    from: ev.fromId ?? ev.agentId,
    fromId: ev.fromId ?? ev.agentId,
    to: ev.toId ?? ev.agentId,
    toId: ev.toId ?? ev.agentId,
    text: ev.text,
    mode: ev.mode === 'blocking' ? 'blocking' : 'soft',
    emote: ev.emote ?? undefined,
    tags: ev.tags as WhisperTag[] | undefined,
  };
}

export class OfficeChat {
  private log: OfficeChatMessage[] = [];
  private lastUserAt = 0;
  private lastBanterAt = 0;
  private listeners = new Set<(m: OfficeChatMessage) => void>();
  /** Live SSE / WS fan-out only — history is agent-event-store, not a RAM ring. */
  private whisperListeners = new Set<(m: WhisperMessage) => void>();
  private ambientTimer: ReturnType<typeof setTimeout> | null = null;
  private llmVitalsTimer: ReturnType<typeof setTimeout> | null = null;
  private ambientStopped = false;
  private lastLlmVitalsAt = 0;
  /** Universal chat ping inbox — notify all, then per-agent read/ignore. */
  readonly channelNotify = new ChannelNotifyInbox();

  constructor(
    private readonly pool: AgentPool,
    private readonly runner: TaskEnqueuer,
  ) {
    this.push({
      kind: 'system',
      tags: ['system'],
      from: 'Office',
      fromId: 'system',
      text: 'Company channel open. Chief of Staff is listening — ask plainly, or /wave /dance /cheer.',
      face: FACES.system,
      color: COLORS.system,
    });
    this.scheduleAmbientBanter();
    this.scheduleLlmVitals();
  }

  /** Stop the idle banter ticker (tests / shutdown). */
  stopAmbientBanter(): void {
    this.ambientStopped = true;
    if (this.ambientTimer) {
      clearTimeout(this.ambientTimer);
      this.ambientTimer = null;
    }
    if (this.llmVitalsTimer) {
      clearTimeout(this.llmVitalsTimer);
      this.llmVitalsTimer = null;
    }
  }

  /** Periodic LLM runtime vitals from Chief Watch Officer → company channel (CoS-facing). */
  private scheduleLlmVitals(): void {
    if (this.ambientStopped) return;
    this.llmVitalsTimer = setTimeout(() => {
      this.llmVitalsTimer = null;
      try {
        this.tickLlmVitals();
      } finally {
        this.scheduleLlmVitals();
      }
    }, LLM_VITALS_MS);
  }

  tickLlmVitals(now = Date.now()): OfficeChatMessage | null {
    if (this.ambientStopped) return null;
    if (now - this.lastLlmVitalsAt < LLM_VITALS_MS - 1_000) return null;
    const vitals = getLlmVitals(now);
    // Stay quiet until we have real samples — avoid spam on cold start.
    if (vitals.sampleCount === 0) return null;
    this.lastLlmVitalsAt = now;
    return this.push({
      kind: 'say',
      tags: ['banter', 'review'],
      from: WATCH_OFFICER_NAME,
      fromId: WATCH_OFFICER_ID,
      text: formatLlmVitalsForChannel(vitals),
      face: agentIconFor(WATCH_OFFICER_ID),
      color: COLORS[WATCH_OFFICER_ID] || '#94A3B8',
    });
  }

  private scheduleAmbientBanter(): void {
    if (this.ambientStopped) return;
    const delay = AMBIENT_MIN_MS + Math.floor(Math.random() * AMBIENT_JITTER_MS);
    this.ambientTimer = setTimeout(() => {
      this.ambientTimer = null;
      try {
        this.tickAmbientBanter();
      } finally {
        this.scheduleAmbientBanter();
      }
    }, delay);
  }

  /**
   * Idle side-chat among the crew. Not gated on workspace or dodat mode.
   * Room-aware, role-voiced, dark-empath — never meta about the channel UI.
   */
  tickAmbientBanter(now = Date.now(), rng = Math.random): OfficeChatMessage | null {
    if (now - this.lastBanterAt < AGENT_BANTER_COOLDOWN_MS) return null;
    if (now - this.lastUserAt < 6_000) return null;
    const present = this.pool.list();
    const idle = present.filter((m) => m.status === 'idle' && m.id !== 'pool-ceo');
    if (!idle.length) return null;
    const speaker = idle[Math.floor(rng() * idle.length)]!;
    const seedEmote = sanitizeFaceEmote(chooseEmote(speaker.roleLabel));
    // Live station from runner when available; otherwise conservative desk ground.
    const grounding =
      this.runner.getBanterGrounding?.(speaker.id) ?? defaultGroundingFor(speaker);
    let line = composeAmbientBanter({
      speaker,
      present,
      workMode: this.runner.getWorkMode(),
      workspace: this.runner.getWorkspace(),
      grounding,
      emote: seedEmote,
      rng,
    });
    // Hard channel gate — trait leaks / meta / false locations never post.
    if (
      !isBanterSpeakable(line.text) ||
      looksLikeMetaChatBanter(line.text) ||
      banterClaimsFalseLocation(line.text, grounding)
    ) {
      line = {
        ...line,
        text: enforceBanterGrounded(line.text, grounding, rng),
      };
    }
    if (!isBanterSpeakable(line.text) || banterClaimsFalseLocation(line.text, grounding)) return null;
    const emote = sanitizeFaceEmote(chooseEmote(line.text) || seedEmote);
    this.lastBanterAt = now;
    return this.push({
      kind: 'say',
      tags: ['banter'],
      channel: channelForBanter(speaker.id, grounding),
      from: speaker.name,
      fromId: speaker.id,
      text: line.text,
      face: agentIconFor(speaker.id),
      color: COLORS[speaker.id] || '#94A3B8',
      emote,
    });
  }

  /**
   * Workspace / mode flips → crew notices together and riffs on each other
   * (LED TV, chalkboard repo name, quiet Mission Control).
   */
  noteSceneChange(event: SceneChangeEvent, rng = Math.random): OfficeChatMessage[] {
    const reactions = composeSceneChangeReactions(event, this.pool.list(), rng);
    const out: OfficeChatMessage[] = [];
    for (const r of reactions) {
      out.push(
        this.push({
          kind: 'say',
          tags: ['banter', 'mode'],
          from: r.name,
          fromId: r.id,
          text: r.text,
          face: agentIconFor(r.id),
          color: COLORS[r.id] || '#94A3B8',
          emote: chooseEmote(r.text),
        }),
      );
    }
    if (out.length) this.lastBanterAt = Date.now();
    return out;
  }

  subscribe(fn: (m: OfficeChatMessage) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  list(limit = 100, channel: ChatChannelId = DEFAULT_CHANNEL): OfficeChatMessage[] {
    return this.log.filter((m) => m.channel === channel).slice(-limit);
  }

  /** All channels' recent messages (for clients that filter client-side). */
  listAll(limit = 200): OfficeChatMessage[] {
    return this.log.slice(-limit);
  }

  /** Clear RAM live feed only — disk history stays in the active realm logs. */
  clearLiveLog(): void {
    this.log = [];
  }

  /** Append-only on-disk history (never truncated). */
  async listHistory(limit = 500): Promise<{ path: string; records: ChannelLogRecord[] }> {
    return readChannelLog(this.runner.getWorkspace(), undefined, limit);
  }

  /**
   * Whisper tab / panel history — sole source is the durable agent-event-store
   * (types whisper|banter), newest last. Pass `agentId` to use the store's
   * agent index (fromId/toId/agentId).
   */
  listWhispers(limit = 100, agentId?: string): WhisperMessage[] {
    const events = queryAgentEvents({
      type: ['whisper', 'banter'],
      agentId: agentId?.trim() || undefined,
      limit: Math.max(1, limit),
      order: 'desc',
    });
    return events.map((ev) => this.hydrateWhisperEvent(ev)).reverse();
  }

  private hydrateWhisperEvent(ev: AgentEvent): WhisperMessage {
    const base = eventToWhisperMessage(ev);
    const fromId = base.fromId;
    const toId = base.toId;
    const fromName =
      fromId === MATTHEW_ID
        ? 'Founder & CEO'
        : (this.pool.get(fromId)?.name ?? fromId);
    const toName =
      toId === MATTHEW_ID
        ? 'Founder & CEO'
        : (this.pool.get(toId)?.name ?? toId);
    return { ...base, from: fromName, to: toName };
  }

  /**
   * Persist via appendAgentEvent, then fan out to live listeners.
   * No secondary history array — listWhispers / quality audit read the store.
   */
  private appendAndNotifyWhisper(
    whisper: WhisperMessage,
    type: 'whisper' | 'banter',
  ): void {
    appendAgentEvent({
      id: whisper.id,
      type,
      agentId: whisper.fromId,
      ts: whisper.ts,
      text: whisper.text,
      fromId: whisper.fromId,
      toId: whisper.toId,
      mode: whisper.mode,
      emote: whisper.emote ?? null,
      tags: whisper.tags,
    });
    for (const fn of this.whisperListeners) fn(whisper);
  }

  subscribeWhispers(fn: (m: WhisperMessage) => void): () => void {
    this.whisperListeners.add(fn);
    return () => this.whisperListeners.delete(fn);
  }

  /**
   * Soft self-whisper — agent talking to themselves (patrol probes, object self-talk).
   * Stored in the whisper log for the Wisp tab; never posted to the company channel.
   * Does not deliver into the agent-loop inbox (observer / self-talk only).
   * Hierarchy `canWhisper(self)` is false by design — this path bypasses that check.
   */
  postSelfAside(
    agentId: string,
    text: string,
    opts: { tags?: WhisperTag[] } = {},
  ): WhisperMessage | null {
    const member = this.pool.get(agentId) ?? this.pool.list().find((m) => m.id === agentId);
    if (!member) return null;
    const cleaned = stripNonFaceEmoji(text.trim()).slice(0, 220);
    if (!cleaned) return null;
    const tags: WhisperTag[] = opts.tags?.length ? [...opts.tags] : ['self', 'banter'];
    if (!tags.includes('self')) tags.unshift('self');
    const whisper: WhisperMessage = {
      id: `wsp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ts: Date.now(),
      from: member.name,
      fromId: member.id,
      to: member.name,
      toId: member.id,
      text: cleaned,
      mode: 'soft',
      emote: sanitizeFaceEmote(chooseEmote(cleaned)),
      tags,
    };
    this.appendAndNotifyWhisper(whisper, 'banter');
    return whisper;
  }

  /**
   * Company-visible handoff when a dodat patrol finding becomes a tracked task.
   */
  announcePatrolEscalation(opts: {
    fromAgentId: string;
    findingSummary: string;
    severity: 'warn' | 'critical';
    agentId: string;
    agentName: string;
    taskId: string;
    taskPreview: string;
  }): OfficeChatMessage {
    const finder = this.pool.get(opts.fromAgentId);
    const finderName = finder?.name ?? opts.fromAgentId;
    return this.push({
      kind: 'task',
      tags: ['task', 'patrol'],
      from: 'Chief of Staff',
      fromId: 'pool-cos',
      text: `Patrol ${opts.severity}: ${finderName} flagged “${opts.findingSummary}” — assigned to ${opts.agentName} (${opts.taskId}). ${opts.taskPreview.slice(0, 100)}`,
      face: FACES['pool-cos'],
      color: COLORS['pool-cos'],
      assignTo: opts.agentId,
    });
  }

  /**
   * Urgent CoS → Matthew escalation (beyond staff power). Slack is optional.
   */
  announceFounderEscalation(
    esc: {
      subject: string;
      rundown: string;
      attempted: string;
      recommendation: string;
      severity?: 'urgent' | 'critical';
      source?: string;
    },
    slackArmed: boolean,
  ): OfficeChatMessage {
    const sev = (esc.severity ?? 'urgent').toUpperCase();
    const slackNote = slackArmed ? 'Slack ping armed.' : 'Slack webhook unset — channel only.';
    return this.push({
      kind: 'say',
      tags: ['task', 'review'],
      from: 'Chief of Staff',
      fromId: 'pool-cos',
      text: [
        `${sev} escalation → Matthew: ${esc.subject}`,
        `Found: ${esc.rundown.slice(0, 160)}`,
        `Stuck: ${esc.attempted.slice(0, 160)}`,
        `Recommend: ${esc.recommendation.slice(0, 160)}`,
        slackNote,
      ].join(' · '),
      face: FACES['pool-cos'],
      color: COLORS['pool-cos'],
      assignTo: 'matthew',
    });
  }

  /**
   * Private directed whisper (not posted to the company channel).
   * Soft = mid-task context. Blocking = superior pause + upward escalation
   * (no draft, no restart from scratch).
   */
  postWhisper(opts: {
    fromId: string;
    toId: string;
    text: string;
    mode?: WhisperMode;
    taskSummary?: string;
    context?: string;
  }): {
    ok: boolean;
    error?: string;
    whisper?: WhisperMessage;
    escalation?: BlockEscalationReport | null;
  } {
    const text = opts.text.trim();
    if (!text) return { ok: false, error: 'empty' };
    const crew = this.pool.list();
    const from =
      opts.fromId === MATTHEW_ID
        ? { id: MATTHEW_ID, name: 'Founder & CEO' }
        : crew.find((m) => m.id === opts.fromId);
    const toTarget =
      resolveWhisperTarget(opts.toId, crew) ??
      (opts.toId === MATTHEW_ID
        ? { id: MATTHEW_ID, name: 'Founder & CEO' }
        : crew.find((m) => m.id === opts.toId)
          ? { id: opts.toId, name: crew.find((m) => m.id === opts.toId)!.name }
          : null);
    if (!from || !toTarget) return { ok: false, error: 'unknown_agent' };
    const fromId = 'id' in from ? from.id : opts.fromId;
    const fromName = 'name' in from ? from.name : 'Founder & CEO';
    const modeRes = resolveWhisperMode(fromId, toTarget.id, opts.mode ?? 'soft');
    if (!modeRes.ok) return { ok: false, error: modeRes.error };

    const whisper: WhisperMessage = {
      id: `wsp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ts: Date.now(),
      from: fromName,
      fromId,
      to: toTarget.name,
      toId: toTarget.id,
      text: text.slice(0, 500),
      mode: modeRes.mode,
      emote: chooseEmote(text),
    };
    this.appendAndNotifyWhisper(whisper, 'whisper');

    const pending = {
      id: whisper.id,
      ts: whisper.ts,
      fromId: whisper.fromId,
      from: whisper.from,
      toId: whisper.toId,
      to: whisper.to,
      text: whisper.text,
      mode: whisper.mode,
      taskSummary: opts.taskSummary,
      context: opts.context,
    };
    const escalation = this.runner.deliverWhisper?.(pending) ?? null;
    return { ok: true, whisper, escalation: escalation ?? undefined };
  }

  /**
   * Grok Build (voice agent) posts as Matthew into the company channel.
   * Requires explicit `matthewPermission: true` — never invent consent.
   * Always tagged as relayed via Grok Build (not a direct Matthew line).
   */
  async postFounderMessage(
    raw: string,
    opts: {
      matthewPermission: boolean;
      model?: string;
      forceTask?: boolean;
    },
  ): Promise<{
    ok: boolean;
    error?: string;
    messages: OfficeChatMessage[];
    workspace?: string | null;
    workMode?: WorkMode;
  }> {
    if (opts.matthewPermission !== true) {
      return { ok: false, error: 'matthew_permission_required', messages: [] };
    }
    return this.postUser(raw, {
      model: opts.model,
      forceTask: opts.forceTask,
      relayVia: GROK_BUILD_RELAY.via,
      relayLabel: GROK_BUILD_RELAY.label,
    });
  }

  /** Matthew posts plain chat / emote; only CoS triages and replies to him. */
  async postUser(
    raw: string,
    opts: {
      model?: string;
      forceTask?: boolean;
      relayVia?: ChatRelayVia | string;
      relayLabel?: string;
    } = {},
  ): Promise<{
    ok: boolean;
    error?: string;
    messages: OfficeChatMessage[];
    workspace?: string | null;
    workMode?: WorkMode;
  }> {
    const text = raw.trim();
    if (!text) return { ok: false, error: 'empty', messages: [] };
    const now = Date.now();
    if (now - this.lastUserAt < USER_COOLDOWN_MS) {
      return { ok: false, error: 'slow_down', messages: [] };
    }
    this.lastUserAt = now;

    const relay =
      opts.relayVia != null && opts.relayVia !== ''
        ? {
            relayVia: opts.relayVia,
            relayLabel: opts.relayLabel ?? (opts.relayVia === GROK_BUILD_RELAY.via ? GROK_BUILD_RELAY.label : opts.relayVia),
          }
        : {};
    const founderTags: ChatTag[] = relay.relayVia ? ['founder'] : [];

    const emote = /^\/(\w+)\s*$/i.exec(text);
    if (emote) {
      const key = emote[1].toLowerCase();
      const phrase = EMOTES[key];
      if (!phrase) {
        const m = this.push({
          kind: 'system',
          tags: ['system', 'emote'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: `Unknown emote /${key}. Try: ${Object.keys(EMOTES).map((e) => `/${e}`).join(' ')}`,
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
        });
        return {
          ok: true,
          messages: [m],
          workspace: this.runner.getWorkspace(),
          workMode: this.runner.getWorkMode(),
        };
      }
      const m = this.push({
        kind: 'emote',
        tags: ['emote', 'banter', ...founderTags],
        from: 'Founder & CEO',
        fromId: 'matthew',
        text: phrase,
        face: FACES.matthew,
        color: COLORS.matthew,
        ...relay,
      });
      return {
        ok: true,
        messages: [m],
        workspace: this.runner.getWorkspace(),
        workMode: this.runner.getWorkMode(),
      };
    }

    const userMsg = this.push({
      kind: 'say',
      tags: ['banter', ...founderTags],
      from: 'Founder & CEO',
      fromId: 'matthew',
      text,
      face: FACES.matthew,
      color: COLORS.matthew,
      ...relay,
    });

    // Standby circuit breaker: queue while promoting; serve on elected replica.
    const cosMsgs = await getHierarchyFacade().standby.runProtected(() =>
      this.chiefOfStaffHandle(text, opts),
    );
    return {
      ok: true,
      messages: [userMsg, ...cosMsgs],
      workspace: this.runner.getWorkspace(),
      workMode: this.runner.getWorkMode(),
    };
  }

  /**
   * CoS reads plain chat: workspace intent → work dispatch → guarded banter.
   * Workers never answer Matthew directly — only CoS speaks back to him here.
   * Invoked only through `standby.runProtected` (see postUser).
   */
  private async chiefOfStaffHandle(
    text: string,
    opts: {
      model?: string;
      forceTask?: boolean;
      relayVia?: ChatRelayVia | string;
      relayLabel?: string;
    } = {},
  ): Promise<OfficeChatMessage[]> {
    const out: OfficeChatMessage[] = [];
    const viaGrok = opts.relayVia === GROK_BUILD_RELAY.via;
    const relayNote = viaGrok
      ? ` (Matthew via ${opts.relayLabel ?? GROK_BUILD_RELAY.label})`
      : opts.relayVia
        ? ` (Matthew via ${opts.relayLabel ?? opts.relayVia})`
        : '';

    // Multi-part founder messages: extract EVERY distinct request, then fulfill each.
    const intents = parseFounderIntents(text, { forceTask: opts.forceTask });

    if (intents.workMode.action === 'dodat') {
      this.runner.setWorkMode('dodat');
      out.push(
        this.push({
          kind: 'say',
          tags: ['mode'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: `Dodat mode on — the crew works the live site at ${DODAT_SITE_URL}. Workspace path does not apply.`,
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
        }),
      );
    } else if (intents.workMode.action === 'repo') {
      this.runner.setWorkMode('repo');
      out.push(
        this.push({
          kind: 'say',
          tags: ['mode', 'workspace'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: this.runner.getWorkspace()
            ? `Back to local-repo mode. Chalkboard returns — locked at ${this.runner.getWorkspace()}.`
            : 'Back to local-repo mode. Chalkboard returns — no folder locked yet; paste a path when ready.',
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
        }),
      );
    }

    if (intents.workspace.action === 'clear') {
      this.runner.setWorkspace(null);
      out.push(
        this.push({
          kind: 'say',
          tags: ['workspace'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: 'Workspace cleared — no folder locked. Tell me a path when you want the crew somewhere.',
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
        }),
      );
    } else if (intents.workspace.action === 'set') {
      const locked = this.runner.setWorkspace(intents.workspace.path);
      out.push(
        this.push({
          kind: 'say',
          tags: ['workspace'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: `Locked. The crew works only in ${locked} until you change it.`,
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
        }),
      );
    }

    // Quality audit is independent of workspace — always run when requested.
    if (intents.qualityAudit) {
      out.push(...this.runQualityAudit({ relayNote }));
    }

    // Pure workspace/mode/audit messages stop here (no task dispatch).
    if (!intents.wantsTask && !opts.forceTask) {
      if (out.length) return out;
      if (Date.now() - this.lastBanterAt < AGENT_BANTER_COOLDOWN_MS) {
        out.push(
          this.push({
            kind: 'say',
            tags: ['banter'],
            from: 'Chief of Staff',
            fromId: 'pool-cos',
            text: relayNote
              ? `Noted${relayNote}. Say the word when you want the crew on a task.`
              : 'Noted. Say the word when you want the crew on a task.',
            face: FACES['pool-cos'],
            color: COLORS['pool-cos'],
          }),
        );
        return out;
      }
      this.lastBanterAt = Date.now();
      out.push(
        this.push({
          kind: 'say',
          tags: ['banter'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: relayNote
            ? `Heard${relayNote}: ${this.banterReply(text)}`
            : this.banterReply(text),
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
        }),
      );
      return out;
    }

    // Task dispatch still needs a repo workspace (unless dodat).
    if (this.runner.getWorkMode() === 'repo' && !this.runner.getWorkspace()) {
      out.push(
        this.push({
          kind: 'say',
          tags: ['workspace', 'task'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: relayNote
            ? `Got it${relayNote}. No workspace locked yet — paste a full folder path, or say dodat.ai for live-site mode.`
            : 'No workspace locked yet. Tell me which folder (paste a full path), or say dodat.ai to switch to live-site mode.',
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
        }),
      );
      return out;
    }

    // Matthew → CoS only. CoS may self-handle light C-suite hats in chat, or delegate
    // to one of the six (fromCos). Hands-on coder/watcher/reviewer still via CoS routing.
    const specialty = intents.specialty;
    const route = resolveCosRoute(specialty);
    out.push(
      this.push({
        kind: 'say',
        tags: ['task'],
        from: 'Chief of Staff',
        fromId: 'pool-cos',
        text: route.selfHandle
          ? `I'll take the ${route.label} hat on this for you${relayNote}.`
          : `On it${relayNote} — routing to ${route.label}.`,
        face: FACES['pool-cos'],
        color: COLORS['pool-cos'],
      }),
    );

    if (route.selfHandle) {
      out.push(
        this.push({
          kind: 'say',
          tags: ['task', 'banter'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: this.selfHandleLine(route.hat, text),
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
        }),
      );
      return out;
    }

    try {
      const enqueued = await this.runner.enqueueTask(text, {
        specialty: route.specialty,
        model: opts.model,
        fromCos: route.fromCos,
      });
      out.push(
        this.push({
          kind: 'task',
          tags: ['task'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: `For you — I've passed this to ${enqueued.agentName}: ${text.slice(0, 120)}`,
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
          assignTo: enqueued.agentId,
        }),
      );
      // C-suite/specialist pickup is CoS-gated then shown as that agent speaking.
      this.reviewAndRelay(enqueued.agentName, enqueued.agentId, this.acceptDraft(enqueued.agentName), {
        tags: ['task', 'relay'],
        assignTo: enqueued.agentId,
      });
      const relayed = this.log[this.log.length - 1];
      if (relayed) out.push(relayed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      out.push(
        this.push({
          kind: 'say',
          tags: ['task', 'review'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: `Can't dispatch right now — ${msg}. Try again when someone is free.`,
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
        }),
      );
    }
    return out;
  }

  /**
   * Worker progress/output enters here — never the channel raw.
   * Quality gate → CoS failure report (+ optional fix request) or relay as the worker.
   */
  noteProgress(agentName: string, agentId: string, event: string, detail?: string): void {
    if (!/^(queued|running|done|error)$/.test(event)) return;

    if (event === 'queued' || event === 'running') {
      // Quiet mid-flight; avoid channel spam. Final outcomes are gated below.
      return;
    }

    if (event === 'error') {
      const reason = detail?.trim() || 'unknown error';
      this.push({
        kind: 'say',
        tags: ['task', 'review', 'progress'],
        from: 'Chief of Staff',
        fromId: 'pool-cos',
        text: `${agentName}'s update didn't pass review — ${reason}. I've asked them to fix it.`,
        face: FACES['pool-cos'],
        color: COLORS['pool-cos'],
        assignTo: agentId,
      });
      this.runner.requestWorkerFix?.(agentId, reason);
      return;
    }

    // done — gate the summary, then post as the worker if clean.
    const draft = detail?.trim()
      ? detail.replace(/^rounds=\d+\s*/, '').trim() || 'Done.'
      : 'Done.';
    // Model sometimes emits a JSON tool stub as plain text (no_tools path). Never
    // relay that — skip the channel silently and ask for a human-readable rewrite.
    if (looksLikeRawToolCallDump(draft)) {
      this.runner.requestWorkerFix?.(
        agentId,
        'rewrite in plain language — do not dump raw tool-call JSON into chat',
      );
      return;
    }
    this.reviewAndRelay(agentName, agentId, draft, { tags: ['task', 'progress', 'relay'] });
  }

  /**
   * Quality gate for worker drafts. On fail: CoS speaks. On pass: channel shows the worker.
   */
  reviewAndRelay(
    agentName: string,
    agentId: string,
    draft: string,
    opts: { tags?: ChatTag[]; assignTo?: string } = {},
  ): OfficeChatMessage {
    const gate = qualityGate(draft);
    if (!gate.ok) {
      this.runner.requestWorkerFix?.(agentId, gate.reason);
      return this.push({
        kind: 'say',
        tags: ['task', 'review', ...(opts.tags ?? [])],
        from: 'Chief of Staff',
        fromId: 'pool-cos',
        text: `Hold — ${agentName}'s line didn't clear: ${gate.reason}. Requesting a fix before it hits the channel.`,
        face: FACES['pool-cos'],
        color: COLORS['pool-cos'],
        assignTo: opts.assignTo ?? agentId,
      });
    }

    return this.push({
      kind: 'say',
      tags: ['relay', ...(opts.tags ?? [])],
      from: agentName,
      fromId: agentId,
      text: gate.text,
      face: agentIconFor(agentId),
      color: COLORS[agentId] || '#94A3B8',
      assignTo: opts.assignTo,
    });
  }

  /**
   * Chief Quality Officer audits the live transcript and reports to CoS.
   * CoS routes fixes (or escalates to Founder for systemic wiring).
   */
  private runQualityAudit(opts: { relayNote: string }): OfficeChatMessage[] {
    const report = reviewChannelTranscript(
      this.log.map((m) => ({
        id: m.id,
        fromId: m.fromId,
        text: m.text,
        emote: m.emote,
        face: m.face,
        kind: m.kind,
        tags: m.tags,
      })),
      {
        // Recent whisper|banter from the durable store (not a RAM ring).
        whispers: this.listWhispers(80).map((w) => ({
          fromId: w.fromId,
          toId: w.toId,
          text: w.text,
          mode: w.mode,
        })),
      },
    );
    const out: OfficeChatMessage[] = [];
    out.push(
      this.push({
        kind: 'say',
        tags: ['review', 'task'],
        from: QUALITY_OFFICER_NAME,
        fromId: QUALITY_OFFICER_ID,
        text: formatQualityReportForCos(report),
        face: agentIconFor(QUALITY_OFFICER_ID),
        color: COLORS[QUALITY_OFFICER_ID] || '#A3E8A3',
      }),
    );
    const routes = cosRoutesFromReport(report);
    const routeText = report.escalateToFounder
      ? `Taking Quality's report${opts.relayNote}. Health ${report.healthScore}/100 — escalating systemic wiring to Founder & CEO.`
      : routes.length
        ? `Taking Quality's report${opts.relayNote}. Health ${report.healthScore}/100 — routing ${routes
            .slice(0, 3)
            .map((r) => r.to)
            .join(', ')}.`
        : `Taking Quality's report${opts.relayNote}. Health ${report.healthScore}/100 — channel looks clean.`;
    out.push(
      this.push({
        kind: 'say',
        tags: ['review'],
        from: 'Chief of Staff',
        fromId: 'pool-cos',
        text: routeText,
        face: FACES['pool-cos'],
        color: COLORS['pool-cos'],
      }),
    );
    // Persist last report on the message tags via a structured system line for operators.
    out.push(
      this.push({
        kind: 'system',
        tags: ['review', 'system'],
        from: QUALITY_OFFICER_NAME,
        fromId: QUALITY_OFFICER_ID,
        text: JSON.stringify({
          type: 'channel_quality_report',
          healthScore: report.healthScore,
          leakIncidents: report.leakIncidents,
          nonFaceEmoteIncidents: report.nonFaceEmoteIncidents,
          malformedIncidents: report.malformedIncidents,
          mentionReplyRate: report.mentionReplyRate,
          responseLatencyMs: report.responseLatencyMs,
          escalateToFounder: report.escalateToFounder,
          findings: report.findings.slice(0, 12),
        }),
        face: agentIconFor(QUALITY_OFFICER_ID),
        color: COLORS[QUALITY_OFFICER_ID] || '#A3E8A3',
      }),
    );
    return out;
  }

  private banterReply(text: string): string {
    const t = text.toLowerCase();
    if (/hello|hi\b|hey/.test(t)) return 'Hello, Founder. The crew is at their desks — what should we ship?';
    if (/status|how.?s it/.test(t)) {
      const ws = this.runner.getWorkspace();
      return ws
        ? `Crew standing by in ${ws}. Drop a task and I will route it.`
        : 'Crew is standing by. No workspace locked yet — paste a folder path when ready.';
    }
    if (/thank/.test(t)) return 'Anytime. I will keep the side-chat from going off the rails.';
    return 'Heard. Give me a concrete ask and I will pick who owns it.';
  }

  private acceptDraft(name: string): string {
    switch (name) {
      case 'Chief Financial Officer':
        return 'On the resources — locking scope to the workspace.';
      case 'Chief Operating Officer':
        return 'Ops has it — lining up the dispatch.';
      case 'Chief Technology Officer':
        return 'Taking the technical execution.';
      case 'Chief Information Officer':
        return 'Pulling the memory and notes.';
      case 'Chief Marketing Officer':
        return 'Tuning the message for the channel.';
      case 'Chief Human Resources Officer':
        return 'Watching pace and crew wellbeing.';
      case 'Coder':
        return 'On it — opening the workspace.';
      case 'Watcher':
        return 'Watching the board.';
      case 'Reviewer':
        return 'Ready to check the output.';
      default:
        return 'Understood.';
    }
  }

  private selfHandleLine(hat: AgentSpecialty, text: string): string {
    const short = text.slice(0, 100);
    switch (hat) {
      case 'cfo':
        return `Workspace/resources noted: ${short}`;
      case 'cmo':
        return `I'll keep the channel clear on that.`;
      case 'chro':
        return `I'll keep the crew's side-chat from going sideways.`;
      default:
        return `Handled under the ${csuiteName(hat) ?? hat} hat.`;
    }
  }

  private push(
    partial: Omit<OfficeChatMessage, 'id' | 'ts' | 'channel'> & {
      ts?: number;
      channel?: ChatChannelId;
      /** Skip mention fan-out (used for mention-replies to avoid loops). */
      skipMentionFanout?: boolean;
    },
  ): OfficeChatMessage {
    const isAside = partial.kind === 'aside' || Boolean(partial.tags?.includes('aside'));
    // Asides are authored self-talk. Do not rewrite them through the banter fallback.
    const isBanter = Boolean(partial.tags?.includes('banter')) && !isAside;
    // Speakable chat stays short; system payloads (e.g. channel_quality_report JSON) need room.
    const textCap = partial.kind === 'system' ? 8_000 : 500;
    let text = stripNonFaceEmoji(partial.text.slice(0, textCap));
    if (isBanter) {
      // Absolute last line of defense — never post trait-leak banter.
      if (looksLikeBanterTraitLeak(text) || !isBanterSpeakable(text)) {
        text = enforceBanterSpeakable(text, 'the office', 'taking a quiet beat');
      }
      if (looksLikeBanterTraitLeak(text)) {
        text = 'Taking a quiet beat.';
      }
    }
    const wantsEmote =
      partial.emote !== undefined
        ? partial.emote
        : partial.kind !== 'system' && partial.fromId !== 'system'
          ? chooseEmote(text)
          : undefined;
    const emote =
      wantsEmote === undefined || wantsEmote === ''
        ? undefined
        : sanitizeFaceEmote(wantsEmote);
    const m: OfficeChatMessage = {
      id: `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ts: partial.ts ?? Date.now(),
      kind: partial.kind,
      channel: partial.channel ?? DEFAULT_CHANNEL,
      tags: partial.tags?.length ? [...partial.tags] : ['system'],
      from: partial.from,
      fromId: partial.fromId,
      text,
      // Identity icon — do not run through face-emote sanitizer (that would force 🙂).
      face: partial.face && !isFaceEmote(partial.face) ? partial.face : agentIconFor(partial.fromId),
      color: partial.color,
      emote,
      relayVia: partial.relayVia,
      relayLabel: partial.relayLabel,
      assignTo: partial.assignTo,
    };
    this.log.push(m);
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
    for (const fn of this.listeners) fn(m);
    // Append-only disk log — never truncate; fire-and-forget so chat stays snappy.
    void appendChannelMessage(m, this.runner.getWorkspace()).catch(() => {
      /* disk full / permission — live chat still works */
    });
    // Broadcast ping to every agent first — before mention filtering / read decisions.
    this.broadcastChannelPing(m);
    if (!partial.skipMentionFanout) {
      this.considerMentionReplies(m);
    }
    return m;
  }

  /**
   * Universal notification: every pool agent (busy or idle) is pinged that a new
   * channel line exists. Read vs ignore is decided per-agent afterward.
   */
  broadcastChannelPing(m: OfficeChatMessage, rng?: () => number): void {
    if (m.fromId === 'system' && m.kind === 'system') return;
    const agents = this.pool.list().map((member) => {
      const grounding = this.runner.getBanterGrounding?.(member.id);
      const activity =
        grounding?.activity?.includes('key') || grounding?.activity?.includes('tapping')
          ? 'type'
          : grounding?.activity?.includes('score')
            ? 'play'
            : grounding?.stationId
              ? 'work'
              : member.status === 'idle'
                ? 'idle'
                : 'work';
      return {
        id: member.id,
        status: member.status,
        activity,
      };
    });
    this.channelNotify.broadcast(
      {
        messageId: m.id,
        channel: m.channel,
        fromId: m.fromId,
        from: m.from,
        kind: m.kind,
        textPreview: m.text.slice(0, 240),
        ts: m.ts,
      },
      agents,
      rng,
    );
  }

  /** Drain channel lines this agent chose to read (after being pinged). */
  drainChannelNotices(agentId: string): string | null {
    const read = this.channelNotify.drainRead(agentId);
    this.channelNotify.pruneIgnored(agentId);
    return this.channelNotify.formatReadContext(read);
  }

  /**
   * When a channel line names another agent, that agent may optionally reply.
   * Evaluation is role + content based — not an auto-post for every mention.
   * Ambient banter lines that name someone go through the same path via push().
   */
  considerMentionReplies(source: OfficeChatMessage, rng?: () => number): OfficeChatMessage[] {
    if (source.kind === 'system' || source.kind === 'emote' || source.kind === 'aside') return [];
    if (source.tags.includes('mention-reply') || source.tags.includes('aside')) return [];
    if (source.fromId === 'system') return [];

    const mentioned = extractMentions(source.text, source.fromId).slice(0, 2);
    const out: OfficeChatMessage[] = [];
    for (const hit of mentioned) {
      // Busy agents still "hear" the mention but are less likely — evaluateMentionReply
      // already applies skips; we additionally soft-skip if pool marks them busy.
      const member = this.pool.list().find((m) => m.id === hit.id);
      if (member?.status === 'busy' && (rng ?? Math.random)() > 0.25) continue;

      const decision = evaluateMentionReply({
        mentionedId: hit.id,
        mentionedName: hit.name,
        fromId: source.fromId,
        fromName: source.from,
        text: source.text,
        rng,
      });
      if (!decision.reply || !decision.text) continue;

      out.push(
        this.push({
          kind: 'say',
          tags: ['banter', 'mention-reply'],
          from: hit.name,
          fromId: hit.id,
          text: decision.text,
          face: agentIconFor(hit.id),
          color: COLORS[hit.id] || '#94A3B8',
          skipMentionFanout: true,
        }),
      );
    }
    return out;
  }
}

/** Heuristic quality gate — blocks empty / toxic / dump noise; light cleanup on pass. */
export function qualityGate(draft: string): { ok: true; text: string } | { ok: false; reason: string } {
  const raw = draft.trim();
  if (!raw) return { ok: false, reason: 'empty update' };
  if (raw.length > 480) return { ok: false, reason: 'update too long' };
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(raw)) return { ok: false, reason: 'control characters' };
  if (/\b(rm\s+-rf\s+[\\/]|format\s+c:|del\s+\/s\s+\/q|drop\s+database|password\s*[:=]\s*\S+)/i.test(raw)) {
    return { ok: false, reason: 'dangerous content' };
  }
  if (/\b(fuck|shit|asshole)\b/i.test(raw)) return { ok: false, reason: 'language' };
  // Raw tool-call JSON / fenced tool stubs must never relay as spoken channel text.
  if (looksLikeRawToolCallDump(raw)) {
    return { ok: false, reason: 'raw tool-call dump' };
  }
  // Soft trim trailing stack-noise markers.
  const text = raw.replace(/\s+/g, ' ').replace(/\s+at\s+\S+\(\S+:\d+:\d+\)(\s+at\s+\S+\(\S+:\d+:\d+\))+$/i, '').trim();
  if (!text) return { ok: false, reason: 'empty after cleanup' };
  return { ok: true, text: text.slice(0, 400) };
}

function looksLikeWorkBeyondWorkspace(text: string): boolean {
  const stripped = text
    .replace(/["'`][^"'`]+["'`]/g, ' ')
    .replace(/\b[A-Za-z]:[\\/][^\s]+/g, ' ')
    .replace(/\/(?:Users|home|coding)[^\s]*/g, ' ');
  return (
    inferSpecialty(stripped) !== 'general' ||
    /\b(please|need|can you|could you|assign|fix|build|make|write|check|review|watch|implement|create)\b/i.test(stripped)
  );
}

/** Route ambient/banter into the room channel that matches live grounding. */
export function channelForBanter(
  speakerId: string,
  grounding?: BanterGrounding | null,
): ChatChannelId {
  const station = grounding?.stationId?.toLowerCase() ?? '';
  const place = grounding?.place?.toLowerCase() ?? '';
  if (station.includes('uplift') || place.includes('uplift')) return 'uplift';
  if (
    station.includes('founder') ||
    station.includes('matthew') ||
    place.includes("matthew's desk") ||
    place.includes('founder')
  ) {
    return 'founder';
  }
  if (
    station.includes('cos') ||
    station.includes('rec') ||
    place.includes('cos rec') ||
    place.includes('rec room') ||
    speakerId.startsWith('cos-standby')
  ) {
    return 'cos-rec';
  }
  // Primary CoS idle chatter still lands on company unless grounded elsewhere.
  return 'office';
}

export function isChatChannelId(v: unknown): v is ChatChannelId {
  return v === 'office' || v === 'founder' || v === 'uplift' || v === 'cos-rec';
}

/**
 * CoS routing: C-suite hats only via fromCos; light cmo/chro/cfo chat may self-handle;
 * coding specialties go to hands-on crew still announced by CoS.
 */
function resolveCosRoute(specialty: AgentSpecialty): {
  specialty: AgentSpecialty;
  label: string;
  fromCos: boolean;
  selfHandle: boolean;
  hat: AgentSpecialty;
} {
  if (specialty === 'coder' || specialty === 'watcher' || specialty === 'reviewer') {
    const label = specialty === 'coder' ? 'Coder' : specialty === 'watcher' ? 'Watcher' : 'Reviewer';
    return { specialty, label, fromCos: false, selfHandle: false, hat: specialty };
  }
  if (isCsuiteSpecialty(specialty)) {
    // Light wellbeing/comms can stay with CoS; heavier hats → matching C-suite.
    if (specialty === 'cmo' || specialty === 'chro') {
      return {
        specialty,
        label: csuiteName(specialty) ?? specialty.toUpperCase(),
        fromCos: true,
        selfHandle: true,
        hat: specialty,
      };
    }
    return {
      specialty,
      label: csuiteName(specialty) ?? specialty.toUpperCase(),
      fromCos: true,
      selfHandle: false,
      hat: specialty,
    };
  }
  // general → Chief Technology Officer as default technical owner under Chief of Staff
  return {
    specialty: 'cto',
    label: 'Chief Technology Officer',
    fromCos: true,
    selfHandle: false,
    hat: 'cto',
  };
}
