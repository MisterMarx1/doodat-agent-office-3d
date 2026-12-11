import { describe, expect, it } from 'vitest';
import {
  BOARD_DODAT_BRAND,
  BOARD_DODAT_SUBTITLE,
  BOARD_HEADER,
  BOARD_HEADER_GREEN,
  BOARD_HEADER_WHITE,
  BOARD_NO_WORKSPACE,
  formatLogoSubtitle,
  resolveBoardLabels,
} from './textures.ts';

describe('chalkboard board labels (3 states)', () => {
  it('true default / no stored dodat choice: Mission Control + no workspace', () => {
    // workMode `repo` with no path = applied bootPreference `default` (or no preference)
    expect(resolveBoardLabels('repo', null)).toEqual({
      kind: 'default',
      line1: "Matt's Mission Control",
      line2: 'no workspace',
    });
    expect(resolveBoardLabels(undefined, null)).toEqual({
      kind: 'default',
      line1: BOARD_HEADER,
      line2: BOARD_NO_WORKSPACE,
    });
    expect(BOARD_HEADER_GREEN).toBe("Matt's Mission");
    expect(BOARD_HEADER_WHITE).toBe(' Control');
  });

  it('stored boot choice dodat (workMode dodat, no repo): Dodat brand', () => {
    const labels = resolveBoardLabels('dodat', null);
    expect(labels).toEqual({
      kind: 'dodat',
      line1: `online → ${BOARD_DODAT_BRAND}`,
      line2: BOARD_DODAT_SUBTITLE,
    });
    expect(labels.line1).toBe('online → dodat');
    expect(labels.line2).toBe('dodat.ai');
  });

  it('local repo connected: Mission Control + repo basename', () => {
    expect(resolveBoardLabels('repo', String.raw`C:\coding\other-project`)).toEqual({
      kind: 'repo',
      line1: "Matt's Mission Control",
      line2: 'other-project',
    });
    // Locked path wins even if boot preference / workMode is dodat
    expect(resolveBoardLabels('dodat', 'C:/coding/dodat-agent-office-3d')).toEqual({
      kind: 'repo',
      line1: BOARD_HEADER,
      line2: 'dodat-agent-office-3d',
    });
    expect(formatLogoSubtitle('/Users/me/work/demo/')).toBe('demo');
  });

  it('formatLogoSubtitle helpers stay stable', () => {
    expect(formatLogoSubtitle(null)).toBe(BOARD_NO_WORKSPACE);
    expect(formatLogoSubtitle('')).toBe(BOARD_NO_WORKSPACE);
    expect(BOARD_NO_WORKSPACE).toBe('no workspace');
  });
});
