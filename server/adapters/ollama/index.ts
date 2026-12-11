/**
 * Ollama provider adapter — events are usually ingested directly by LocalAgentRunner.
 * This adapter still accepts the standard IngestEnvelope so external tools can post.
 */
import type { ProviderAdapter } from '../types.ts';
import { normalizeOllama } from './normalize.ts';

export const ollamaAdapter: ProviderAdapter = {
  id: 'ollama',
  displayName: 'Ollama local agent',
  implemented: true,
  normalize: normalizeOllama,
};

export { normalizeOllama };
