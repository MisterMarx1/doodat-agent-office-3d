import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  readOfficeBootPreference,
  workModeFromBootPreference,
  writeOfficeBootPreference,
} from '../server/local-agent/office-boot.ts';
import { resolveBoardLabels } from '../src/office/textures.ts';

const prevHome = process.env.AGENT_OFFICE_HOME;
let tmpHome = '';

beforeEach(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-boot-'));
  process.env.AGENT_OFFICE_HOME = tmpHome;
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.AGENT_OFFICE_HOME;
  else process.env.AGENT_OFFICE_HOME = prevHome;
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

describe('office boot preference', () => {
  it('true default with no stored file is Mission Control (repo mode)', () => {
    expect(readOfficeBootPreference()).toBe('default');
    expect(workModeFromBootPreference('default')).toBe('repo');
    expect(resolveBoardLabels(workModeFromBootPreference('default'), null).line1).toBe(
      "Matt's Mission Control",
    );
  });

  it('stored dodat preference maps to Dodat brand on the board', async () => {
    await writeOfficeBootPreference('dodat');
    expect(readOfficeBootPreference()).toBe('dodat');
    const mode = workModeFromBootPreference(readOfficeBootPreference());
    expect(mode).toBe('dodat');
    expect(resolveBoardLabels(mode, null)).toEqual({
      kind: 'dodat',
      line1: 'online → dodat',
      line2: 'dodat.ai',
    });
  });

  it('can switch stored preference back to default anytime', async () => {
    await writeOfficeBootPreference('dodat');
    await writeOfficeBootPreference('default');
    expect(readOfficeBootPreference()).toBe('default');
    expect(resolveBoardLabels(workModeFromBootPreference('default'), null).kind).toBe('default');
  });
});
