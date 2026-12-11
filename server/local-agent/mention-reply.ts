/**
 * Company-channel name mentions → optional reply consideration.
 *
 * Not auto-post: the mentioned agent evaluates message + role and only
 * replies when a response is warranted. Used by OfficeChat.push / ambient banter.
 */
import { agentDisplayName, mentionableNames, MATTHEW_ID } from './hierarchy.ts';
import { DEFAULT_CREW, type AgentSpecialty } from './pool.ts';

export interface MentionHit {
  id: string;
  name: string;
}

export interface MentionReplyDecision {
  reply: boolean;
  text?: string;
  reason: string;
}

/** Find mentioned crew names in text (excludes speaker; skips Matthew/CEO human seat). */
export function extractMentions(text: string, excludeFromId?: string): MentionHit[] {
  const hits: MentionHit[] = [];
  const lower = text.toLowerCase();
  const seen = new Set<string>();
  for (const row of mentionableNames()) {
    if (row.id === MATTHEW_ID || row.id === 'pool-ceo') continue;
    if (excludeFromId && (row.id === excludeFromId || (excludeFromId === MATTHEW_ID && row.id === 'pool-ceo'))) {
      continue;
    }
    if (seen.has(row.id)) continue;
    const idx = lower.indexOf(row.name.toLowerCase());
    if (idx < 0) continue;
    // Word-ish boundary: avoid matching inside longer tokens when possible.
    const before = idx === 0 ? ' ' : lower[idx - 1]!;
    const after = lower[idx + row.name.length] ?? ' ';
    if (/[a-z0-9]/i.test(before) || /[a-z0-9]/i.test(after)) continue;
    seen.add(row.id);
    hits.push({ id: row.id, name: row.name });
  }
  return hits;
}

function specialtyFor(id: string): AgentSpecialty | undefined {
  return DEFAULT_CREW.find((m) => m.id === id)?.specialty;
}

/**
 * Heuristic: should this mentioned agent post a public channel reply?
 * Conservative — questions / direct asks / role-relevant nudges win; pure
 * name-drops usually stay quiet.
 */
export function evaluateMentionReply(opts: {
  mentionedId: string;
  mentionedName: string;
  fromId: string;
  fromName: string;
  text: string;
  rng?: () => number;
}): MentionReplyDecision {
  const rng = opts.rng ?? Math.random;
  const t = opts.text.toLowerCase();
  const name = opts.mentionedName.toLowerCase();
  const specialty = specialtyFor(opts.mentionedId);

  const addressed =
    new RegExp(`\\b(hey|hi|hello|yo)\\s+${escapeRe(name)}\\b`, 'i').test(opts.text) ||
    new RegExp(`\\b${escapeRe(name)}[,:]`, 'i').test(opts.text) ||
    new RegExp(`\\b${escapeRe(name)}\\b.{0,40}\\?`, 'i').test(opts.text);

  const asksThem =
    addressed &&
    /\?|anything|status|ready|free|can you|could you|need|ping|check|look|watch|review|help/.test(t);

  const roleNudge = roleRelevant(specialty, t);
  const pureNameDrop = !addressed && !asksThem && !roleNudge;

  if (pureNameDrop) {
    // Rare ambient acknowledgment only.
    if (rng() > 0.12) return { reply: false, reason: 'name_drop' };
  } else if (!asksThem && !roleNudge && addressed) {
    if (rng() > 0.45) return { reply: false, reason: 'weak_address' };
  } else if (!asksThem && roleNudge) {
    if (rng() > 0.55) return { reply: false, reason: 'role_nudge_skip' };
  }
  // Strong ask → almost always reply
  if (asksThem && rng() > 0.92) return { reply: false, reason: 'busy_skip' };

  const text = craftReply(opts.fromName, opts.text, specialty);
  return { reply: true, text, reason: asksThem ? 'direct_ask' : roleNudge ? 'role_fit' : 'courtesy' };
}

function roleRelevant(specialty: AgentSpecialty | undefined, t: string): boolean {
  switch (specialty) {
    case 'watcher':
      return /\b(board|watch|monitor|quiet|moving|status|files)\b/.test(t);
    case 'reviewer':
      return /\b(review|check|validate|rubber.?stamp|eyes|output)\b/.test(t);
    case 'coder':
      return /\b(code|editor|file|implement|build|write|ship)\b/.test(t);
    case 'cto':
      return /\b(tech|technical|spike|architect|stack)\b/.test(t);
    case 'cfo':
      return /\b(workspace|resource|path|budget|disk)\b/.test(t);
    case 'coo':
      return /\b(dispatch|ops|route|lane)\b/.test(t);
    case 'cio':
      return /\b(memory|notes|context|info)\b/.test(t);
    case 'cmo':
      return /\b(channel|message|announce|comms)\b/.test(t);
    case 'chro':
      return /\b(break|wellbeing|side.?chat|pace)\b/.test(t);
    case 'cos':
      return /\b(route|crew|workspace|task|matthew)\b/.test(t);
    default:
      return false;
  }
}

function craftReply(
  fromName: string,
  source: string,
  specialty: AgentSpecialty | undefined,
): string {
  const q = /\?/.test(source);
  switch (specialty) {
    case 'watcher':
      return q
        ? `${fromName} — board's still quiet on my side. I'll flag anything that moves.`
        : `Copy, ${fromName}. Watching.`;
    case 'reviewer':
      return q
        ? `${fromName} — free to review when there's output.`
        : `Noted, ${fromName}. Ready when you need eyes.`;
    case 'coder':
      return q
        ? `${fromName} — editor's warm. Send a concrete ask.`
        : `Heard you, ${fromName}. Standing by.`;
    case 'cto':
      return q
        ? `${fromName} — Chief Technology Officer can take the technical angle; route it through Chief of Staff if it's work.`
        : `Ack, ${fromName}.`;
    case 'cos':
      return q
        ? `${fromName} — Chief of Staff here; say the word and I'll route it.`
        : `Listening, ${fromName}.`;
    case 'cfo':
      return q
        ? `${fromName} — Chief Financial Officer says resources look fine; paste a path if you want a lock.`
        : `Noted, ${fromName}.`;
    case 'coo':
      return q
        ? `${fromName} — Chief Operating Officer reports dispatch is clear.`
        : `Copy, ${fromName}.`;
    case 'cio':
      return q
        ? `${fromName} — Chief Information Officer can file that into memory/notes.`
        : `Logged mentally, ${fromName}.`;
    case 'cmo':
      return q
        ? `${fromName} — Chief Marketing Officer here; keep it short on the channel and I'll help polish if needed.`
        : `Ack, ${fromName}.`;
    case 'chro':
      return q
        ? `${fromName} — Chief Human Resources Officer checking in; side-chat's healthy — stretch if you need it.`
        : `Heard, ${fromName}.`;
    default:
      return q ? `${fromName} — saw the ping.` : `Ack, ${fromName}.`;
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function mentionLabel(id: string): string {
  return agentDisplayName(id);
}
