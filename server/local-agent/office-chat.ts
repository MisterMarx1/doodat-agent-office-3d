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
  csuiteName,
  inferSpecialty,
  isCsuiteSpecialty,
  type AgentPool,
  type AgentSpecialty,
} from './pool.ts';
import { inferWorkspaceIntent } from './workspace-intent.ts';
import { DOODAT_SITE_URL, inferWorkModeIntent, type WorkMode } from './work-mode.ts';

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
  | 'review';

export type ChatKind = 'say' | 'emote' | 'task' | 'system';

export interface OfficeChatMessage {
  id: string;
  ts: number;
  kind: ChatKind;
  /** Logical channel — always `office` for now (split-ready). */
  channel: ChatChannelId;
  /** Filter/split hints (task vs banter, etc.). */
  tags: ChatTag[];
  /** Display name (Founder & CEO, Chief of Staff, Coder, …). */
  from: string;
  /** Pool session id when from an agent; "matthew" for the user. */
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
  /** Optional assignment target for task lines. */
  assignTo?: string;
}

/** Soft palette — speakers pick randomly (optionally word-biased), never a 1:1 role map. */
const SPEAK_EMOTES = [
  '😊',
  '🙂',
  '😉',
  '🤔',
  '😅',
  '✨',
  '🔥',
  '👍',
  '👀',
  '☕',
  '🛠️',
  '📋',
  '💡',
  '🙌',
  '🫡',
  '😎',
  '🤓',
  '💬',
  '🎯',
  '🚀',
] as const;

/** Agent (or Matthew) chooses an emote for this message — random, lightly word-biased. */
export function chooseEmote(text: string): string {
  const pool = [...SPEAK_EMOTES];
  if (/thank|cheers|nice|great|love/i.test(text)) pool.push('🙏', '😊', '🙌', '💛');
  if (/done|ship|finish|ready|landed|shipped/i.test(text)) pool.push('✅', '🎉', '🚀', '🏁');
  if (/think|hmm|wonder|maybe|consider/i.test(text)) pool.push('🤔', '💭', '🧐');
  if (/watch|look|see|monitor/i.test(text)) pool.push('👀', '🔍');
  if (/fix|bug|broke|fail/i.test(text)) pool.push('🔧', '😅', '🧪');
  if (/coffee|break|lunch/i.test(text)) pool.push('☕', '🧋', '😴');
  return pool[Math.floor(Math.random() * pool.length)]!;
}

const AMBIENT_LINES: ReadonlyArray<{ fromId: string; from: string; text: string }> = [
  { fromId: 'pool-cos', from: 'Chief of Staff', text: 'Anyone need a hand before the next ask lands?' },
  { fromId: 'pool-cfo', from: 'CFO', text: 'Resources look quiet — good window to lock a workspace.' },
  { fromId: 'pool-coo', from: 'COO', text: 'Dispatch lane is clear. Ping me when something needs routing.' },
  { fromId: 'pool-cto', from: 'CTO', text: 'Happy to dig into a technical spike if one shows up.' },
  { fromId: 'pool-cio', from: 'CIO', text: 'Notes are tidy. Drop context and I’ll file it.' },
  { fromId: 'pool-cmo', from: 'CMO', text: 'Channel’s calm — keep lines short and tagged.' },
  { fromId: 'pool-chro', from: 'CHRO', text: 'Stretch break? Desk legs get stiff around here.' },
  { fromId: 'pool-coder', from: 'Coder', text: 'Standing by with the editor warm.' },
  { fromId: 'pool-watcher', from: 'Watcher', text: 'Board’s quiet. I’ll flag anything that moves.' },
  { fromId: 'pool-reviewer', from: 'Reviewer', text: 'Ready to rubber-stamp or push back — your call.' },
  { fromId: 'pool-cos', from: 'Chief of Staff', text: 'No workspace locked yet is fine — chat stays open either way.' },
  { fromId: 'pool-cto', from: 'CTO', text: 'Doodat or repo, same crew. Just say the mode.' },
  { fromId: 'pool-cmo', from: 'CMO', text: 'Who’s grabbing coffee? Figuratively speaking.' },
  { fromId: 'pool-coder', from: 'Coder', text: 'I could use a small task to stay sharp.' },
  { fromId: 'pool-chro', from: 'CHRO', text: 'Side-chat health looks good. Keep it friendly.' },
];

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

