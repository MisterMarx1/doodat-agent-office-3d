import type { NormalizedEvent } from '../../../shared/protocol.ts';
import type { IngestEnvelope } from '../types.ts';

function isEnvelope(body: unknown): body is IngestEnvelope {
  if (!body || typeof body !== 'object') return false;
  const o = body as Record<string, unknown>;
  return o.v === 1 && (o.source === 'hook' || o.source === 'simulator') && !!o.payload && typeof o.payload === 'object';
}

/**
 * Accept pre-normalized events in envelope.payload.events[], or a single event-shaped payload.
 */
export function normalizeOllama(body: unknown, receivedAt: number): NormalizedEvent[] {
  if (!isEnvelope(body)) return [];
  const ts =
    typeof body.ts === 'number' && Number.isFinite(body.ts) && Math.abs(body.ts - receivedAt) < 86_400_000
      ? body.ts
      : receivedAt;
  const simulated = body.source === 'simulator';
  const payload = body.payload as Record<string, unknown>;
  const raw = payload.events;
  const list = Array.isArray(raw) ? raw : [payload];
  const out: NormalizedEvent[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    if (typeof e.kind !== 'string' || typeof e.sessionId !== 'string') continue;
    out.push({
      provider: 'ollama',
      kind: e.kind as NormalizedEvent['kind'],
      ts: typeof e.ts === 'number' ? e.ts : ts,
      sessionId: String(e.sessionId).slice(0, 128),
      agentId: typeof e.agentId === 'string' ? e.agentId.slice(0, 128) : undefined,
      projectPath: typeof e.projectPath === 'string' ? e.projectPath.slice(0, 512) : undefined,
      projectName: typeof e.projectName === 'string' ? e.projectName.slice(0, 80) : undefined,
      toolName: typeof e.toolName === 'string' ? e.toolName.slice(0, 128) : undefined,
      toolUseId: typeof e.toolUseId === 'string' ? e.toolUseId.slice(0, 128) : undefined,
      detail: typeof e.detail === 'string' ? e.detail.slice(0, 120) : undefined,
      model: typeof e.model === 'string' ? e.model.slice(0, 80) : undefined,
      agentName: typeof e.agentName === 'string' ? e.agentName.slice(0, 40) : undefined,
      agentRole: typeof e.agentRole === 'string' ? e.agentRole.slice(0, 40) : undefined,
      errorKind: typeof e.errorKind === 'string' ? e.errorKind.slice(0, 40) : undefined,
      simulated,
    });
  }
  return out;
}
