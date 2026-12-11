/**
 * Thin live-site probes for doodat mode (prefer-existing-oss: plain fetch, no browser runtime).
 * Full click/interaction stays on the office LED TV + future Playwright adapter.
 */
import { DOODAT_SITE_URL } from './work-mode.ts';

export interface DoodatProbeResult {
  ok: boolean;
  url: string;
  status?: number;
  title?: string;
  contentType?: string;
  bytes?: number;
  sample?: string;
  error?: string;
  vitalsHint: string;
}

export async function probeDoodatSite(url = DOODAT_SITE_URL): Promise<DoodatProbeResult> {
  const target = url.startsWith('http') ? url : DOODAT_SITE_URL;
  try {
    const res = await fetch(target, {
      redirect: 'follow',
      headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': 'doodat-agent-office/0.1' },
    });
    const text = await res.text();
    const title = /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1]?.trim();
    return {
      ok: res.ok,
      url: res.url || target,
      status: res.status,
      title,
      contentType: res.headers.get('content-type') ?? undefined,
      bytes: text.length,
      sample: text.slice(0, 1200),
      vitalsHint:
        'LED TV shows the live page. Console/visuals: use the office TV + browser DevTools; server probe is HTML/status only until a Playwright adapter is wired.',
    };
  } catch (err) {
    return {
      ok: false,
      url: target,
      error: err instanceof Error ? err.message : String(err),
      vitalsHint: 'Probe failed — check network; TV iframe may still render client-side.',
    };
  }
}
