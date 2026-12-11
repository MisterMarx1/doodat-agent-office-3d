/**
 * Rolling LLM runtime vitals for Chief Watch Officer.
 * Captures Ollama chat latency, token throughput, and error rates from the agent loop.
 */
export interface LlmCallSample {
  ts: number;
  model: string;
  /** Wall-clock request time (ms). */
  latencyMs: number;
  ok: boolean;
  error?: string;
  /** Prompt tokens when Ollama reports them. */
  promptTokens?: number;
  /** Completion tokens when Ollama reports them. */
  completionTokens?: number;
  /** Tokens/sec from Ollama eval_duration, else estimated from wall clock. */
  tokensPerSec?: number;
}

export interface LlmVitals {
  ts: number;
  sampleCount: number;
  okCount: number;
  errorCount: number;
  errorRate: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  avgTokensPerSec: number | null;
  lastModel: string | null;
  /** 0..100 — latency + errors. */
  healthScore: number;
  flags: string[];
}

const MAX_SAMPLES = 80;

class LlmMetricsStore {
  private samples: LlmCallSample[] = [];

  record(sample: LlmCallSample): void {
    this.samples.push(sample);
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.splice(0, this.samples.length - MAX_SAMPLES);
    }
  }

  clear(): void {
    this.samples = [];
  }

  snapshot(now = Date.now(), windowMs = 15 * 60_000): LlmVitals {
    const window = this.samples.filter((s) => now - s.ts <= windowMs);
    const n = window.length;
    if (n === 0) {
      return {
        ts: now,
        sampleCount: 0,
        okCount: 0,
        errorCount: 0,
        errorRate: 0,
        avgLatencyMs: 0,
        p95LatencyMs: 0,
        avgTokensPerSec: null,
        lastModel: null,
        healthScore: 100,
        flags: ['no_samples'],
      };
    }
    const ok = window.filter((s) => s.ok);
    const err = n - ok.length;
    const latencies = window.map((s) => s.latencyMs).sort((a, b) => a - b);
    const avgLatencyMs = latencies.reduce((a, b) => a + b, 0) / n;
    const p95LatencyMs = latencies[Math.min(n - 1, Math.floor(n * 0.95))] ?? latencies[n - 1]!;
    const tps = ok.map((s) => s.tokensPerSec).filter((v): v is number => typeof v === 'number' && v > 0);
    const avgTokensPerSec = tps.length ? tps.reduce((a, b) => a + b, 0) / tps.length : null;
    const flags: string[] = [];
    const errorRate = err / n;
    if (errorRate >= 0.25) flags.push('error_spike');
    if (avgLatencyMs > 45_000) flags.push('slow_avg');
    if (p95LatencyMs > 90_000) flags.push('slow_p95');
    if (avgTokensPerSec != null && avgTokensPerSec < 5) flags.push('low_throughput');

    let healthScore = 100;
    healthScore -= Math.round(errorRate * 50);
    healthScore -= avgLatencyMs > 30_000 ? 15 : avgLatencyMs > 15_000 ? 8 : 0;
    healthScore -= flags.includes('low_throughput') ? 10 : 0;
    healthScore = Math.max(0, Math.min(100, healthScore - flags.length * 5));

    return {
      ts: now,
      sampleCount: n,
      okCount: ok.length,
      errorCount: err,
      errorRate,
      avgLatencyMs,
      p95LatencyMs,
      avgTokensPerSec,
      lastModel: window[window.length - 1]?.model ?? null,
      healthScore,
      flags,
    };
  }
}

export const llmMetrics = new LlmMetricsStore();

export function recordLlmCall(sample: LlmCallSample): void {
  llmMetrics.record(sample);
}

export function getLlmVitals(now?: number): LlmVitals {
  return llmMetrics.snapshot(now);
}

/** Speakable company-channel line from Chief Watch Officer. */
export function formatLlmVitalsForChannel(v: LlmVitals): string {
  if (v.sampleCount === 0) {
    return 'LLM vitals: no Ollama samples in the last 15m — waiting on the next chat round.';
  }
  const tps =
    v.avgTokensPerSec != null ? `${v.avgTokensPerSec.toFixed(1)} tok/s` : 'tok/s n/a';
  const model = v.lastModel ? `model=${v.lastModel}` : 'model=?';
  const flags = v.flags.length ? ` · flags=${v.flags.join(',')}` : '';
  return (
    `LLM vitals → Chief of Staff. Score ${v.healthScore}/100 · ` +
    `n=${v.sampleCount} err=${(v.errorRate * 100).toFixed(0)}% · ` +
    `avg ${Math.round(v.avgLatencyMs)}ms p95 ${Math.round(v.p95LatencyMs)}ms · ${tps} · ${model}${flags}`
  );
}
