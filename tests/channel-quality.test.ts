import { describe, expect, it } from 'vitest';
import {
  looksLikeRawToolCallDump,
  spotCheckMessage,
} from '../server/local-agent/channel-quality.ts';
import { qualityGate } from '../server/local-agent/office-chat.ts';

describe('looksLikeRawToolCallDump', () => {
  it('catches the probe_dodat JSON Matthew saw in company chat', () => {
    const leaked = `{ "name": "probe_dodat", "arguments": { "url": "https://dodat.ai/docs" } }`;
    expect(looksLikeRawToolCallDump(leaked)).toBe(true);
    expect(qualityGate(leaked).ok).toBe(false);
    if (!qualityGate(leaked).ok) {
      expect(qualityGate(leaked).reason).toBe('raw tool-call dump');
    }
  });

  it('catches fenced json tool stubs and json-labeled blobs', () => {
    const fenced = '```json\n{"name":"probe_dodat","arguments":{"url":"https://dodat.ai"}}\n```';
    expect(looksLikeRawToolCallDump(fenced)).toBe(true);
    expect(qualityGate(fenced).ok).toBe(false);

    const labeled = 'json { "name": "read_file", "arguments": { "path": "README.md" } }';
    expect(looksLikeRawToolCallDump(labeled)).toBe(true);
    expect(qualityGate(labeled).ok).toBe(false);
  });

  it('catches other known tools and nested function shapes', () => {
    expect(
      looksLikeRawToolCallDump(
        '{"name":"write_file","arguments":{"path":"a.ts","content":"x"}}',
      ),
    ).toBe(true);
    expect(
      looksLikeRawToolCallDump(
        '{"name":"finish_task","arguments":{"summary":"done probing"}}',
      ),
    ).toBe(true);
    expect(
      looksLikeRawToolCallDump(
        '{"function":{"name":"delegate_task","arguments":{"task":"check docs"}}}',
      ),
    ).toBe(true);
  });

  it('allows normal human progress lines', () => {
    expect(looksLikeRawToolCallDump('Done — probed docs, title looks fine.')).toBe(false);
    expect(qualityGate('Done — probed docs, title looks fine.').ok).toBe(true);
    expect(looksLikeRawToolCallDump('Checking https://dodat.ai/docs next.')).toBe(false);
    // Mentioning a tool by name in prose is fine without the JSON shape.
    expect(looksLikeRawToolCallDump('I will use probe_dodat on the docs page.')).toBe(false);
  });
});

describe('spotCheckMessage tool_dump', () => {
  it('flags raw tool dumps as high-severity tool_dump findings', () => {
    const findings = spotCheckMessage({
      id: 'm1',
      fromId: 'pool-watcher',
      text: '{ "name": "probe_dodat", "arguments": { "url": "https://dodat.ai/docs" } }',
      face: '👀',
      kind: 'say',
      tags: ['relay'],
    });
    expect(findings.some((f) => f.kind === 'tool_dump' && f.severity === 'high')).toBe(true);
  });
});
