import { describe, expect, it } from 'vitest';
import {
  formatLlmVitalsForChannel,
  getLlmVitals,
  llmMetrics,
  recordLlmCall,
} from '../server/local-agent/llm-metrics.ts';

describe('llm-metrics', () => {
  it('aggregates latency, throughput, and errors for Watch Officer reports', () => {
    llmMetrics.clear();
    recordLlmCall({
      ts: Date.now(),
      model: 'test-model',
      latencyMs: 1200,
      ok: true,
      promptTokens: 100,
      completionTokens: 40,
      tokensPerSec: 20,
    });
    recordLlmCall({
      ts: Date.now(),
      model: 'test-model',
      latencyMs: 800,
      ok: true,
      completionTokens: 30,
      tokensPerSec: 25,
    });
    recordLlmCall({
      ts: Date.now(),
      model: 'test-model',
      latencyMs: 5000,
      ok: false,
      error: 'boom',
    });
    const v = getLlmVitals();
    expect(v.sampleCount).toBe(3);
    expect(v.errorCount).toBe(1);
    expect(v.okCount).toBe(2);
    expect(v.avgLatencyMs).toBeGreaterThan(1000);
    expect(v.avgTokensPerSec).toBeGreaterThan(20);
    expect(v.lastModel).toBe('test-model');
    const line = formatLlmVitalsForChannel(v);
    expect(line).toMatch(/LLM vitals/);
    expect(line).toMatch(/Chief of Staff/);
    expect(line).toMatch(/tok\/s/);
  });
});
