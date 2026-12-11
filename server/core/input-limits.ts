/**
 * Boundary input limits for local-agent HTTP bodies (OWASP: cap size / nesting).
 * Body byte cap remains MAX_BODY_BYTES in app.ts; these are semantic field caps.
 */

export const LOCAL_AGENT_TEXT_MAX_CHARS = 8_000;
export const LOCAL_AGENT_WHISPER_MAX_CHARS = 2_000;
export const LOCAL_AGENT_PATH_MAX_CHARS = 512;

export function clampAgentText(raw: unknown, max = LOCAL_AGENT_TEXT_MAX_CHARS): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if (!t) return null;
  return t.length > max ? t.slice(0, max) : t;
}

export function isSafeWorkspacePathHint(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const t = raw.trim();
  if (!t || t.length > LOCAL_AGENT_PATH_MAX_CHARS) return false;
  if (t.includes('\0')) return false;
  return true;
}
