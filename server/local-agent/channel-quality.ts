/**
 * Chief Quality Officer — channel transcript audits for LLM wiring problems.
 * Reports structured findings to Chief of Staff (never posts raw trait dumps).
 */
import {
  looksLikeBanterTraitLeak,
  looksLikeMetaChatBanter,
} from './ambient-banter.ts';
import { isFaceEmote, sanitizeFaceEmote } from './face-emotes.ts';
import { QUALITY_OFFICER_ID as POOL_QUALITY_ID, QUALITY_OFFICER_NAME as POOL_QUALITY_NAME } from './pool.ts';

export const QUALITY_OFFICER_ID = POOL_QUALITY_ID;
export const QUALITY_OFFICER_NAME = POOL_QUALITY_NAME;

/** Minimal message shape — avoids circular import with office-chat. */
export interface QualityMessage {
  id: string;
  fromId: string;
  text: string;
  emote?: string;
  face: string;
  kind: string;
  tags: string[];
}

export type QualityFindingKind =
  | 'trait_leak'
  | 'prompt_echo'
  | 'non_face_emote'
  | 'malformed'
  | 'tool_dump'
  | 'mention_no_reply'
  | 'whisper_format'
  | 'meta_chat';

export interface QualityFinding {
  kind: QualityFindingKind;
  severity: 'low' | 'medium' | 'high';
  messageId?: string;
  fromId?: string;
  detail: string;
  /** Suggested CoS route target (specialty or role id). */
  routeTo: 'cmo' | 'cio' | 'chro' | 'cto' | 'cos' | 'founder';
}

export interface ChannelQualityReport {
  ts: number;
  healthScore: number;
  sampleSize: number;
  leakIncidents: number;
  nonFaceEmoteIncidents: number;
  malformedIncidents: number;
  mentionReplyRate: number | null;
  responseLatencyMs: number | null;
  findings: QualityFinding[];
  /** One-line CoS summary (spoken / channel-safe). */
  summary: string;
  /** Escalate to Founder when systemic wiring is broken. */
  escalateToFounder: boolean;
}

const PROMPT_ECHO =
  /\b(system prompt|output contract|voice traits|internal only|never quote|traits?\s*:|personality\s*:|instructions?\s*:)\b/i;

/** Known local-agent tool names — dumps for any of these must never hit company chat. */
const KNOWN_TOOL_NAMES =
  /(?:probe_dodat|list_dir|read_file|write_file|ground_extractions|update_task_board|finish_task|delegate_task)/i;

