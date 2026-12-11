/**
 * Live-site probes for dodat mode (prefer-existing-oss: plain fetch).
 * Agents call this via `probe_dodat` when workMode === 'dodat'.
 * Full click/interaction stays on the office LED TV + optional future Playwright adapter.
 */
import { allowlistedFetch, assertEgressUrl } from '../core/egress.ts';
import { DODAT_SITE_URL } from './work-mode.ts';

export interface DodatProbeResult {
  ok: boolean;
  url: string;
  status?: number;
  title?: string;
  description?: string;
  contentType?: string;
  bytes?: number;
  sample?: string;
  /** Lightweight “vitals” derived from HTML (no headless browser required). */
  vitals: {
    scriptTags: number;
    imgTags: number;
    stylesheetLinks: number;
    hasViewportMeta: boolean;
    ogImage?: string;
    /** Inline error-ish strings spotted in HTML (console stand-in). */
    consoleHints: string[];
  };
  vitalsHint: string;
  error?: string;
  probedAt: number;
}

function extractConsoleHints(html: string): string[] {
  const hints: string[] = [];
  const patterns = [
    /console\.(?:error|warn)\s*\(\s*['"`]([^'"`]{8,120})/gi,
    /uncaught\s+\w+error[^<\n]{0,80}/gi,
    /failed to (?:load|fetch)[^<\n]{0,80}/gi,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) && hints.length < 8) {
      hints.push((m[1] || m[0]).trim().slice(0, 120));
    }
  }
  return [...new Set(hints)];
}

export async function probeDodatSite(
  url = DODAT_SITE_URL,
  opts: { redirectDepth?: number } = {},
): Promise<DodatProbeResult> {
  const raw = url.startsWith('http') ? url : DODAT_SITE_URL;
  const probedAt = Date.now();
  const depth = opts.redirectDepth ?? 0;
  if (depth > 3) {
    return {
      ok: false,
      url: raw,
      error: 'too many redirects',
      vitals: { scriptTags: 0, imgTags: 0, stylesheetLinks: 0, hasViewportMeta: false, consoleHints: [] },
      vitalsHint: 'Redirect chain too long.',
      probedAt,
    };
  }
  const gate = assertEgressUrl(raw, 'dodat_probe');
  if (!gate.ok) {
    return {
      ok: false,
      url: raw,
      error: `egress blocked: ${gate.error}`,
      vitals: {
        scriptTags: 0,
        imgTags: 0,
        stylesheetLinks: 0,
        hasViewportMeta: false,
        consoleHints: [],
      },
      vitalsHint: 'Probe blocked by egress allowlist (SSRF guard).',
      probedAt,
    };
  }
  const target = gate.url.toString();
  try {
    const fetched = await allowlistedFetch(
      target,
      'dodat_probe',
      {
        redirect: 'manual', // do not follow off-allowlist redirects
        headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': 'dodat-agent-office/0.1' },
      },
      { checkDns: true },
    );
    if (!fetched.ok) {
      return {
        ok: false,
        url: target,
        error: `egress blocked: ${fetched.error}`,
        vitals: {
          scriptTags: 0,
          imgTags: 0,
          stylesheetLinks: 0,
          hasViewportMeta: false,
          consoleHints: [],
        },
        vitalsHint: 'Probe blocked by egress allowlist (SSRF guard).',
        probedAt,
      };
    }
    const res = fetched.response;
    // If server returns a redirect, only follow when Location stays allowlisted.
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) {
        return {
          ok: false,
          url: target,
          status: res.status,
          error: 'redirect without location',
          vitals: { scriptTags: 0, imgTags: 0, stylesheetLinks: 0, hasViewportMeta: false, consoleHints: [] },
          vitalsHint: 'Redirect rejected.',
          probedAt,
        };
      }
      const next = new URL(loc, target).toString();
      return probeDodatSite(next, { redirectDepth: depth + 1 });
    }
    const text = await res.text();
    const title = /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1]?.trim();
    const description =
      /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(text)?.[1]?.trim() ||
      /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i.exec(text)?.[1]?.trim();
    const ogImage =
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']*)["']/i.exec(text)?.[1]?.trim() ||
      /<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:image["']/i.exec(text)?.[1]?.trim();
    const scriptTags = (text.match(/<script\b/gi) || []).length;
    const imgTags = (text.match(/<img\b/gi) || []).length;
    const stylesheetLinks = (text.match(/<link[^>]+rel=["']stylesheet["']/gi) || []).length;
    const hasViewportMeta = /<meta[^>]+name=["']viewport["']/i.test(text);
    const consoleHints = extractConsoleHints(text);

    return {
      ok: res.ok,
      url: res.url || target,
      status: res.status,
      title,
      description,
      contentType: res.headers.get('content-type') ?? undefined,
      bytes: text.length,
      sample: text.slice(0, 1200),
      vitals: {
        scriptTags,
        imgTags,
        stylesheetLinks,
        hasViewportMeta,
        ogImage,
        consoleHints,
      },
      vitalsHint: res.ok
        ? `Live HTML ${res.status}; scripts=${scriptTags} imgs=${imgTags}; LED TV shows visuals. Console hints: ${consoleHints.length || 'none'}.`
        : `HTTP ${res.status} — LED TV iframe may still render; treat as degraded.`,
      probedAt,
    };
  } catch (err) {
    return {
      ok: false,
      url: target,
      error: err instanceof Error ? err.message : String(err),
      vitals: {
        scriptTags: 0,
        imgTags: 0,
        stylesheetLinks: 0,
        hasViewportMeta: false,
        consoleHints: [],
      },
      vitalsHint: 'Probe failed — check network; TV iframe may still render client-side.',
      probedAt,
    };
  }
}

/** Format probe for tool / channel / Watch Officer metrics. */
export function formatDodatProbe(result: DodatProbeResult): string {
  const lines = [
    `probe_dodat ${result.ok ? 'ok' : 'fail'} url=${result.url}`,
    result.status != null ? `status=${result.status}` : null,
    result.title ? `title=${result.title}` : null,
    result.description ? `description=${result.description.slice(0, 160)}` : null,
    result.bytes != null ? `bytes=${result.bytes}` : null,
    `vitals scripts=${result.vitals.scriptTags} imgs=${result.vitals.imgTags} css=${result.vitals.stylesheetLinks} viewport=${result.vitals.hasViewportMeta}`,
    result.vitals.ogImage ? `og:image=${result.vitals.ogImage}` : null,
    result.vitals.consoleHints.length
      ? `console_hints=${JSON.stringify(result.vitals.consoleHints)}`
      : 'console_hints=[]',
    result.vitalsHint,
    result.error ? `error=${result.error}` : null,
  ].filter(Boolean);
  return lines.join('\n');
}
