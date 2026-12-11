/**
 * Agent Office 3D local service: node:http + ws, no framework.
 *
 *   GET  /api/health             liveness + metadata
 *   GET  /api/state              current OfficeSnapshot
 *   POST /api/events/:provider   ingest (token + JSON envelope -> adapter -> engine)
 *   GET  /api/local-agent/*      Origin-only on loopback (SPA UX); no session cookie
 *   POST /api/local-agent/session  loopback-only handshake → HttpOnly session cookie
 *   POST /api/local-agent/*      mutating: same TOKEN_HEADER as ingest (or session cookie)
 *   WS   /ws                     hello snapshot, then live engine changes
 *   *                            static UI from staticDir with SPA fallback
 *
 * Local-first and hardened: loopback bind by default, Host/Origin checks,
 * constant-time token check, bounded bodies, rate limit, no CORS, strict
 * security headers. Request bodies are never logged or echoed.
 * `matthewPermission` on founder-message is an extra intent flag, not the sole gate.
 */
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { OfficeEngine, type EngineOptions } from '../shared/engine.ts';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  PROTOCOL_VERSION,
  TOKEN_HEADER,
  type NormalizedEvent,
  type ProviderId,
} from '../shared/protocol.ts';
import { getAdapter, listProviders } from './adapters/index.ts';
import type { ProviderAdapter } from './adapters/types.ts';
import { readBody } from './core/body.ts';
import {
  canBootstrapLocalAgentSession,
  gateLocalAgentMutatingToken,
  localAgentSessionCookie,
  readLocalAgentToken,
} from './core/local-agent-auth.ts';
import { loadRepoEnv } from './core/load-env.ts';
import { createLogger, type Logger } from './core/log.ts';
import { FixedWindowLimiter } from './core/rate-limit.ts';
import { resolveRepoRoot } from './core/repo-root.ts';
import {
  applySecurityHeaders,
  headerValue,
  isAllowedHost,
  isAllowedOrigin,
  isLoopbackBindHost,
  normalizeAllowedHost,
  tokensEqual,
  urlHost,
} from './core/security.ts';
import { createStaticHandler } from './core/static.ts';
import { createWsHub, rejectUpgrade } from './core/ws-hub.ts';
import {
  agentsWithRecent,
  badgeCounts,
  queryAgentEvents,
  type AgentEventType,
} from './local-agent/agent-event-store.ts';
import { LocalAgentRunner } from './local-agent/runner.ts';
import { SERVER_NAME, SERVER_VERSION } from './version.ts';

loadRepoEnv();

/** Dev hot chunk next to the bundled server (dist-server/local-agent-hot.mjs). */
function agentHotModuleUrl(): string {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  return pathToFileURL(path.join(dir, 'local-agent-hot.mjs')).href;
}

export const MAX_BODY_BYTES = 64 * 1024;
/** Ingest flood cap (hooks). */
export const RATE_LIMIT = { limit: 1000, windowMs: 10_000 } as const;
/** Local-agent status/chat/session — tighter than ingest (SPA polls + chat). */
export const LOCAL_AGENT_RATE_LIMIT = { limit: 120, windowMs: 10_000 } as const;
/** Session handshake — stricter (credential issuance). */
export const SESSION_BOOTSTRAP_RATE_LIMIT = { limit: 20, windowMs: 60_000 } as const;
/** Upper bound of events accepted from a single request (adapters normally emit 1). */
const MAX_EVENTS_PER_REQUEST = 100;
const PROVIDER_SEGMENT = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface StartServerOptions {
  port?: number;
  host?: string;
  token: string;
  /** Directory with the built UI. Default: <repo>/dist. `null` disables static serving (API only). */
  staticDir?: string | null;
  quiet?: boolean;
  verbose?: boolean;
  /**
   * Allow binding to non-loopback interfaces. The Host check stays on: loopback names,
   * IP literals and `allowedHosts` are accepted; other DNS names are rejected (DNS rebinding).
   */
  allowRemote?: boolean;
  /** Extra Host names accepted with allowRemote (--allowed-host). */
  allowedHosts?: string[];
  /** `npm run dev`: also trust the Vite dev server origin/host on port 5173. Off for `npm start`. */
  devMode?: boolean;
  /** Extra adapters (override/augment the built-in registry; used by tests and future plugins). */
  adapters?: ProviderAdapter[];
  /** Engine tuning (tests). */
  engineOptions?: Partial<EngineOptions>;
  /** Ingest rate limit. Default 1000 requests / 10 s. */
  rateLimit?: { limit: number; windowMs: number };
  /** Engine tick interval in ms. Default 1000. */
  tickMs?: number;
  logger?: Logger;
  /**
   * Optional fallback sandbox for the live Ollama agent.
   * Default is none (null). Prefer locking a path via office chat (Chief of Staff);
   * AGENT_OFFICE_WORKSPACE / this option seed the initial lock when set.
   */
  agentWorkspace?: string | null;
}

