import { describe, expect, it } from 'vitest';
import type { IncomingMessage } from 'node:http';
import {
  canBootstrapLocalAgentSession,
  gateLocalAgentMutatingToken,
  isLoopbackRemoteAddress,
  LOCAL_AGENT_SESSION_COOKIE,
  localAgentSessionCookie,
  readCookie,
  readLocalAgentToken,
} from '../server/core/local-agent-auth.ts';
import { TOKEN_HEADER } from '../shared/protocol.ts';

function fakeReq(
  headers: Record<string, string | string[] | undefined>,
  remoteAddress?: string,
): IncomingMessage {
  return {
    headers,
    socket: { remoteAddress },
  } as IncomingMessage;
}

describe('local-agent mutating auth helpers', () => {
  const token = 'a'.repeat(48);

  it('gates missing / wrong / matching tokens like ingest', () => {
    expect(gateLocalAgentMutatingToken(undefined, token)).toEqual({
      ok: false,
      status: 401,
      error: 'unauthorized',
    });
    expect(gateLocalAgentMutatingToken('', token)).toEqual({
      ok: false,
      status: 401,
      error: 'unauthorized',
    });
    expect(gateLocalAgentMutatingToken('b'.repeat(48), token)).toEqual({
      ok: false,
      status: 403,
      error: 'forbidden',
    });
    expect(gateLocalAgentMutatingToken(token, token)).toEqual({ ok: true });
  });

  it('prefers TOKEN_HEADER over session cookie', () => {
    const req = fakeReq({
      [TOKEN_HEADER]: token,
      cookie: `${LOCAL_AGENT_SESSION_COOKIE}=wrong`,
    });
    expect(readLocalAgentToken(req)).toBe(token);
  });

  it('falls back to session cookie when header is absent', () => {
    const req = fakeReq({
      cookie: `other=1; ${LOCAL_AGENT_SESSION_COOKIE}=${encodeURIComponent(token)}; x=y`,
    });
    expect(readLocalAgentToken(req)).toBe(token);
    expect(readCookie(req, LOCAL_AGENT_SESSION_COOKIE)).toBe(token);
  });

  it('recognizes loopback remote addresses (incl. IPv4-mapped)', () => {
    for (const a of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1', '::FFFF:127.0.0.1']) {
      expect(isLoopbackRemoteAddress(a), a).toBe(true);
    }
    for (const a of [undefined, null, '', '8.8.8.8', '192.168.1.1', '::2', '10.0.0.1', '::ffff:10.0.0.1']) {
      expect(isLoopbackRemoteAddress(a as string | null | undefined), String(a)).toBe(false);
    }
  });

  it('only bootstraps sessions for loopback TCP peers', () => {
    expect(canBootstrapLocalAgentSession(fakeReq({}, '127.0.0.1'))).toBe(true);
    expect(canBootstrapLocalAgentSession(fakeReq({}, '::1'))).toBe(true);
    expect(canBootstrapLocalAgentSession(fakeReq({}, '::ffff:127.0.0.1'))).toBe(true);
    expect(canBootstrapLocalAgentSession(fakeReq({}, '203.0.113.9'))).toBe(false);
    expect(canBootstrapLocalAgentSession(fakeReq({}))).toBe(false);
    expect(localAgentSessionCookie(token)).toContain(`${LOCAL_AGENT_SESSION_COOKIE}=`);
    expect(localAgentSessionCookie(token)).toContain('HttpOnly');
    expect(localAgentSessionCookie(token)).toContain('SameSite=Strict');
  });
});