export class OfficeChat {
  private log: OfficeChatMessage[] = [];
  private lastUserAt = 0;
  private lastBanterAt = 0;
  private listeners = new Set<(m: OfficeChatMessage) => void>();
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
   * Freeform banter bypasses the CoS quality gate (that gate is for task/relay drafts only).
   */
  tickAmbientBanter(now = Date.now()): OfficeChatMessage | null {
    if (now - this.lastBanterAt < AGENT_BANTER_COOLDOWN_MS) return null;
    if (now - this.lastUserAt < 6_000) return null;
    const idle = this.pool.list().filter((m) => m.status === 'idle' && m.id !== 'pool-ceo');
    if (!idle.length) return null;
    const idleIds = new Set(idle.map((m) => m.id));
    const lines = AMBIENT_LINES.filter((l) => idleIds.has(l.fromId));
    const line =
      lines[Math.floor(Math.random() * lines.length)] ??
      (() => {
        const s = idle[Math.floor(Math.random() * idle.length)]!;
        return { fromId: s.id, from: s.name, text: 'Anyone else restless, or just me?' };
      })();
    const speaker = idle.find((m) => m.id === line.fromId) ?? idle[0]!;
    this.lastBanterAt = now;
    return this.push({
      kind: 'say',
      tags: ['banter'],
      from: speaker.name,
      fromId: speaker.id,
      text: line.text,
      face: FACES[speaker.id] || '🙂',
      color: COLORS[speaker.id] || '#94A3B8',
      emote: chooseEmote(line.text),
    });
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

  /** Matthew posts plain chat / emote; only CoS triages and replies to him. */
  async postUser(
    raw: string,
    opts: { model?: string; forceTask?: boolean } = {},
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
        tags: ['emote', 'banter'],
        from: 'Founder & CEO',
        fromId: 'matthew',
        text: phrase,
        face: FACES.matthew,
        color: COLORS.matthew,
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
      tags: ['banter'],
      from: 'Founder & CEO',
      fromId: 'matthew',
      text,
      face: FACES.matthew,
      color: COLORS.matthew,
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
    opts: { model?: string; forceTask?: boolean } = {},
  ): Promise<OfficeChatMessage[]> {
    const out: OfficeChatMessage[] = [];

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
            text: 'Noted. Say the word when you want the crew on a task.',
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
          text: this.banterReply(text),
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
          text: 'No workspace locked yet. Tell me which folder (paste a full path), or say doodat.ai to switch to live-site mode.',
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
          ? `I'll take the ${route.label} hat on this for you.`
          : `On it — routing to ${route.label}.`,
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
      case 'CFO':
        return 'On the resources — locking scope to the workspace.';
      case 'COO':
        return 'Ops has it — lining up the dispatch.';
      case 'CTO':
        return 'Taking the technical execution.';
      case 'CIO':
        return 'Pulling the memory and notes.';
      case 'CMO':
        return 'Tuning the message for the channel.';
      case 'CHRO':
        return 'Watching pace and side-chat health.';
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
    partial: Omit<OfficeChatMessage, 'id' | 'ts' | 'channel'> & { ts?: number; channel?: ChatChannelId },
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
      assignTo: partial.assignTo,
    };
    this.log.push(m);
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
    for (const fn of this.listeners) fn(m);
    return m;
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
  // general → CTO as default technical owner under CoS (never Matthew→C-suite direct)
  return { specialty: 'cto', label: 'CTO', fromCos: true, selfHandle: false, hat: 'cto' };
}
