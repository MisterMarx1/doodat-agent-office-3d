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
  appendChannelMessage,
  readChannelLog,
  type ChannelLogRecord,
} from './company-channel-log.ts';
import {
  MATTHEW_ID,
  resolveWhisperMode,
  resolveWhisperTarget,
  type BlockEscalationReport,
  type WhisperMode,
} from './hierarchy.ts';
import {
  composeAmbientBanter,
  composeSceneChangeReactions,
  looksLikeMetaChatBanter,
  type SceneChangeEvent,
} from './ambient-banter.ts';
import { evaluateMentionReply, extractMentions } from './mention-reply.ts';
import {
  csuiteName,
  inferSpecialty,
  isCsuiteSpecialty,
  type AgentPool,
  type AgentSpecialty,
} from './pool.ts';
import { inferWorkspaceIntent } from './workspace-intent.ts';
import type { PendingWhisper } from './whisper-inbox.ts';
import { DOODAT_SITE_URL, inferWorkModeIntent, type WorkMode } from './work-mode.ts';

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
};

/** Single shipped channel; future splits keep this id or add siblings. */
export type ChatChannelId = 'office';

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
  | 'mention-reply';

export type ChatKind = 'say' | 'emote' | 'task' | 'system';

export interface OfficeChatMessage {
  id: string;
  ts: number;
  kind: ChatKind;
  /** Logical channel — always `office` for now (split-ready). */
  channel: ChatChannelId;
  /** Filter/split hints (task vs banter, etc.). */
  tags: ChatTag[];
  /** Display name (Founder & CEO, Chief of Staff, Coder, …) — the author. */
  from: string;
  /** Pool session id when from an agent; "matthew" for the user (author id). */
  fromId: string;
  text: string;
  /** Expressive face glyph shown left of the bubble. */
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

/**
 * Face-only emote palette (no objects, animals, symbols, gestures).
 * Speakers pick randomly (optionally word-biased) — never a 1:1 role map.
 */
export const SPEAK_EMOTES = [
  '😀',
  '😃',
  '😄',
  '😁',
  '😊',
  '🙂',
  '😉',
  '😌',
  '😍',
  '😎',
  '🤓',
  '🧐',
  '🤔',
  '🤨',
  '😐',
  '😑',
  '😶',
  '🙄',
  '😏',
  '😣',
  '😥',
  '😮',
  '😯',
  '😲',
  '😳',
  '🥺',
  '😢',
  '😭',
  '😤',
  '😠',
  '😡',
  '🤬',
  '🤯',
  '🥴',
  '😵',
  '😴',
  '🥱',
  '😷',
  '🤒',
  '🤕',
  '🤢',
  '🤮',
  '🤧',
  '🥵',
  '🥶',
  '😅',
  '😆',
  '🤣',
  '😂',
  '😇',
  '🥳',
  '🫡',
  '🫣',
  '🫢',
  '🤫',
  '🤭',
  '🫠',
  '😬',
  '😓',
  '😞',
  '😔',
  '😟',
  '😕',
  '🙁',
  '☹️',
  '😮‍💨',
] as const;

const FACE_EMOTE_SET = new Set<string>(SPEAK_EMOTES);

/** Agent (or Matthew) chooses a face emote for this message — random, lightly word-biased. */
export function chooseEmote(text: string): string {
  const pool: string[] = [...SPEAK_EMOTES];
  if (/thank|cheers|nice|great|love|happy/i.test(text)) {
    pool.push('😊', '😄', '😁', '😍', '🥳', '😇');
  }
  if (/done|ship|finish|ready|landed|shipped|success/i.test(text)) {
    pool.push('😊', '😄', '🥳', '😎', '😌');
  }
  if (/think|hmm|wonder|maybe|consider/i.test(text)) {
    pool.push('🤔', '🧐', '🤨', '😐');
  }
  if (/watch|look|see|monitor|surprise/i.test(text)) {
    pool.push('😮', '😯', '😲', '😳', '🫣');
  }
  if (/fix|bug|broke|fail|error|angry/i.test(text)) {
    pool.push('😅', '😬', '😣', '😤', '😠', '🤯');
  }
  if (/coffee|break|lunch|tired|sleep/i.test(text)) {
    pool.push('😴', '🥱', '😌', '😮‍💨');
  }
  if (/sad|sorry|miss/i.test(text)) {
    pool.push('😢', '😞', '😔', '🥺');
  }
  const facePool = pool.filter((e) => FACE_EMOTE_SET.has(e));
  const pickFrom = facePool.length ? facePool : [...SPEAK_EMOTES];
  return pickFrom[Math.floor(Math.random() * pickFrom.length)]!;
}

/** True when the glyph is in the shared face-only palette (tests / guards). */
export function isFaceEmote(emote: string): boolean {
  return FACE_EMOTE_SET.has(emote);
}

const FACES: Record<string, string> = {
  matthew: '🧐',
  'pool-ceo': '🧐',
  'pool-cos': '📋',
  'pool-cfo': '💹',
  'pool-coo': '⚙️',
  'pool-cto': '🛠️',
  'pool-cio': '📚',
  'pool-cmo': '📣',
  'pool-chro': '🫶',
  'pool-coder': '💻',
  'pool-watcher': '👀',
  'pool-reviewer': '🔎',
  system: '⬡',
};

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
/** Ambient freeform banter — independent of workspace / doodat / quality gate. */
const AMBIENT_MIN_MS = 14_000;
const AMBIENT_JITTER_MS = 18_000;
const DEFAULT_CHANNEL: ChatChannelId = 'office';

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
}

