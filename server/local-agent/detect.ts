/** Detect a reachable Ollama host and pick a Qwen (or best available) chat model. */

export const OLLAMA_CANDIDATES = ['http://127.0.0.1:11434', 'http://localhost:11434', 'http://127.0.0.1:11435'];

export interface OllamaChatModel {
  name: string;
  sizeBytes: number | null;
  contextLength: number | null;
  parameterSize: string | null;
  family: string | null;
  capabilities: string[];
  /** Short UI label: name · size · context */
  label: string;
}

export interface OllamaDetectResult {
  ok: boolean;
  baseUrl: string | null;
  model: string | null;
  models: string[];
  /** Chat-capable models only (excludes embed/vision-only), best first. */
  chatModels: string[];
  /** Rich metadata for the model picker. */
  chatModelDetails: OllamaChatModel[];
  error?: string;
}

export function scoreModel(name: string, caps: string[] = []): number {
  const n = name.toLowerCase();
  let s = 0;
  if (n.includes('qwen')) s += 100;
  if (n.includes('coder')) s += 40;
  // Prefer Matthew's compact Qwen tag in the picker ranking
  if (n.includes('huihui')) s += 45;
  if (n.includes('qwen35') || n.includes('qwen3.5') || n.includes('qwen-3.5')) s += 20;
  if (caps.includes('tools')) s += 25;
  if (n.includes('embed') || n.includes('nomic-embed')) s -= 200;
  if (n.includes('llava') && !caps.includes('tools')) s -= 150;
  if (n.includes('14b')) s += 10;
  if (n.includes('35') || n.includes('3.5')) s += 8;
  return s;
}

export function isChatModel(name: string, caps: string[] = []): boolean {
  return scoreModel(name, caps) >= 0;
}

function formatSize(bytes: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return '';
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 0 : 1)}GB`;
  const mb = bytes / (1024 ** 2);
  return `${Math.round(mb)}MB`;
}

function formatCtx(n: number | null): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return '';
  if (n >= 1024) return `${Math.round(n / 1024)}k ctx`;
  return `${n} ctx`;
}

export function formatModelLabel(m: Pick<OllamaChatModel, 'name' | 'sizeBytes' | 'contextLength' | 'parameterSize'>): string {
  const parts = [m.name];
  if (m.parameterSize) parts.push(m.parameterSize);
  const size = formatSize(m.sizeBytes);
  if (size) parts.push(size);
  const ctx = formatCtx(m.contextLength);
  if (ctx) parts.push(ctx);
  return parts.join(' · ');
}

type RawTag = {
  name?: string;
  model?: string;
  size?: number;
  details?: {
    family?: string;
    parameter_size?: string;
    context_length?: number;
  };
  capabilities?: string[];
};

export async function detectOllama(hosts: string[] = OLLAMA_CANDIDATES): Promise<OllamaDetectResult> {
  const { assertEgressUrl } = await import('../core/egress.ts');
  for (const baseUrl of hosts) {
    try {
      const gate = assertEgressUrl(`${baseUrl.replace(/\/$/, '')}/api/tags`, 'ollama');
      if (!gate.ok) continue;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4000);
      const res = await fetch(gate.url.toString(), { signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) continue;
      const data = (await res.json()) as { models?: RawTag[] };
      const models = (data.models ?? [])
        .map((m) => {
          const name = String(m.name || m.model || '');
          const capabilities = Array.isArray(m.capabilities) ? m.capabilities.map(String) : [];
          const sizeBytes = typeof m.size === 'number' ? m.size : null;
          const contextLength =
            typeof m.details?.context_length === 'number' ? m.details.context_length : null;
          const parameterSize = m.details?.parameter_size ? String(m.details.parameter_size) : null;
          const family = m.details?.family ? String(m.details.family) : null;
          const info: OllamaChatModel = {
            name,
            sizeBytes,
            contextLength,
            parameterSize,
            family,
            capabilities,
            label: formatModelLabel({ name, sizeBytes, contextLength, parameterSize }),
          };
          return info;
        })
        .filter((m) => m.name);
      if (!models.length) {
        return {
          ok: true,
          baseUrl,
          model: null,
          models: [],
          chatModels: [],
          chatModelDetails: [],
          error: 'Ollama reachable but no models pulled',
        };
      }
      const chat = models.filter((m) => isChatModel(m.name, m.capabilities));
      const ranked = [...chat].sort(
        (a, b) => scoreModel(b.name, b.capabilities) - scoreModel(a.name, a.capabilities),
      );
      const names = models.map((m) => m.name);
      const chatModels = ranked.map((m) => m.name);
      const preferred = process.env.AGENT_OFFICE_MODEL?.trim();
      const chosen =
        (preferred && chatModels.includes(preferred) ? preferred : null) || ranked[0]?.name || null;
      if (!chosen) {
        return {
          ok: true,
          baseUrl,
          model: null,
          models: names,
          chatModels,
          chatModelDetails: ranked,
          error: 'No suitable chat model found',
        };
      }
      return {
        ok: true,
        baseUrl,
        model: chosen,
        models: names,
        chatModels,
        chatModelDetails: ranked,
      };
    } catch {
      /* try next host */
    }
  }
  return {
    ok: false,
    baseUrl: null,
    model: null,
    models: [],
    chatModels: [],
    chatModelDetails: [],
    error: 'Ollama not reachable on 11434/11435',
  };
}
