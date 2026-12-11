/**
 * Multi-part founder / Matthew message intent extraction.
 * One line can request workspace + mode + channel audit + hands-on work —
 * CoS must address every distinct part, not stop after the first.
 */
import { inferSpecialty, type AgentSpecialty } from './pool.ts';
import { inferWorkspaceIntent, type WorkspaceIntent } from './workspace-intent.ts';
import { inferWorkModeIntent, type WorkModeIntent } from './work-mode.ts';

export interface FounderIntents {
  workMode: WorkModeIntent;
  workspace: WorkspaceIntent;
  /** Channel health / leaks / emoji / mention audit → Chief Quality Officer. */
  qualityAudit: boolean;
  /** Remaining specialty for task dispatch (after stripping workspace/mode/audit cues). */
  specialty: AgentSpecialty;
  /** True when Matthew also asked for hands-on / delegated work. */
  wantsTask: boolean;
}

const QUALITY_AUDIT_RE =
  /\b(channel health|status report|chat going|chat history|leaks?|emoji|non-?face|quality officer|wiring|malformed|mention-?reply|agents? not respond)/i;

/** Strip path-like tokens so specialty inference isn't poisoned by folder names. */
function stripPaths(text: string): string {
  return text
    .replace(/["'`][^"'`]+["'`]/g, ' ')
    .replace(/\b[A-Za-z]:[\\/][^\s]+/g, ' ')
    .replace(/\/(?:Users|home|coding)[^\s]*/g, ' ');
}

/** Strip quality-audit phrasing so leftover text can still map to a specialty. */
function stripQualityPhrases(text: string): string {
  return text
    .replace(QUALITY_AUDIT_RE, ' ')
    .replace(/\b(any|also|and|plus|then|please|give me|report on)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function wantsQualityAudit(text: string): boolean {
  return QUALITY_AUDIT_RE.test(text) || inferSpecialty(stripPaths(text)) === 'quality';
}

/**
 * Parse every distinct request Matthew packed into one founder message.
 */
export function parseFounderIntents(text: string, opts: { forceTask?: boolean } = {}): FounderIntents {
  const workMode = inferWorkModeIntent(text);
  const workspace = inferWorkspaceIntent(text);
  const qualityAudit = wantsQualityAudit(text);
  const forSpecialty = stripQualityPhrases(stripPaths(text));
  const specialty = inferSpecialty(forSpecialty || text);
  const wantsTask =
    opts.forceTask === true ||
    (specialty !== 'general' && specialty !== 'quality') ||
    /\b(please|need|can you|could you|assign|do|fix|build|make|write|implement|create)\b/i.test(forSpecialty);

  return { workMode, workspace, qualityAudit, specialty, wantsTask };
}

/** True when the message still has work/mode/audit beyond a pure workspace lock/clear. */
export function hasWorkBeyondWorkspace(intents: FounderIntents): boolean {
  return (
    intents.qualityAudit ||
    intents.wantsTask ||
    intents.workMode.action === 'dodat' ||
    intents.workMode.action === 'repo' ||
    intents.specialty !== 'general'
  );
}
