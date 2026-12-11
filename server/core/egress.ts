/**
 * Explicit egress allowlist for server/agent outbound HTTP(S).
 * Prevents SSRF via probe_dodat / webhook misconfig / Ollama baseUrl tricks.
 *
 * Layers:
 *  - parse + normalize URL
 *  - reject non-http(s), credentials-in-URL, IP literals (except loopback for Ollama)
 *  - hostname must match an allowlist entry for the purpose
 */
import dns from 'node:dns/promises';
import net from 'node:net';

export type EgressPurpose = 'ollama' | 'slack_webhook' | 'dodat_probe';

export interface EgressAllowRule {
  purpose: EgressPurpose;
  /** Exact hostnames (lower-case). */
  hosts: readonly string[];
  /** Allow subdomains of these suffixes (e.g. `.dodat.ai`). Leading dot optional. */
  hostSuffixes?: readonly string[];
  schemes: readonly ('http:' | 'https:')[];
  /** If true, hostname may be loopback IP / localhost only. */
  loopbackOnly?: boolean;
}

export const EGRESS_RULES: readonly EgressAllowRule[] = [
  {
    purpose: 'ollama',
    hosts: ['127.0.0.1', 'localhost', '[::1]', '::1'],
    schemes: ['http:'],
    loopbackOnly: true,
  },
  {
    purpose: 'slack_webhook',
    hosts: ['hooks.slack.com'],
    schemes: ['https:'],
  },
  {
    purpose: 'dodat_probe',
    hosts: ['dodat.ai', 'www.dodat.ai'],
    hostSuffixes: ['.dodat.ai'],
    schemes: ['https:', 'http:'],
  },
];

export type EgressCheckResult =
  | { ok: true; url: URL; hostname: string }
  | { ok: false; error: string };

function normalizeHostname(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, '');
}

function hostMatches(hostname: string, rule: EgressAllowRule): boolean {
  const h = normalizeHostname(hostname);
  if (rule.hosts.some((x) => normalizeHostname(x) === h)) return true;
  for (const suf of rule.hostSuffixes ?? []) {
    const s = suf.startsWith('.') ? suf.toLowerCase() : `.${suf.toLowerCase()}`;
    if (h.endsWith(s) && h.length > s.length) return true;
  }
  return false;
}

function isLoopbackHost(hostname: string): boolean {
  const h = normalizeHostname(hostname).replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1') return true;
  if (net.isIP(h) === 4) return h.startsWith('127.');
  if (net.isIP(h) === 6) return h === '::1' || h.endsWith('::1');
  return false;
}

/** Block link-local / private / metadata IPs if a hostname somehow resolves to them (SSRF). */
export function isBlockedResolvedAddress(addr: string): boolean {
  const a = addr.trim().toLowerCase();
  if (!a) return true;
  if (a.startsWith('169.254.')) return true; // link-local / AWS metadata often 169.254.169.254
  if (a === '0.0.0.0') return true;
  if (/^10\./.test(a)) return true;
  if (/^192\.168\./.test(a)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(a)) return true;
  if (a === '::' || a === '0:0:0:0:0:0:0:0') return true;
  return false;
}

export function assertEgressUrl(raw: string, purpose: EgressPurpose): EgressCheckResult {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: 'invalid URL' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'credentials in URL rejected' };
  }
  const rule = EGRESS_RULES.find((r) => r.purpose === purpose);
  if (!rule) return { ok: false, error: `unknown egress purpose: ${purpose}` };
  if (!rule.schemes.includes(url.protocol as 'http:' | 'https:')) {
    return { ok: false, error: `scheme ${url.protocol} not allowed for ${purpose}` };
  }
  const hostname = normalizeHostname(url.hostname);
  if (!hostname) return { ok: false, error: 'empty hostname' };

  if (rule.loopbackOnly) {
    if (!isLoopbackHost(hostname)) {
      return { ok: false, error: `${purpose} egress must be loopback` };
    }
  } else if (net.isIP(hostname.replace(/^\[|\]$/g, ''))) {
    // Non-ollama purposes: never allow raw IP (SSRF via 169.254.169.254 etc.)
    return { ok: false, error: 'IP-literal hosts rejected for this purpose' };
  }

  if (!hostMatches(hostname, rule)) {
    return { ok: false, error: `host ${hostname} not allowlisted for ${purpose}` };
  }

  return { ok: true, url, hostname };
}

/**
 * Optional DNS pin check — resolves hostname and rejects private/metadata IPs
 * for non-loopback purposes. Call before fetch when SSRF hardening is required.
 */
export async function assertEgressResolvesPublic(
  hostname: string,
  purpose: EgressPurpose,
): Promise<EgressCheckResult> {
  const rule = EGRESS_RULES.find((r) => r.purpose === purpose);
  if (!rule) return { ok: false, error: `unknown egress purpose: ${purpose}` };
  if (rule.loopbackOnly) {
    if (!isLoopbackHost(hostname)) return { ok: false, error: 'loopback required' };
    return { ok: true, url: new URL(`http://${hostname}/`), hostname };
  }
  try {
    const looked = await dns.lookup(hostname, { all: true });
    for (const row of looked) {
      if (isBlockedResolvedAddress(row.address)) {
        return { ok: false, error: `resolved to blocked address ${row.address}` };
      }
      // Also block unexpected loopback for public probes
      if (isLoopbackHost(row.address)) {
        return { ok: false, error: `resolved to loopback ${row.address}` };
      }
    }
    return { ok: true, url: new URL(`https://${hostname}/`), hostname };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Allowlisted fetch — validates URL (and optional DNS) then fetches. */
export async function allowlistedFetch(
  rawUrl: string,
  purpose: EgressPurpose,
  init?: RequestInit,
  opts: { checkDns?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: true; response: Response; url: string } | { ok: false; error: string }> {
  const checked = assertEgressUrl(rawUrl, purpose);
  if (!checked.ok) return checked;
  if (opts.checkDns && purpose !== 'ollama') {
    const dnsOk = await assertEgressResolvesPublic(checked.hostname, purpose);
    if (!dnsOk.ok) return dnsOk;
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const response = await fetchImpl(checked.url.toString(), init);
  return { ok: true, response, url: checked.url.toString() };
}

/** Filenames agents must never read/write via workspace tools. */
export const DENIED_AGENT_BASENAMES = new Set([
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
  'config.json',
]);

export function isDeniedAgentBasename(filePath: string): boolean {
  const base = filePath.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
  if (DENIED_AGENT_BASENAMES.has(base)) return true;
  if (base.startsWith('.env.')) return true;
  if (base.endsWith('.pem') || base.endsWith('.key')) return true;
  return false;
}
