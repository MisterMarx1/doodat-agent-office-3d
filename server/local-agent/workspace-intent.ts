/**
 * Infer workspace intent from plain Founder chat (no slash commands).
 * Chief of Staff uses this while triaging: set path, clear to empty default, or leave alone.
 */
export type WorkspaceIntent =
  | { action: 'set'; path: string }
  | { action: 'clear' }
  | { action: 'none' };

const CLEAR_RE =
  /\b((clear|unset|remove|drop)\s+(the\s+)?workspace|no\s+workspace|without\s+(a\s+)?workspace|stop\s+using\s+(a\s+)?(folder|workspace|path|directory)|fall\s*back\s+to\s+(the\s+)?default)\b/i;

const SET_RE =
  /\b(work(?:ing)?\s+(?:in|on|from)|point(?:ing)?\s+(?:at|to)|use\s+(?:this\s+)?(?:folder|repo|path|directory)|workspace\s*(?:is|=|:)|set\s+(?:the\s+)?workspace|we(?:'re| are)\s+(?:in|using)|switch(?:ing)?\s+(?:the\s+)?(?:crew\s+)?to|lock\s+(?:us|the\s+crew)\s+(?:to|on)|lock\s+(?=[A-Za-z]:[\\/]|\/(?:Users|home|coding|var|tmp|opt|mnt|Workspace|projects)))\b/i;

/** Pull a filesystem-looking path from plain text (quoted, Windows, or common Unix roots). */
export function extractPathCandidate(text: string): string | null {
  const quoted = /["'`]([^"'`]{2,500})["'`]/.exec(text);
  if (quoted) return cleanPath(quoted[1]);

  const win = /\b([A-Za-z]:[\\/][^\s"'`,;]+)/.exec(text);
  if (win) return cleanPath(win[1]);

  const unix = /(?:^|\s)(\/(?:Users|home|coding|var|tmp|opt|mnt|Workspace|projects)[^\s"'`,;]*)/.exec(text);
  if (unix) return cleanPath(unix[1]);

  return null;
}

function cleanPath(raw: string): string {
  return raw.trim().replace(/[.,;:!?]+$/g, '').replace(/\//g, (m, i, s) => {
    // Keep forward slashes; normalize only trailing junk already stripped.
    void i;
    void s;
    return m;
  });
}

/**
 * CoS triage helper: decide whether Matthew is asking to change / clear / leave the workspace.
 * Requires an explicit path to set; clear phrases need no path.
 */
export function inferWorkspaceIntent(text: string): WorkspaceIntent {
  const t = text.trim();
  if (!t) return { action: 'none' };

  if (CLEAR_RE.test(t)) return { action: 'clear' };

  const path = extractPathCandidate(t);
  if (!path) return { action: 'none' };

  // Path + set language, or a bare path wrapped in workspace/folder wording nearby.
  if (SET_RE.test(t)) return { action: 'set', path };

  if (/\b(folder|repo|workspace|directory|path)\b/i.test(t) && /^[A-Za-z]:[\\/]|^\/(?:Users|home|coding)/.test(path)) {
    return { action: 'set', path };
  }

  return { action: 'none' };
}
