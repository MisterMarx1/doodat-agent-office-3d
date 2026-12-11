/**
 * Infer office work mode from plain Founder chat (no slash commands).
 * Chief of Staff uses this alongside workspace intent.
 *
 * - dodat: live-website work on https://dodat.ai (no local workspace path)
 * - repo: local-folder work (chalkboard shows path when locked)
 * Brand spelling in UI is **dodat** (single O); regex still accepts legacy "dodat".
 *
 * While `workMode === 'dodat'`, `DodatPatrolScheduler` (see `dodat-patrol.ts`)
 * auto-probes the live site on a per-role staggered schedule — no user task needed.
 */
export type WorkMode = 'repo' | 'dodat';

export type WorkModeIntent =
  | { action: 'dodat' }
  | { action: 'repo' }
  | { action: 'none' };

const DODAT_RE =
  /\b(do+dat\.ai|do+dat\s+mode|live\s+(site|website)|switch(?:ing)?\s+to\s+do+dat|work(?:ing)?\s+on\s+do+dat)\b/i;

const REPO_RE =
  /\b((back\s+to\s+)?(local|repo)\s+(mode|work|folder)?|leave\s+do+dat|exit\s+do+dat|do+dat\s+off|stop\s+do+dat)\b/i;

export function inferWorkModeIntent(text: string): WorkModeIntent {
  const t = text.trim();
  if (!t) return { action: 'none' };
  // Explicit dodat/dodat before generic "repo" so "dodat.ai repo" still flips to live mode.
  if (DODAT_RE.test(t)) return { action: 'dodat' };
  if (REPO_RE.test(t)) return { action: 'repo' };
  return { action: 'none' };
}

export const DODAT_SITE_URL = 'https://dodat.ai';

/** True when automatic role patrols should run (live-site mode only). */
export function dodatPatrolEnabled(mode: WorkMode): boolean {
  return mode === 'dodat';
}
