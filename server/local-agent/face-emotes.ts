/**
 * Face-only emote palette + sanitizers (shared by channel, bubbles, quality officer).
 * No objects, animals, symbols, or gestures.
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
export const NEUTRAL_FACE_EMOTE = '🙂';

export function isFaceEmote(emote: string | null | undefined): boolean {
  return typeof emote === 'string' && FACE_EMOTE_SET.has(emote);
}

export function sanitizeFaceEmote(raw: string | null | undefined): string {
  if (!raw) return NEUTRAL_FACE_EMOTE;
  const trimmed = raw.trim();
  if (isFaceEmote(trimmed)) return trimmed;
  for (const face of SPEAK_EMOTES) {
    if (trimmed.includes(face)) return face;
  }
  return NEUTRAL_FACE_EMOTE;
}

export function stripNonFaceEmoji(text: string): string {
  const facesFound: string[] = [];
  for (const face of SPEAK_EMOTES) {
    if (text.includes(face)) facesFound.push(face);
  }
  let out = text.replace(/\p{Extended_Pictographic}/gu, '');
  out = out.replace(/[\u200D\uFE0F]/g, '');
  if (facesFound.length) {
    const keep = facesFound[0]!;
    if (!out.includes(keep)) out = `${keep} ${out}`.trim();
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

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
  return sanitizeFaceEmote(pickFrom[Math.floor(Math.random() * pickFrom.length)]!);
}

/**
 * @deprecated Identity markers moved to `agent-icons.ts` (AGENT_ICONS).
 * Kept as a re-export so older imports resolve; values are role icons, not faces.
 */
export { AGENT_ICONS as AGENT_FACES, agentIconFor, DEFAULT_AGENT_ICON } from './agent-icons.ts';
