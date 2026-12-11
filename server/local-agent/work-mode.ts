/**
 * Infer office work mode from plain Founder chat (no slash commands).
 * Chief of Staff uses this alongside workspace intent.
 *
 * - doodat: live-website work on https://doodat.ai (no local workspace path)
 * - repo: local-folder work (chalkboard shows path when locked)
 */
export type WorkMode = 'repo' | 'doodat';

export type WorkModeIntent =
  | { action: 'doodat' }
  | { action: 'repo' }
  | { action: 'none' };

const DOODAT_RE =
  /\b(doodat\.ai|doodat\s+mode|live\s+(site|website)|switch(?:ing)?\s+to\s+doodat|work(?:ing)?\s+on\s+doodat)\b/i;

const REPO_RE =
  /\b((back\s+to\s+)?(local|repo)\s+(mode|work|folder)?|leave\s+doodat|exit\s+doodat|doodat\s+off|stop\s+doodat)\b/i;

export function inferWorkModeIntent(text: string): WorkModeIntent {
  const t = text.trim();
  if (!t) return { action: 'none' };
  // Explicit doodat before generic "repo" so "doodat.ai repo" still flips to doodat.
  if (DOODAT_RE.test(t)) return { action: 'doodat' };
  if (REPO_RE.test(t)) return { action: 'repo' };
  return { action: 'none' };
}

export const DOODAT_SITE_URL = 'https://doodat.ai';
