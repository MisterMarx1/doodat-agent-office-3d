import { describe, expect, it } from 'vitest';
import { parseFounderIntents, wantsQualityAudit } from '../server/local-agent/founder-intents.ts';

describe('parseFounderIntents', () => {
  it('detects quality audit phrasing', () => {
    expect(wantsQualityAudit("How's the chat going? Give me a status report on channel health")).toBe(true);
    expect(wantsQualityAudit('any leaks, emoji issues, or agents not responding')).toBe(true);
    expect(wantsQualityAudit('Ship the landing copy')).toBe(false);
  });

  it('extracts workspace + quality together without dropping either', () => {
    const intents = parseFounderIntents(
      String.raw`Lock C:\coding\other-project and give me a status report on channel health, any leaks, emoji issues.`,
    );
    expect(intents.workspace.action).toBe('set');
    if (intents.workspace.action === 'set') {
      expect(intents.workspace.path.toLowerCase()).toContain('other-project');
    }
    expect(intents.qualityAudit).toBe(true);
    // Audit alone should not force a coder specialty task.
    expect(intents.wantsTask).toBe(false);
  });

  it('quality-only founder asks do not require a workspace lock', () => {
    const intents = parseFounderIntents(
      "How's the chat going? Give me a status report on channel health, any leaks, emoji issues, or agents not responding.",
    );
    expect(intents.workspace.action).toBe('none');
    expect(intents.qualityAudit).toBe(true);
    expect(intents.wantsTask).toBe(false);
  });
});
