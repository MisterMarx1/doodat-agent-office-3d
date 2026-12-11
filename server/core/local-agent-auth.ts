/**
 * Auth for mutating `/api/local-agent/*` routes.
 *
 * Same token as ingest (`x-agent-office-token` / config.json). Non-browser
 * clients (no Origin — hooks, Grok Build, scripts) must send the header.
 *
 * Loopback SPA UX: `POST /api/local-agent/session` (loopback clients only)
 * issues an HttpOnly session cookie so browser POSTs work without rewriting
 * every fetch. Status GET never sets the cookie. Cookie is never issued to
 * non-loopback remotes (even with --allow-remote).
 */
import type { IncomingMessage } from 'node:http';
import { TOKEN_HEADER } from '../../shared/protocol.ts';
import { headerValue, tokensEqual } from './security.ts';

/** Cookie that mirrors the ingest token for same-origin SPA POSTs. */
export const LOCAL_AGENT_SESSION_COOKIE = 'agent_office_token';

/** Read a single cookie value (first match). */
export function readCookie(req: IncomingMessage, name: string): string | undefined {
  const raw = headerValue(req.headers.cookie);
  if (!raw) return undefined;
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(trimmed.slice(eq + 1).trim());
    } catch {
      return trimmed.slice(eq + 1).trim();
    }
  }
  return undefined;
}

/**
 * Token from `x-agent-office-token` header, else session cookie.
 * Empty string is treated as missing.
 */
export function readLocalAgentToken(req: IncomingMessage): string | undefined {
  const header = headerValue(req.headers[TOKEN_HEADER])?.trim();
  if (header) return header;
  const cookie = readCookie(req, LOCAL_AGENT_SESSION_COOKIE)?.trim();
  if (cookie) return cookie;
  return undefined;
}

/** `Set-Cookie` value for the loopback SPA session (HttpOnly, SameSite=Strict). */
export function localAgentSessionCookie(token: string): string {
  // No Secure: service is http://127.0.0.1 by default.
  return `${LOCAL_AGENT_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; SameSite=Strict; HttpOnly`;
}

/**
 * True for IPv4/IPv6 loopback (incl. IPv4-mapped `::ffff:127.0.0.1`).
 * Used to gate session bootstrap — never trust Host/Origin alone.
 */
export function isLoopbackRemoteAddress(addr: string | undefined | null): boolean {
  if (typeof addr !== 'string') return false;
  let a = addr.trim().toLowerCase();
  if (!a) return false;
  if (a.startsWith('::ffff:')) a = a.slice('::ffff:'.length);
  if (a === '::1') return true;
  return /^127(\.\d{1,3}){3}$/.test(a);
}

/** Session handshake is allowed only for TCP peers on loopback. */
export function canBootstrapLocalAgentSession(req: IncomingMessage): boolean {
  return isLoopbackRemoteAddress(req.socket?.remoteAddress);
}

export type TokenGateResult = { ok: true } | { ok: false; status: 401 | 403; error: 'unauthorized' | 'forbidden' };

/** Same rules as ingest: missing → 401, mismatch → 403. */
export function gateLocalAgentMutatingToken(provided: string | undefined, expected: string): TokenGateResult {
  if (provided === undefined || provided === '') {
    return { ok: false, status: 401, error: 'unauthorized' };
  }
  if (!tokensEqual(provided, expected)) {
    return { ok: false, status: 403, error: 'forbidden' };
  }
  return { ok: true };
}
