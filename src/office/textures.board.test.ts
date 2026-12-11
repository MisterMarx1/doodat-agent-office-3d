import { describe, expect, it } from 'vitest';
import {
  BOARD_HEADER,
  BOARD_HEADER_GREEN,
  BOARD_HEADER_WHITE,
  BOARD_NO_WORKSPACE,
  formatLogoSubtitle,
} from './textures.ts';

describe('Mission Control chalkboard labels', () => {
  it("keeps a fixed Matt's Mission Control header separate from the workspace line", () => {
    expect(BOARD_HEADER_GREEN).toBe("Matt's Mission");
    expect(BOARD_HEADER_WHITE).toBe(' Control');
    expect(BOARD_HEADER).toBe("Matt's Mission Control");
    expect(BOARD_HEADER).not.toContain('Agent Office');
  });

  it('shows the repo basename on the subtitle line', () => {
    expect(formatLogoSubtitle(String.raw`C:\coding\other-project`)).toBe('other-project');
    expect(formatLogoSubtitle('C:/coding/doodat-agent-office-3d')).toBe('doodat-agent-office-3d');
    expect(formatLogoSubtitle('/Users/me/work/demo/')).toBe('demo');
  });

  it('uses a muted placeholder when no workspace is locked', () => {
    expect(formatLogoSubtitle(null)).toBe(BOARD_NO_WORKSPACE);
    expect(formatLogoSubtitle('')).toBe(BOARD_NO_WORKSPACE);
    expect(formatLogoSubtitle('   ')).toBe(BOARD_NO_WORKSPACE);
    expect(BOARD_NO_WORKSPACE).toBe('no workspace');
  });
});
