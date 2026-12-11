/**
 * Stored office boot preference (separate from true default).
 *
 * True default (no stored choice) = Mission Control / repo mode with no path.
 * Stored choice `dodat` = boot into dodat live-site mode (Dodat brand on the board).
 * Can be changed anytime via API / Settings.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { officeDataDir } from './office-realm.ts';

export type OfficeBootPreference = 'default' | 'dodat';

interface BootFile {
  version: 1;
  preference: OfficeBootPreference;
}

function bootPath(): string {
  return path.join(officeDataDir(), 'boot-preference.json');
}

export function readOfficeBootPreference(): OfficeBootPreference {
  try {
    const raw = fs.readFileSync(bootPath(), 'utf8');
    const parsed = JSON.parse(raw) as BootFile;
    if (parsed?.preference === 'dodat' || parsed?.preference === 'default') return parsed.preference;
  } catch {
    /* no file = true default */
  }
  return 'default';
}

export async function writeOfficeBootPreference(preference: OfficeBootPreference): Promise<OfficeBootPreference> {
  const next: OfficeBootPreference = preference === 'dodat' ? 'dodat' : 'default';
  await fsp.mkdir(officeDataDir(), { recursive: true });
  const body: BootFile = { version: 1, preference: next };
  const tmp = `${bootPath()}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, bootPath());
  return next;
}

/** Map stored boot preference → runtime work mode when no workspace is locked. */
export function workModeFromBootPreference(pref: OfficeBootPreference): 'repo' | 'dodat' {
  return pref === 'dodat' ? 'dodat' : 'repo';
}