const TOOL_CALL_KEYS = /"(?:arguments|parameters|args)"\s*:/;
const TOOL_NAME_KEY = /"name"\s*:\s*"[^"]+"/;
/** Loose object shape: {"name":"…","arguments":…} (or parameters/args). */
const TOOL_CALL_OBJECT_SHAPE =
  /\{\s*"name"\s*:\s*"[a-z0-9_]+"\s*,\s*"(?:arguments|parameters|args)"\s*:/i;
/** OpenAI-ish nested: {"function":{"name":"…","arguments":…}} */
const NESTED_FUNCTION_SHAPE =
  /\{\s*"function"\s*:\s*\{\s*"name"\s*:\s*"[a-z0-9_]+"\s*,\s*"(?:arguments|parameters|args)"\s*:/i;

function stripFenceAndJsonLabel(raw: string): string {
  let s = raw.trim();
  const fence = /^```(?:json|tool|tools?)?\s*\r?\n?([\s\S]*?)```\s*$/i.exec(s);
  if (fence) s = fence[1].trim();
  // Models sometimes emit `json { ... }` without fences.
  s = s.replace(/^json\s+/i, '').trim();
  return s;
}

function objectLooksLikeToolCall(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) return obj.some((item) => objectLooksLikeToolCall(item));
  const rec = obj as Record<string, unknown>;
  if (typeof rec.name === 'string' && (rec.arguments != null || rec.parameters != null || rec.args != null)) {
    return true;
  }
  const fn = rec.function;
  if (fn && typeof fn === 'object' && !Array.isArray(fn)) {
    const f = fn as Record<string, unknown>;
    if (typeof f.name === 'string' && (f.arguments != null || f.parameters != null || f.args != null)) {
      return true;
    }
  }
  return false;
}

/**
 * True when text is (or is dominated by) a raw tool-call stub meant for the
 * tool runner — e.g. `{"name":"probe_dodat","arguments":{…}}` or a fenced
 * ```json tool block — not a human-readable channel line.
 */
export function looksLikeRawToolCallDump(text: string): boolean {
  const raw = text.trim();
  if (!raw) return false;

  // Whole message is a single fenced tool/json stub.
  const wholeFence = /^```(?:json|tool|tools?)?\s*\r?\n?([\s\S]*?)```\s*$/i.exec(raw);
  if (wholeFence) {
    const body = wholeFence[1].trim().replace(/^json\s+/i, '');
    if (looksLikeToolCallPayload(body)) return true;
  }

  // Embedded fence whose body is a tool call (rest of line may be empty/noise).
  const embedded = /```(?:json|tool|tools?)?\s*\r?\n?([\s\S]*?)```/i.exec(raw);
  if (embedded && looksLikeToolCallPayload(embedded[1].trim().replace(/^json\s+/i, ''))) {
    // If almost everything is the fence, treat as dump; if there's a real prose
    // lead-in longer than the fence, leave for other gates.
    const withoutFence = raw.replace(embedded[0], '').trim();
    if (withoutFence.length < 24) return true;
  }

  return looksLikeToolCallPayload(stripFenceAndJsonLabel(raw));
}

function looksLikeToolCallPayload(payload: string): boolean {
  const s = payload.trim();
  if (!s) return false;

  // Prefer parse when the payload is (mostly) JSON.
  const jsonCandidate = s.startsWith('{') || s.startsWith('[') ? s : null;
  if (jsonCandidate) {
    try {
      if (objectLooksLikeToolCall(JSON.parse(jsonCandidate))) return true;
    } catch {
      // fall through to shape heuristics
    }
  }

  if (TOOL_CALL_OBJECT_SHAPE.test(s) || NESTED_FUNCTION_SHAPE.test(s)) return true;

  // Known tool name + name/arguments keys (covers truncated JSON).
  if (KNOWN_TOOL_NAMES.test(s) && TOOL_NAME_KEY.test(s) && TOOL_CALL_KEYS.test(s)) return true;

  return false;
}

/**
 * Real-time spot-check on a single message (before or as it posts).
 * Returns findings; empty = clean.
 */
export function spotCheckMessage(m: QualityMessage): QualityFinding[] {
  const out: QualityFinding[] = [];
  if (m.kind === 'system') return out;

  if (looksLikeRawToolCallDump(m.text)) {
    out.push({
      kind: 'tool_dump',
      severity: 'high',
      messageId: m.id,
      fromId: m.fromId,
      detail: 'Spoken line looks like a raw tool-call JSON dump.',
      routeTo: 'cos',
    });
  }
  if (looksLikeBanterTraitLeak(m.text) || PROMPT_ECHO.test(m.text)) {
    out.push({
      kind: looksLikeBanterTraitLeak(m.text) ? 'trait_leak' : 'prompt_echo',
      severity: 'high',
      messageId: m.id,
      fromId: m.fromId,
      detail: `Spoken line looks like prompt/trait scaffolding: "${m.text.slice(0, 120)}"`,
      routeTo: 'founder',
    });
  }
  if (looksLikeMetaChatBanter(m.text)) {
    out.push({
      kind: 'meta_chat',
      severity: 'medium',
      messageId: m.id,
      fromId: m.fromId,
      detail: 'Line is meta about the channel UI.',
      routeTo: 'cmo',
    });
  }
  if (m.emote && !isFaceEmote(m.emote)) {
    out.push({
      kind: 'non_face_emote',
      severity: 'medium',
      messageId: m.id,
      fromId: m.fromId,
      detail: `Non-face emote "${m.emote}" (would sanitize to ${sanitizeFaceEmote(m.emote)}).`,
      routeTo: 'cmo',
    });
  }
  if (m.face && !isFaceEmote(m.face)) {
    out.push({
      kind: 'non_face_emote',
      severity: 'low',
      messageId: m.id,
      fromId: m.fromId,
      detail: `Non-face role face "${m.face}".`,
      routeTo: 'cmo',
    });
  }
  if (!m.text.trim() || m.text.trim().length < 2) {
    out.push({
      kind: 'malformed',
      severity: 'medium',
      messageId: m.id,
      fromId: m.fromId,
      detail: 'Empty or near-empty channel message.',
      routeTo: 'cos',
    });
  }
  return out;
}

export interface WhisperSample {
  fromId: string;
  toId: string;
  text: string;
  mode?: string;
}

/**
 * Periodic transcript review → structured CoS report.
 */
export function reviewChannelTranscript(
  messages: readonly QualityMessage[],
  opts: {
    now?: number;
    whispers?: readonly WhisperSample[];
    /** Mention events vs replies in the window (null = unknown). */
    mentionStats?: { mentions: number; replies: number } | null;
    /** Rolling average response latency ms (null = unknown). */
    responseLatencyMs?: number | null;
  } = {},
): ChannelQualityReport {
  const now = opts.now ?? Date.now();
  const sample = messages.filter((m) => m.kind !== 'system').slice(-80);
  const findings: QualityFinding[] = [];

  for (const m of sample) {
    findings.push(...spotCheckMessage(m));
  }

  for (const w of opts.whispers ?? []) {
    if (!w.text?.trim() || !w.fromId || !w.toId) {
      findings.push({
        kind: 'whisper_format',
        severity: 'medium',
        detail: 'Whisper missing from/to/text.',
        routeTo: 'cio',
      });
    }
    if (looksLikeBanterTraitLeak(w.text)) {
      findings.push({
        kind: 'trait_leak',
        severity: 'high',
        fromId: w.fromId,
        detail: 'Whisper body looks like a trait/prompt leak.',
        routeTo: 'founder',
      });
    }
  }

  // Mention replies: look for mention-reply tags vs name mentions without reply nearby
  let mentionReplyRate: number | null = opts.mentionStats
    ? opts.mentionStats.mentions === 0
      ? 1
      : opts.mentionStats.replies / opts.mentionStats.mentions
    : null;
  if (mentionReplyRate === null) {
    const mentionSources = sample.filter((m) => !m.tags.includes('mention-reply') && m.kind === 'say');
    const replies = sample.filter((m) => m.tags.includes('mention-reply'));
    // Soft heuristic — not a hard miss if rate is low
    if (mentionSources.length >= 3) {
      mentionReplyRate = Math.min(1, replies.length / Math.max(1, Math.floor(mentionSources.length / 3)));
      if (mentionReplyRate < 0.15) {
        findings.push({
          kind: 'mention_no_reply',
          severity: 'low',
          detail: `Mention-reply rate looks low (${(mentionReplyRate * 100).toFixed(0)}% heuristic).`,
          routeTo: 'chro',
        });
      }
    }
  }

  const leakIncidents = findings.filter((f) => f.kind === 'trait_leak' || f.kind === 'prompt_echo').length;
  const nonFaceEmoteIncidents = findings.filter((f) => f.kind === 'non_face_emote').length;
  const malformedIncidents = findings.filter((f) => f.kind === 'malformed').length;
  const high = findings.filter((f) => f.severity === 'high').length;
  const med = findings.filter((f) => f.severity === 'medium').length;

  let healthScore = 100;
  healthScore -= high * 18;
  healthScore -= med * 8;
  healthScore -= findings.filter((f) => f.severity === 'low').length * 3;
  healthScore = Math.max(0, Math.min(100, healthScore));

  const escalateToFounder =
    leakIncidents >= 2 || high >= 3 || findings.some((f) => f.routeTo === 'founder' && f.severity === 'high');

  const summary =
    healthScore >= 85
      ? `Channel health ${healthScore}/100 — clean so far.`
      : escalateToFounder
        ? `Channel health ${healthScore}/100 — systemic wiring issues; Founder escalate recommended.`
        : `Channel health ${healthScore}/100 — ${leakIncidents} leak(s), ${nonFaceEmoteIncidents} emote issue(s); routing fixes.`;

  return {
    ts: now,
    healthScore,
    sampleSize: sample.length,
    leakIncidents,
    nonFaceEmoteIncidents,
    malformedIncidents,
    mentionReplyRate,
    responseLatencyMs: opts.responseLatencyMs ?? null,
    findings: findings.slice(0, 40),
    summary,
    escalateToFounder,
  };
}

/** Visible company-channel report from Chief Quality Officer (structured, speakable). */
export function formatQualityReportForCos(report: ChannelQualityReport): string {
  const mention =
    report.mentionReplyRate != null ? `${Math.round(report.mentionReplyRate * 100)}%` : 'n/a';
  const latency = report.responseLatencyMs != null ? `${Math.round(report.responseLatencyMs)}ms` : 'n/a';
  return [
    `Channel health score: ${report.healthScore}/100.`,
    `Leak incidents: ${report.leakIncidents}.`,
    `Non-face emoji incidents: ${report.nonFaceEmoteIncidents}.`,
    `Malformed messages: ${report.malformedIncidents}.`,
    `Mention-reply rate: ${mention}.`,
    `Response latency: ${latency}.`,
    `Sample size: ${report.sampleSize}.`,
    report.escalateToFounder ? 'Recommend Founder escalate for systemic wiring.' : 'No Founder escalate on this pass.',
  ].join(' ');
}

/** Map report findings to CoS routing actions. */
export function cosRoutesFromReport(report: ChannelQualityReport): Array<{ to: QualityFinding['routeTo']; reason: string }> {
  const routes: Array<{ to: QualityFinding['routeTo']; reason: string }> = [];
  const seen = new Set<string>();
  for (const f of report.findings) {
    const key = `${f.routeTo}:${f.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    routes.push({ to: f.routeTo, reason: f.detail.slice(0, 160) });
  }
  if (report.escalateToFounder && !routes.some((r) => r.to === 'founder')) {
    routes.push({ to: 'founder', reason: 'Systemic channel wiring — health score depressed.' });
  }
  return routes;
}
