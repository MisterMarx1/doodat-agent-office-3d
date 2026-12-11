/**
 * Shared Ollama request options for the local agent harness.
 * Uncapped context (model max, e.g. 128k) makes first-token latency crawl on tool loops.
 */
export const OLLAMA_NUM_CTX = 8192;
export const OLLAMA_NUM_PREDICT = 1024;

/** Default `options` blob for /api/chat and /api/generate. */
export function ollamaInferenceOptions(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    temperature: 0.1,
    num_ctx: OLLAMA_NUM_CTX,
    num_predict: OLLAMA_NUM_PREDICT,
    ...extra,
  };
}