export interface RunningServer {
  port: number;
  host: string;
  url: string;
  close(): Promise<void>;
  engine: OfficeEngine;
  localAgent: LocalAgentRunner;
}

/** <repo>/dist (bundle-stable via resolveRepoRoot). */
export function defaultStaticDir(): string {
  return path.join(resolveRepoRoot(), 'dist');
}

/**
 * Initial workspace lock: startServer option → AGENT_OFFICE_WORKSPACE → none.
 * No default folder; Chief of Staff can lock a path later from plain office chat.
 */
export function resolveInitialWorkspace(option?: string | null): string | null {
  const fromOpt = typeof option === 'string' ? option.trim() : '';
  if (fromOpt) return path.resolve(fromOpt);
  const fromEnv = process.env.AGENT_OFFICE_WORKSPACE?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return null;
}

type ErrorCode =
  | 'bad_request'
  | 'forbidden_host'
  | 'forbidden_origin'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'method_not_allowed'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'invalid_json'
  | 'invalid_payload'
  | 'rate_limited'
  | 'internal_error';

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const data = JSON.stringify(body);
  res.statusCode = status;
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(data)));
  res.end(data);
}

function sendError(res: ServerResponse, status: number, error: ErrorCode, headers: Record<string, string> = {}): void {
  sendJson(res, status, { error }, headers);
}

function isJsonContentType(value: string | undefined): boolean {
  if (!value) return false;
  return value.split(';')[0].trim().toLowerCase() === 'application/json';
}