export class OfficeChat {
  private log: OfficeChatMessage[] = [];
  private whispers: WhisperMessage[] = [];
  private lastUserAt = 0;
  private lastBanterAt = 0;
  private listeners = new Set<(m: OfficeChatMessage) => void>();
  private whisperListeners = new Set<(m: WhisperMessage) => void>();
  private ambientTimer: ReturnType<typeof setTimeout> | null = null;
  private ambientStopped = false;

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
  }

  /** Stop the idle banter ticker (tests / shutdown). */
  stopAmbientBanter(): void {
    this.ambientStopped = true;
    if (this.ambientTimer) {
      clearTimeout(this.ambientTimer);
      this.ambientTimer = null;
    }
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
   * Idle side-chat among the crew. Not gated on workspace or doodat mode.
   * Room-aware, role-voiced, dark-empath — never meta about the channel UI.
   */
  tickAmbientBanter(now = Date.now(), rng = Math.random): OfficeChatMessage | null {
    if (now - this.lastBanterAt < AGENT_BANTER_COOLDOWN_MS) return null;
    if (now - this.lastUserAt < 6_000) return null;
    const present = this.pool.list();
    const idle = present.filter((m) => m.status === 'idle' && m.id !== 'pool-ceo');
    if (!idle.length) return null;
    const speaker = idle[Math.floor(rng() * idle.length)]!;
    const seedEmote = chooseEmote(speaker.roleLabel);
    let line = composeAmbientBanter({
      speaker,
      present,
      workMode: this.runner.getWorkMode(),
      workspace: this.runner.getWorkspace(),
      emote: seedEmote,
      rng,
    });
    if (looksLikeMetaChatBanter(line.text)) {
      line = composeAmbientBanter({
        speaker,
        present,
        workMode: this.runner.getWorkMode(),
        workspace: this.runner.getWorkspace(),
        emote: seedEmote,
        rng,
      });
    }
    const emote = chooseEmote(line.text) || seedEmote;
    this.lastBanterAt = now;
    return this.push({
      kind: 'say',
      tags: ['banter'],
      from: speaker.name,
      fromId: speaker.id,
      text: line.text,
      face: FACES[speaker.id] || '🙂',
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
          face: FACES[r.id] || '🙂',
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
    // Single shipped channel — avoid filter+alloc on every status poll.
    if (channel === DEFAULT_CHANNEL) return this.log.slice(-limit);
    return this.log.filter((m) => m.channel === channel).slice(-limit);
  }

  /** Append-only on-disk history (never truncated). */
  async listHistory(limit = 500): Promise<{ path: string; records: ChannelLogRecord[] }> {
    return readChannelLog(this.runner.getWorkspace(), undefined, limit);
  }

  listWhispers(limit = 100): WhisperMessage[] {
    return this.whispers.slice(-limit);
  }

  subscribeWhispers(fn: (m: WhisperMessage) => void): () => void {
    this.whisperListeners.add(fn);
    return () => this.whisperListeners.delete(fn);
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
    this.whispers.push(whisper);
    if (this.whispers.length > 200) this.whispers.splice(0, this.whispers.length - 200);
    for (const fn of this.whisperListeners) fn(whisper);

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

    const cosMsgs = await this.chiefOfStaffHandle(text, opts);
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

    const modeIntent = inferWorkModeIntent(text);
    if (modeIntent.action === 'doodat') {
      this.runner.setWorkMode('doodat');
      out.push(
        this.push({
          kind: 'say',
          tags: ['mode'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: `Doodat mode on — the crew works the live site at ${DOODAT_SITE_URL}. Chalkboard hides; LED TV takes the wall. Workspace path does not apply.`,
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
        }),
      );
      if (!opts.forceTask && !looksLikeWorkBeyondWorkspace(text) && !/\b(fix|build|check|probe|audit)\b/i.test(text)) {
        return out;
      }
    } else if (modeIntent.action === 'repo') {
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
      if (!opts.forceTask && !looksLikeWorkBeyondWorkspace(text)) return out;
    }

    const wsIntent = inferWorkspaceIntent(text);
    if (wsIntent.action === 'clear') {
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
      return out;
    }
    if (wsIntent.action === 'set') {
      const locked = this.runner.setWorkspace(wsIntent.path);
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
      if (!opts.forceTask && !looksLikeWorkBeyondWorkspace(text)) return out;
    }

    const specialty = inferSpecialty(text);
    const looksLikeWork =
      opts.forceTask ||
      specialty !== 'general' ||
      /\b(please|need|can you|could you|assign|do|fix|build|make|write|check|review|watch)\b/i.test(text);

    if (!looksLikeWork) {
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

    if (this.runner.getWorkMode() === 'repo' && !this.runner.getWorkspace()) {
      out.push(
        this.push({
          kind: 'say',
          tags: ['workspace', 'task'],
          from: 'Chief of Staff',
          fromId: 'pool-cos',
          text: relayNote
            ? `Got it${relayNote}. No workspace locked yet — paste a full folder path, or say doodat.ai for live-site mode.`
            : 'No workspace locked yet. Tell me which folder (paste a full path), or say doodat.ai to switch to live-site mode.',
          face: FACES['pool-cos'],
          color: COLORS['pool-cos'],
        }),
      );
      return out;
    }

    // Matthew → CoS only. CoS may self-handle light C-suite hats in chat, or delegate
    // to one of the six (fromCos). Hands-on coder/watcher/reviewer still via CoS routing.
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
      face: FACES[agentId] || '🙂',
      color: COLORS[agentId] || '#94A3B8',
      assignTo: opts.assignTo,
    });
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
    const text = partial.text.slice(0, 500);
    const wantsEmote =
      partial.emote !== undefined
        ? partial.emote
        : partial.kind !== 'system' && partial.fromId !== 'system'
          ? chooseEmote(text)
          : undefined;
    const m: OfficeChatMessage = {
      id: `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ts: partial.ts ?? Date.now(),
      kind: partial.kind,
      channel: partial.channel ?? DEFAULT_CHANNEL,
      tags: partial.tags?.length ? [...partial.tags] : ['system'],
      from: partial.from,
      fromId: partial.fromId,
      text,
      face: partial.face,
      color: partial.color,
      emote: wantsEmote || undefined,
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
    if (!partial.skipMentionFanout) {
      this.considerMentionReplies(m);
    }
    return m;
  }

  /**
   * When a channel line names another agent, that agent may optionally reply.
   * Evaluation is role + content based — not an auto-post for every mention.
   * Ambient banter lines that name someone go through the same path via push().
   */
  considerMentionReplies(source: OfficeChatMessage, rng?: () => number): OfficeChatMessage[] {
    if (source.kind === 'system' || source.kind === 'emote') return [];
    if (source.tags.includes('mention-reply')) return [];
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
          face: FACES[hit.id] || '🙂',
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
