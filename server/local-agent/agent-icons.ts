/**
 * Stable identity icons per agent — geometric / symbolic, never face emojis.
 * Face emojis are reserved for per-message mood (`emote` field) only.
 */

export const AGENT_ICONS: Record<string, string> = {
  matthew: '◆',
  'pool-ceo': '◆',
  'pool-cos': '◈',
  'pool-cfo': '▣',
  'pool-coo': '⬡',
  'pool-cto': '⌬',
  'pool-cio': '◫',
  'pool-cmo': '✶',
  'pool-chro': '✿',
  'pool-ethics': '⚖',
  'pool-sentinel': '◎',
  'pool-quality': '◇',
  'pool-coder': '⌁',
  'pool-watcher': '◉',
  'pool-reviewer': '⊞',
  'cos-standby-0': '◦',
  'cos-standby-1': '◦',
  'cos-standby-2': '◦',
  system: '·',
};

export const DEFAULT_AGENT_ICON = '◇';

export function agentIconFor(id: string | null | undefined): string {
  if (!id) return DEFAULT_AGENT_ICON;
  return AGENT_ICONS[id] ?? DEFAULT_AGENT_ICON;
}

export function isAgentIcon(glyph: string | null | undefined): boolean {
  if (!glyph) return false;
  return Object.values(AGENT_ICONS).includes(glyph);
}