export async function startServer(opts: StartServerOptions): Promise<RunningServer> {
  if (typeof opts.token !== 'string' || opts.token.length < 16) {
    throw new Error('startServer: a token of at least 16 characters is required.');
  }
  const host = (opts.host ?? DEFAULT_HOST).trim() || DEFAULT_HOST;
  const allowRemote = Boolean(opts.allowRemote);
  const devMode = Boolean(opts.devMode);
  const allowedHosts = (opts.allowedHosts ?? [])
    .map((h) => normalizeAllowedHost(h))
    .filter((h): h is string => h !== null);
  const hostCheck = { allowRemote, allowedHosts, devMode };
  if (!allowRemote && !isLoopbackBindHost(host)) {
    throw new Error(
      `Refusing to listen on "${host}": Agent Office 3D only binds to loopback (127.0.0.1) by default. ` +
        'Pass --allow-remote if you really want to expose it on your network.',
    );
  }
  const requestedPort = opts.port ?? DEFAULT_PORT;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new Error(`Invalid port: ${String(opts.port)}`);
  }

  const logger = opts.logger ?? createLogger({ quiet: opts.quiet, verbose: opts.verbose });
  const token = opts.token;
  const engine = new OfficeEngine(opts.engineOptions);
  const agentWorkspace = resolveInitialWorkspace(opts.agentWorkspace);
  // `let` so --dev hot-reload can swap the runner without dropping HTTP/WS.
  let localAgent = new LocalAgentRunner(engine, agentWorkspace);
  let agentReloadGeneration = 0;
  // agent-events.jsonl must be indexed before chat/patrol/whispers append or query.
  await localAgent.ensureEventStoreLoaded();
  void localAgent.refreshDetect().then((d) => {
    const up = Boolean(d.ok && d.model);
    // Primary CoS cannot triage without a chat model — promote a closet replica until it returns.
    // Standby is behavioral for wrapped triage (`cosStandby.mode: 'protected'` + runProtected).
    localAgent.reportCosSeat(up, up ? undefined : d.error || 'ollama_unavailable');
    if (up) logger.info(`Ollama ready · model ${d.model} @ ${d.baseUrl}`);
    else logger.warn(`Ollama not ready: ${d.error ?? 'unknown'}`);
  });

  /** In-process swap of local-agent (dev only). Preserves workspace/mode; WS stays up. */
  async function reloadLocalAgent(): Promise<{ ok: boolean; error?: string; generation?: number }> {
    if (!devMode) return { ok: false, error: 'not_dev' };
    try {
      const status = await localAgent.status();
      if (status.busy) return { ok: false, error: 'busy' };
      const href = `${agentHotModuleUrl()}?t=${Date.now()}`;
      const mod = (await import(href)) as { LocalAgentRunner: typeof LocalAgentRunner };
      const prev = localAgent;
      const next = new mod.LocalAgentRunner(engine, null);
      const seat = prev.cosSeatSnapshot();
      next.adoptHotReloadState({
        workspaceRoot: prev.getWorkspaceRoot(),
        workMode: prev.getWorkMode(),
        cosSeatOk: seat.ok,
        cosFailReason: seat.reason,
      });
      await next.ensureEventStoreLoaded();
      localAgent = next;
      agentReloadGeneration += 1;
      void next.refreshDetect().then((d) => {
        const up = Boolean(d.ok && d.model);
        next.reportCosSeat(up, up ? undefined : d.error || 'ollama_unavailable');
      });
      logger.info(`local-agent hot-reloaded (generation ${agentReloadGeneration})`);
      return { ok: true, generation: agentReloadGeneration };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`local-agent hot-reload failed: ${msg}`);
      return { ok: false, error: msg };
    }
  }

  const staticHandler = createStaticHandler(opts.staticDir === undefined ? defaultStaticDir() : opts.staticDir);
  const rate = opts.rateLimit ?? RATE_LIMIT;
  const limiter = new FixedWindowLimiter(rate.limit, rate.windowMs);
  const localAgentLimiter = new FixedWindowLimiter(
    LOCAL_AGENT_RATE_LIMIT.limit,
    LOCAL_AGENT_RATE_LIMIT.windowMs,
  );
  const sessionLimiter = new FixedWindowLimiter(
    SESSION_BOOTSTRAP_RATE_LIMIT.limit,
    SESSION_BOOTSTRAP_RATE_LIMIT.windowMs,
  );
  const startedAt = Date.now();

  function takeLocalAgentRate(res: ServerResponse): boolean {
    if (localAgentLimiter.take()) return true;
    sendError(res, 429, 'rate_limited', {
      'Retry-After': String(localAgentLimiter.retryAfterSeconds()),
    });
    return false;
  }

  const extraAdapters = new Map<string, ProviderAdapter>();
  for (const a of opts.adapters ?? []) extraAdapters.set(a.id, a);
  const resolveAdapter = (id: string): ProviderAdapter | undefined => {
    const extra = extraAdapters.get(id);
    if (extra) return extra.implemented ? extra : undefined;
    return getAdapter(id);
  };
  const providers = (): ProviderId[] => {
    const set = new Set<ProviderId>(listProviders());
    for (const a of extraAdapters.values()) if (a.implemented) set.add(a.id);
    return [...set];
  };

  let boundPort = requestedPort;

  /** Mutating `/api/local-agent/*`: TOKEN_HEADER (or SPA session cookie). */
  function requireLocalAgentMutatingAuth(req: IncomingMessage, res: ServerResponse): boolean {
    const gate = gateLocalAgentMutatingToken(readLocalAgentToken(req), token);
    if (gate.ok) return true;
    sendError(res, gate.status, gate.error);
    return false;
  }

  /* ------------------------------- API routes ------------------------------ */

  async function handleIngest(req: IncomingMessage, res: ServerResponse, providerId: string): Promise<void> {
    if (req.method !== 'POST') {
      sendError(res, 405, 'method_not_allowed', { Allow: 'POST' });
      return;
    }
    if (!limiter.take()) {
      sendError(res, 429, 'rate_limited', { 'Retry-After': String(limiter.retryAfterSeconds()) });
      return;
    }
    const provided = headerValue(req.headers[TOKEN_HEADER]);
    if (provided === undefined || provided === '') {
      sendError(res, 401, 'unauthorized');
      return;
    }
    if (!tokensEqual(provided, token)) {
      sendError(res, 403, 'forbidden');
      return;
    }
    const adapter = PROVIDER_SEGMENT.test(providerId) ? resolveAdapter(providerId) : undefined;
    if (!adapter) {
      sendError(res, 404, 'not_found');
      return;
    }
    if (!isJsonContentType(headerValue(req.headers['content-type']))) {
      sendError(res, 415, 'unsupported_media_type');
      return;
    }
    const body = await readBody(req, MAX_BODY_BYTES);
    if (!body.ok) {
      if (body.reason === 'too_large') sendError(res, 413, 'payload_too_large', { Connection: 'close' });
      else res.destroy();
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.body.toString('utf8'));
    } catch {
      sendError(res, 400, 'invalid_json');
      return;
    }
    const receivedAt = Date.now();
    let events: NormalizedEvent[];
    try {
      events = adapter.normalize(parsed, receivedAt);
    } catch {
      logger.warn(`${adapter.id} adapter rejected a payload`);
      sendError(res, 400, 'invalid_payload');
      return;
    }
    if (!Array.isArray(events)) events = [];
    let accepted = 0;
    const kinds: string[] = [];
    for (const ev of events.slice(0, MAX_EVENTS_PER_REQUEST)) {
      try {
        engine.ingest(ev);
        accepted += 1;
        kinds.push(ev.kind);
      } catch {
        logger.warn('engine failed to ingest an event (ignored)');
      }
    }
    logger.debug(`ingest ${adapter.id}: ${accepted} event(s)${kinds.length ? ` [${kinds.join(', ')}]` : ''}`);
    sendJson(res, 202, { accepted });
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    const origin = headerValue(req.headers.origin);
    if (!isAllowedOrigin(origin, boundPort, { allowRemote, devMode, hostHeader: req.headers.host })) {
      sendError(res, 403, 'forbidden_origin');
      return;
    }
    if (pathname === '/api/health') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
      sendJson(res, 200, {
        ok: true,
        name: SERVER_NAME,
        version: SERVER_VERSION,
        protocol: PROTOCOL_VERSION,
        uptimeMs: Date.now() - startedAt,
        agents: engine.size,
        providers: providers(),
        // Do not expose absolute repoRoot on the public health surface (path leak).
        ...(devMode ? { agentHotGeneration: agentReloadGeneration } : {}),
      });
      return;
    }
    // Dev-only: swap local-agent without restarting the process (3D WS survives).
    if (pathname === '/api/__dev/reload-agent') {
      if (!devMode) return sendError(res, 404, 'not_found');
      if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', { Allow: 'POST' });
      const result = await reloadLocalAgent();
      if (!result.ok) {
        sendJson(res, result.error === 'busy' ? 409 : 500, result);
        return;
      }
      sendJson(res, 200, result);
      return;
    }
    if (pathname === '/api/state') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
      sendJson(res, 200, engine.snapshot());
      return;
    }
    if (pathname === '/api/local-agent/status') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
      if (!takeLocalAgentRate(res)) return;
      // Origin-only GET for loopback SPA — never mints a write session cookie.
      sendJson(res, 200, await localAgent.status());
      return;
    }
    // Explicit loopback handshake: HttpOnly cookie for SPA POSTs (not status GET).
    if (pathname === '/api/local-agent/session') {
      if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', { Allow: 'POST' });
      if (!sessionLimiter.take()) {
        return sendError(res, 429, 'rate_limited', {
          'Retry-After': String(sessionLimiter.retryAfterSeconds()),
        });
      }
      if (!canBootstrapLocalAgentSession(req)) {
        sendError(res, 403, 'forbidden');
        return;
      }
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': localAgentSessionCookie(token) });
      return;
    }
    // Client crowd → server banter grounding (+ optional self-asides).
    if (pathname === '/api/local-agent/presence') {
      if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', { Allow: 'POST' });
      if (!requireLocalAgentMutatingAuth(req, res)) return;
      if (!isJsonContentType(headerValue(req.headers['content-type']))) {
        return sendError(res, 415, 'unsupported_media_type');
      }
      const body = await readBody(req, MAX_BODY_BYTES);
      if (!body.ok) {
        if (body.reason === 'too_large') sendError(res, 413, 'payload_too_large', { Connection: 'close' });
        else res.destroy();
        return;
      }
      let parsed: { agents?: unknown; asides?: unknown };
      try {
        parsed = JSON.parse(body.body.toString('utf8')) as { agents?: unknown; asides?: unknown };
      } catch {
        return sendError(res, 400, 'invalid_json');
      }
      const agents = Array.isArray(parsed.agents) ? parsed.agents : [];
      const samples = agents
        .map((a) => {
          if (!a || typeof a !== 'object') return null;
          const o = a as Record<string, unknown>;
          const agentId = typeof o.agentId === 'string' ? o.agentId : typeof o.id === 'string' ? o.id : '';
          if (!agentId) return null;
          return {
            agentId,
            x: typeof o.x === 'number' ? o.x : undefined,
            z: typeof o.z === 'number' ? o.z : undefined,
            stationId: typeof o.stationId === 'string' ? o.stationId : null,
            activity: typeof o.activity === 'string' ? o.activity : null,
            place: typeof o.place === 'string' ? o.place : null,
          };
        })
        .filter((s): s is NonNullable<typeof s> => s !== null);
      localAgent.upsertPresence(samples);
      const posted: unknown[] = [];
      if (Array.isArray(parsed.asides)) {
        for (const raw of parsed.asides.slice(0, 6)) {
          if (!raw || typeof raw !== 'object') continue;
          const o = raw as Record<string, unknown>;
          const id = typeof o.agentId === 'string' ? o.agentId : '';
          const text = typeof o.text === 'string' ? o.text : '';
          if (!id || !text) continue;
          const msg = localAgent.chat.postSelfAside(id, text);
          if (msg) posted.push(msg);
        }
      }
      sendJson(res, 200, { ok: true, accepted: samples.length, asides: posted.length });
      return;
    }
    if (pathname === '/api/local-agent/chat') {
      if (!takeLocalAgentRate(res)) return;
      if (req.method === 'GET' || req.method === 'HEAD') {
        let channel = 'office';
        try {
          const u = new URL(req.url ?? '/', 'http://127.0.0.1');
          const q = u.searchParams.get('channel');
          if (q === 'office' || q === 'founder' || q === 'uplift' || q === 'cos-rec') channel = q;
        } catch {
          /* default */
        }
        const { CHAT_CHANNELS } = await import('./local-agent/office-chat.ts');
        sendJson(res, 200, {
          channel,
          channels: CHAT_CHANNELS,
          workspace: localAgent.getWorkspace(),
          workMode: localAgent.getWorkMode(),
          messages: localAgent.chat.list(100, channel as 'office' | 'founder' | 'uplift' | 'cos-rec'),
          all: localAgent.chat.listAll(200),
        });
        return;
      }
      if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD, POST' });
      if (!requireLocalAgentMutatingAuth(req, res)) return;
      if (!isJsonContentType(headerValue(req.headers['content-type']))) {
        return sendError(res, 415, 'unsupported_media_type');
      }
      const body = await readBody(req, MAX_BODY_BYTES);
      if (!body.ok) {
        if (body.reason === 'too_large') sendError(res, 413, 'payload_too_large', { Connection: 'close' });
        else res.destroy();
        return;
      }
      let parsed: { text?: string; model?: string; forceTask?: boolean; channel?: string };
      try {
        parsed = JSON.parse(body.body.toString('utf8')) as {
          text?: string;
          model?: string;
          forceTask?: boolean;
          channel?: string;
        };
      } catch {
        return sendError(res, 400, 'invalid_json');
      }
      const { clampAgentText } = await import('./core/input-limits.ts');
      const text = clampAgentText(parsed.text);
      if (!text) return sendError(res, 400, 'invalid_payload');
      const model = typeof parsed.model === 'string' ? parsed.model.slice(0, 200) : undefined;
      const forceTask = Boolean(parsed.forceTask);
      const channel =
        parsed.channel === 'office' ||
        parsed.channel === 'founder' ||
        parsed.channel === 'uplift' ||
        parsed.channel === 'cos-rec'
          ? parsed.channel
          : 'office';
      const result = await localAgent.chat.postUser(text, { model, forceTask, channel });
      sendJson(res, result.ok ? 200 : 429, result);
      return;
    }
    if (pathname === '/api/local-agent/chat/history') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
      }
      let limit = 500;
      try {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1');
        const q = Number(u.searchParams.get('limit'));
        if (Number.isFinite(q) && q > 0) limit = Math.min(5_000, Math.floor(q));
      } catch {
        /* default */
      }
      const history = await localAgent.chat.listHistory(limit);
      sendJson(res, 200, {
        channel: 'office',
        workspace: localAgent.getWorkspace(),
        path: history.path,
        records: history.records,
      });
      return;
    }
    // Stored boot preference: true default = Mission Control; `dodat` = Dodat brand on boot.
    if (pathname === '/api/local-agent/boot-preference') {
      if (req.method === 'GET' || req.method === 'HEAD') {
        sendJson(res, 200, { preference: localAgent.getBootPreference() });
        return;
      }
      if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD, POST' });
      if (!requireLocalAgentMutatingAuth(req, res)) return;
      if (!isJsonContentType(headerValue(req.headers['content-type']))) {
        return sendError(res, 415, 'unsupported_media_type');
      }
      const body = await readBody(req, MAX_BODY_BYTES);
      if (!body.ok) {
        if (body.reason === 'too_large') sendError(res, 413, 'payload_too_large', { Connection: 'close' });
        else res.destroy();
        return;
      }
      let parsed: { preference?: string };
      try {
        parsed = JSON.parse(body.body.toString('utf8')) as typeof parsed;
      } catch {
        return sendError(res, 400, 'invalid_json');
      }
      const pref = parsed.preference === 'dodat' ? 'dodat' : parsed.preference === 'default' ? 'default' : null;
      if (!pref) return sendError(res, 400, 'invalid_request');
      const preference = await localAgent.setBootPreference(pref);
      sendJson(res, 200, {
        ok: true,
        preference,
        workMode: localAgent.getWorkMode(),
      });
      return;
    }
    // WoW-style named office realms (resume continuity or spawn fresh history).
    if (pathname === '/api/local-agent/realms') {
      if (req.method === 'GET' || req.method === 'HEAD') {
        sendJson(res, 200, await localAgent.listRealms());
        return;
      }
      if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD, POST' });
      if (!requireLocalAgentMutatingAuth(req, res)) return;
      if (!isJsonContentType(headerValue(req.headers['content-type']))) {
        return sendError(res, 415, 'unsupported_media_type');
      }
      const body = await readBody(req, MAX_BODY_BYTES);
      if (!body.ok) {
        if (body.reason === 'too_large') sendError(res, 413, 'payload_too_large', { Connection: 'close' });
        else res.destroy();
        return;
      }
      let parsed: { action?: string; id?: string; name?: string };
      try {
        parsed = JSON.parse(body.body.toString('utf8')) as typeof parsed;
      } catch {
        return sendError(res, 400, 'invalid_json');
      }
      const action = typeof parsed.action === 'string' ? parsed.action.trim() : '';
      const { clampAgentText } = await import('./core/input-limits.ts');
      const name = clampAgentText(parsed.name, 80) ?? undefined;
      try {
        if (action === 'fresh') {
          const realm = await localAgent.activateRealm({ fresh: true, name });
          sendJson(res, 200, { ok: true, realm, ...(await localAgent.listRealms()) });
          return;
        }
        if (action === 'switch') {
          const id = typeof parsed.id === 'string' ? parsed.id.trim() : '';
          if (!id) return sendError(res, 400, 'invalid_request');
          const realm = await localAgent.activateRealm({ id });
          sendJson(res, 200, { ok: true, realm, ...(await localAgent.listRealms()) });
          return;
        }
        if (action === 'rename') {
          const realm = await localAgent.renameRealm(name);
          sendJson(res, 200, { ok: true, realm, ...(await localAgent.listRealms()) });
          return;
        }
        return sendError(res, 400, 'invalid_request');
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    // Queryable whisper + probe history (durable agent-event-store).
    if (pathname === '/api/local-agent/events/badges') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
      }
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const sinceRaw = Number(u.searchParams.get('since'));
      const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : Date.now() - 15 * 60_000;
      const typeParam = u.searchParams.get('type');
      const types = typeParam
        ? (typeParam.split(',').map((t) => t.trim()).filter(Boolean) as AgentEventType[])
        : undefined;
      const counts = badgeCounts({ since, types });
      sendJson(res, 200, {
        since,
        counts,
        agents: agentsWithRecent({ since, types }),
      });
      return;
    }
    if (pathname === '/api/local-agent/events') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
      }
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const agentId = u.searchParams.get('agentId')?.trim() || undefined;
      const typeParam = u.searchParams.get('type');
      const type = typeParam
        ? (typeParam.includes(',')
            ? (typeParam.split(',').map((t) => t.trim()).filter(Boolean) as AgentEventType[])
            : (typeParam.trim() as AgentEventType))
        : undefined;
      const sinceRaw = Number(u.searchParams.get('since'));
      const untilRaw = Number(u.searchParams.get('until'));
      const limitRaw = Number(u.searchParams.get('limit'));
      const offsetRaw = Number(u.searchParams.get('offset'));
      const events = queryAgentEvents({
        agentId,
        type,
        since: Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : undefined,
        until: Number.isFinite(untilRaw) && untilRaw > 0 ? untilRaw : undefined,
        limit: Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 100,
        offset: Number.isFinite(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0,
      });
      sendJson(res, 200, { events });
      return;
    }
    if (pathname === '/api/local-agent/whispers') {
      if (req.method === 'GET' || req.method === 'HEAD') {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1');
        const limitRaw = Number(u.searchParams.get('limit'));
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 100;
        const agentId = u.searchParams.get('agentId')?.trim() || undefined;
        sendJson(res, 200, { whispers: localAgent.chat.listWhispers(limit, agentId) });
        return;
      }
      if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD, POST' });
      if (!requireLocalAgentMutatingAuth(req, res)) return;
      if (!isJsonContentType(headerValue(req.headers['content-type']))) {
        return sendError(res, 415, 'unsupported_media_type');
      }
      const body = await readBody(req, MAX_BODY_BYTES);
      if (!body.ok) {
        if (body.reason === 'too_large') sendError(res, 413, 'payload_too_large', { Connection: 'close' });
        else res.destroy();
        return;
      }
      let parsed: {
        fromId?: string;
        toId?: string;
        text?: string;
        mode?: 'soft' | 'blocking';
        taskSummary?: string;
        context?: string;
      };
      try {
        parsed = JSON.parse(body.body.toString('utf8')) as typeof parsed;
      } catch {
        return sendError(res, 400, 'invalid_json');
      }
      const result = localAgent.chat.postWhisper({
        fromId: typeof parsed.fromId === 'string' ? parsed.fromId : 'matthew',
        toId: typeof parsed.toId === 'string' ? parsed.toId : '',
        text: typeof parsed.text === 'string' ? parsed.text : '',
        mode: parsed.mode === 'blocking' ? 'blocking' : 'soft',
        taskSummary: typeof parsed.taskSummary === 'string' ? parsed.taskSummary : undefined,
        context: typeof parsed.context === 'string' ? parsed.context : undefined,
      });
      sendJson(res, result.ok ? 200 : 400, result);
      return;
    }
    if (pathname === '/api/local-agent/founder-message') {
      if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', { Allow: 'POST' });
      if (!requireLocalAgentMutatingAuth(req, res)) return;
      if (!isJsonContentType(headerValue(req.headers['content-type']))) {
        return sendError(res, 415, 'unsupported_media_type');
      }
      const body = await readBody(req, MAX_BODY_BYTES);
      if (!body.ok) {
        if (body.reason === 'too_large') sendError(res, 413, 'payload_too_large', { Connection: 'close' });
        else res.destroy();
        return;
      }
      let parsed: {
        text?: string;
        model?: string;
        forceTask?: boolean;
        matthewPermission?: boolean;
      };
      try {
        parsed = JSON.parse(body.body.toString('utf8')) as typeof parsed;
      } catch {
        return sendError(res, 400, 'invalid_json');
      }
      if (parsed.matthewPermission !== true) {
        sendJson(res, 403, {
          ok: false,
          error: 'matthew_permission_required',
          messages: [],
        });
        return;
      }
      const text = typeof parsed.text === 'string' ? parsed.text : '';
      const model = typeof parsed.model === 'string' ? parsed.model : undefined;
      const forceTask = Boolean(parsed.forceTask);
      const result = await localAgent.chat.postFounderMessage(text, {
        matthewPermission: true,
        model,
        forceTask,
      });
      const status = result.ok ? 200 : result.error === 'slow_down' ? 429 : 400;
      sendJson(res, status, result);
      return;
    }
    if (pathname === '/api/local-agent/task') {
      if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', { Allow: 'POST' });
      if (!requireLocalAgentMutatingAuth(req, res)) return;
      if (!isJsonContentType(headerValue(req.headers['content-type']))) {
        return sendError(res, 415, 'unsupported_media_type');
      }
      const body = await readBody(req, MAX_BODY_BYTES);
      if (!body.ok) {
        if (body.reason === 'too_large') sendError(res, 413, 'payload_too_large', { Connection: 'close' });
        else res.destroy();
        return;
      }
      let parsed: { task?: string; model?: string };
      try {
        parsed = JSON.parse(body.body.toString('utf8')) as { task?: string; model?: string };
      } catch {
        return sendError(res, 400, 'invalid_json');
      }
      const task = typeof parsed.task === 'string' ? parsed.task : '';
      const model = typeof parsed.model === 'string' ? parsed.model : undefined;
      try {
        const enqueued = await localAgent.enqueueTask(task, { model });
        // 202 immediately — agent loop continues in background (avoids 15s request timeout)
        sendJson(res, 202, { accepted: true, ...enqueued });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        sendJson(res, 409, { accepted: false, error: msg });
      }
      return;
    }
    const taskMatch = /^\/api\/local-agent\/task\/([^/]+)$/.exec(pathname);
    if (taskMatch) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'method_not_allowed', { Allow: 'GET, HEAD' });
      let taskId: string;
      try {
        taskId = decodeURIComponent(taskMatch[1]);
      } catch {
        return sendError(res, 404, 'not_found');
      }
      const rec = localAgent.getTask(taskId);
      if (!rec) return sendError(res, 404, 'not_found');
      sendJson(res, 200, rec);
      return;
    }
    const m = /^\/api\/events\/([^/]+)$/.exec(pathname);
    if (m) {
      let providerId: string;
      try {
        providerId = decodeURIComponent(m[1]);
      } catch {
        return sendError(res, 404, 'not_found');
      }
      return handleIngest(req, res, providerId);
    }
    sendError(res, 404, 'not_found');
  }

  /* ----------------------------- request handler --------------------------- */

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    applySecurityHeaders(res);
    if (!isAllowedHost(req.headers.host, boundPort, hostCheck)) {
      res.setHeader('Connection', 'close');
      sendError(res, 403, 'forbidden_host');
      return;
    }
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      sendError(res, 400, 'bad_request');
      return;
    }
    if (pathname === '/api' || pathname.startsWith('/api/')) return handleApi(req, res, pathname);
    if (pathname === '/ws') {
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 426, { error: 'upgrade_required' }, { Upgrade: 'websocket' });
      return;
    }
    return staticHandler.serve(req, res, pathname);
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      logger.error('unexpected error while handling a request');
      if (!res.headersSent) sendError(res, 500, 'internal_error');
      else res.destroy();
    });
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });

  const hub = createWsHub({ engine, serverVersion: SERVER_VERSION, providers, logger });

  server.on('upgrade', (req: IncomingMessage, socket, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    try {
      if (!isAllowedHost(req.headers.host, boundPort, hostCheck)) return rejectUpgrade(socket, 403, 'Forbidden');
      let pathname: string;
      try {
        pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      } catch {
        return rejectUpgrade(socket, 400, 'Bad Request');
      }
      if (pathname !== '/ws') return rejectUpgrade(socket, 404, 'Not Found');
      // Browsers always send Origin; a missing Origin means a local non-browser client.
      const origin = headerValue(req.headers.origin);
      if (!isAllowedOrigin(origin, boundPort, { allowRemote, devMode, hostHeader: req.headers.host })) {
        logger.debug('rejected a WebSocket connection from a foreign origin');
        return rejectUpgrade(socket, 403, 'Forbidden');
      }
      hub.handleUpgrade(req, socket, head);
    } catch {
      rejectUpgrade(socket, 500, 'Internal Server Error');
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.removeListener('listening', onListening);
      hub.close();
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(requestedPort, host);
  });

  boundPort = (server.address() as AddressInfo).port;
  server.on('error', (err) => logger.error(`server error: ${err.message}`));

  const ticker = setInterval(() => {
    try {
      engine.tick();
      localAgent.tickCosStandby();
      localAgent.tickDodatPatrol();
      localAgent.tickFounderHealthEscalation();
    } catch {
      logger.warn('engine tick failed (ignored)');
    }
  }, opts.tickMs ?? 1000);
  ticker.unref();

  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = new Promise<void>((resolve) => {
      clearInterval(ticker);
      hub.close();
      server.close(() => resolve());
      server.closeAllConnections();
    });
    return closing;
  };

  const url = `http://${urlHost(host)}:${boundPort}`;
  return { port: boundPort, host, url, close, engine, localAgent };
}
