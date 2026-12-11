import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHANNEL_LOG_FILENAME } from '../server/local-agent/company-channel-log.ts';
import { resolveChannelLogDir } from '../server/local-agent/company-channel-log.ts';
import {
  bootstrapOfficeRealms,
  createFreshOfficeRealm,
  getActiveRealmLogsDir,
  listOfficeRealms,
  renameActiveOfficeRealm,
  setActiveRealmLogsDir,
  suggestRealmNameFromChannelText,
  switchOfficeRealm,
} from '../server/local-agent/office-realm.ts';

const prevHome = process.env.AGENT_OFFICE_HOME;
let tmpHome = '';
let tmpRepo = '';

beforeEach(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-realm-home-'));
  tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-realm-repo-'));
  process.env.AGENT_OFFICE_HOME = tmpHome;
  setActiveRealmLogsDir(null);
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.AGENT_OFFICE_HOME;
  else process.env.AGENT_OFFICE_HOME = prevHome;
  setActiveRealmLogsDir(null);
  fs.rmSync(tmpHome, { recursive: true, force: true });
  fs.rmSync(tmpRepo, { recursive: true, force: true });
});

describe('office realms', () => {
  it('suggests a name from chat text', () => {
    const name = suggestRealmNameFromChannelText(
      ['Taking a quiet beat', 'Team — status on dodat.ai security hardening and rename'],
      Date.parse('2026-12-11T12:00:00Z'),
    );
    expect(name).toMatch(/dodat\.ai|security|rename/i);
    expect(name).toMatch(/Dec/);
  });

  it('bootstraps a fresh realm when no legacy logs', async () => {
    const meta = await bootstrapOfficeRealms({ repoRoot: tmpRepo });
    expect(meta.id).toMatch(/^realm-/);
    expect(getActiveRealmLogsDir()).toBe(path.join(tmpHome, 'realms', meta.id, 'logs'));
    expect(resolveChannelLogDir(null, tmpRepo)).toBe(getActiveRealmLogsDir());
    const listed = listOfficeRealms();
    expect(listed.activeId).toBe(meta.id);
    expect(listed.realms).toHaveLength(1);
  });

  it('migrates legacy repo logs into the first realm', async () => {
    const legacy = path.join(tmpRepo, 'logs');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(
      path.join(legacy, CHANNEL_LOG_FILENAME),
      `${JSON.stringify({ text: 'Founder asked for sandbox escape audit on dodat.ai' })}\n`,
      'utf8',
    );
    const meta = await bootstrapOfficeRealms({ repoRoot: tmpRepo });
    expect(meta.name).toMatch(/sandbox|dodat|audit/i);
    const migrated = fs.readFileSync(path.join(getActiveRealmLogsDir()!, CHANNEL_LOG_FILENAME), 'utf8');
    expect(migrated).toMatch(/sandbox escape/);
  });

  it('fresh realm has empty history and switch restores the other', async () => {
    const first = await bootstrapOfficeRealms({ repoRoot: tmpRepo });
    fs.writeFileSync(
      path.join(getActiveRealmLogsDir()!, CHANNEL_LOG_FILENAME),
      `${JSON.stringify({ text: 'day one continuity' })}\n`,
      'utf8',
    );
    const fresh = await createFreshOfficeRealm('Clean slate');
    expect(fresh.name).toBe('Clean slate');
    expect(fs.readFileSync(path.join(getActiveRealmLogsDir()!, CHANNEL_LOG_FILENAME), 'utf8')).toBe('');
    await switchOfficeRealm(first.id);
    expect(fs.readFileSync(path.join(getActiveRealmLogsDir()!, CHANNEL_LOG_FILENAME), 'utf8')).toMatch(
      /day one continuity/,
    );
    const renamed = await renameActiveOfficeRealm('Security sprint · Dec 11');
    expect(renamed.name).toBe('Security sprint · Dec 11');
    expect(listOfficeRealms().realms.find((r) => r.id === first.id)?.name).toBe('Security sprint · Dec 11');
  });
});
