/**
 * WoW-style office realms — named durable continuity for the crew.
 *
 * Each realm owns its own `logs/company-channel.jsonl` + `agent-events.jsonl`
 * under `AGENT_OFFICE_HOME/realms/<id>/` (default `~/.agent-office-3d/realms`).
 *
 * Closing the app is safe: switch back to the same realm tomorrow, or spawn
 * a fresh one with empty history.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveRepoRoot } from '../core/repo-root.ts';

/** Keep local to avoid import cycles with company-channel-log / agent-event-store. */
const CHANNEL_LOG_FILENAME = 'company-channel.jsonl';
const AGENT_EVENTS_FILENAME = 'agent-events.jsonl';

export interface OfficeRealmMeta {
  id: string;
  name: string;
  createdAt: number;
  lastOpenedAt: number;
  /** Optional hint stored with the realm (not always re-applied). */
  workMode?: 'repo' | 'dodat';
  workspace?: string | null;
}

interface RealmIndex {
  version: 1;
  activeId: string | null;
  realms: OfficeRealmMeta[];
}

let activeLogsDir: string | null = null;

export function officeDataDir(): string {
  const override = process.env.AGENT_OFFICE_HOME?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), '.agent-office-3d');
}

export function realmsRoot(): string {
  return path.join(officeDataDir(), 'realms');
}

function indexPath(): string {
  return path.join(realmsRoot(), 'index.json');
}

export function getActiveRealmLogsDir(): string | null {
  return activeLogsDir;
}

export function setActiveRealmLogsDir(dir: string | null): void {
  activeLogsDir = dir ? path.resolve(dir) : null;
}

function realmDir(id: string): string {
  return path.join(realmsRoot(), id);
}

export function realmLogsDir(id: string): string {
  return path.join(realmDir(id), 'logs');
}

function emptyIndex(): RealmIndex {
  return { version: 1, activeId: null, realms: [] };
}

function readIndexSync(): RealmIndex {
  try {
    const raw = fs.readFileSync(indexPath(), 'utf8');
    const parsed = JSON.parse(raw) as RealmIndex;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.realms)) return emptyIndex();
    return {
      version: 1,
      activeId: typeof parsed.activeId === 'string' ? parsed.activeId : null,
      realms: parsed.realms.filter((r) => r && typeof r.id === 'string' && typeof r.name === 'string'),
    };
  } catch {
    return emptyIndex();
  }
}

async function writeIndex(idx: RealmIndex): Promise<void> {
  await fsp.mkdir(realmsRoot(), { recursive: true });
  const tmp = `${indexPath()}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(idx, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, indexPath());
}

function slugId(): string {
  return `realm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Short human title from recent channel lines (or a dated fallback). */
export function suggestRealmNameFromChannelText(texts: string[], now = Date.now()): string {
  const date = new Date(now).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  for (const raw of texts) {
    const t = String(raw ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (t.length < 12) continue;
    if (/^(taking a quiet|copy,|listening|watching|on it)/i.test(t)) continue;
    const cut = t.length > 48 ? `${t.slice(0, 45).trim()}…` : t;
    return `${cut} · ${date}`;
  }
  return `Office · ${date}`;
}

async function ensureRealmDirs(id: string): Promise<string> {
  const logs = realmLogsDir(id);
  await fsp.mkdir(logs, { recursive: true });
  return logs;
}

async function copyIfExists(src: string, dest: string): Promise<boolean> {
  try {
    await fsp.copyFile(src, dest);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return false;
    throw err;
  }
}

async function readLastChannelTexts(logFile: string, limit = 12): Promise<string[]> {
  try {
    const raw = await fsp.readFile(logFile, 'utf8');
    const lines = raw.split('\n').filter((l) => l.trim());
    const out: string[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      try {
        const rec = JSON.parse(lines[i]!) as { text?: string };
        if (rec.text) out.push(rec.text);
      } catch {
        /* skip */
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Boot hook: ensure an active realm exists. Migrates legacy `<repo>/logs`
 * into the first realm when present so continuity is not lost.
 */
export async function bootstrapOfficeRealms(opts: { repoRoot?: string } = {}): Promise<OfficeRealmMeta> {
  await fsp.mkdir(realmsRoot(), { recursive: true });
  let idx = readIndexSync();
  const repoRoot = opts.repoRoot ?? resolveRepoRoot();
  const legacyLogs = path.join(repoRoot, 'logs');
  const legacyChannel = path.join(legacyLogs, CHANNEL_LOG_FILENAME);
  const legacyEvents = path.join(legacyLogs, AGENT_EVENTS_FILENAME);

  if (idx.activeId && idx.realms.some((r) => r.id === idx.activeId)) {
    const active = idx.realms.find((r) => r.id === idx.activeId)!;
    await ensureRealmDirs(active.id);
    active.lastOpenedAt = Date.now();
    await writeIndex(idx);
    setActiveRealmLogsDir(realmLogsDir(active.id));
    return active;
  }

  // Prefer migrating legacy repo logs into a named realm once.
  let legacyHasData = false;
  try {
    const st = await fsp.stat(legacyChannel);
    legacyHasData = st.isFile() && st.size > 0;
  } catch {
    legacyHasData = false;
  }

  const id = slugId();
  const logs = await ensureRealmDirs(id);
  if (legacyHasData) {
    await copyIfExists(legacyChannel, path.join(logs, CHANNEL_LOG_FILENAME));
    await copyIfExists(legacyEvents, path.join(logs, AGENT_EVENTS_FILENAME));
  }
  const texts = await readLastChannelTexts(path.join(logs, CHANNEL_LOG_FILENAME));
  const name = legacyHasData
    ? suggestRealmNameFromChannelText(texts)
    : `Fresh Office · ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  // Existing installs previously always booted dodat — seed stored preference once.
  try {
    const { readOfficeBootPreference, writeOfficeBootPreference } = await import('./office-boot.ts');
    if (legacyHasData && readOfficeBootPreference() === 'default') {
      const bootFile = path.join(officeDataDir(), 'boot-preference.json');
      const existed = await fsp.access(bootFile).then(() => true).catch(() => false);
      if (!existed) await writeOfficeBootPreference('dodat');
    }
  } catch {
    /* boot preference optional at migrate time */
  }
  const now = Date.now();
  const meta: OfficeRealmMeta = { id, name, createdAt: now, lastOpenedAt: now, workMode: 'dodat' };
  idx = { version: 1, activeId: id, realms: [meta, ...idx.realms.filter((r) => r.id !== id)] };
  await writeIndex(idx);
  await fsp.writeFile(path.join(realmDir(id), 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  setActiveRealmLogsDir(logs);
  return meta;
}

export function listOfficeRealms(): { activeId: string | null; realms: OfficeRealmMeta[] } {
  const idx = readIndexSync();
  const realms = [...idx.realms].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  return { activeId: idx.activeId, realms };
}

export function getActiveOfficeRealm(): OfficeRealmMeta | null {
  const idx = readIndexSync();
  if (!idx.activeId) return null;
  return idx.realms.find((r) => r.id === idx.activeId) ?? null;
}

/** Create empty realm and make it active. */
export async function createFreshOfficeRealm(name?: string): Promise<OfficeRealmMeta> {
  const idx = readIndexSync();
  const id = slugId();
  const logs = await ensureRealmDirs(id);
  const now = Date.now();
  const meta: OfficeRealmMeta = {
    id,
    name:
      name?.trim() ||
      `Fresh Office · ${new Date(now).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`,
    createdAt: now,
    lastOpenedAt: now,
    workMode: 'dodat',
  };
  idx.realms.unshift(meta);
  idx.activeId = id;
  await writeIndex(idx);
  await fsp.writeFile(path.join(realmDir(id), 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  // Touch empty logs so paths exist
  await fsp.writeFile(path.join(logs, CHANNEL_LOG_FILENAME), '', 'utf8');
  await fsp.writeFile(path.join(logs, AGENT_EVENTS_FILENAME), '', 'utf8');
  setActiveRealmLogsDir(logs);
  return meta;
}

/** Switch active realm (must already exist). */
export async function switchOfficeRealm(id: string): Promise<OfficeRealmMeta> {
  const idx = readIndexSync();
  const meta = idx.realms.find((r) => r.id === id);
  if (!meta) throw new Error(`unknown realm: ${id}`);
  await ensureRealmDirs(id);
  meta.lastOpenedAt = Date.now();
  idx.activeId = id;
  await writeIndex(idx);
  await fsp.writeFile(path.join(realmDir(id), 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  setActiveRealmLogsDir(realmLogsDir(id));
  return meta;
}

/**
 * Rename the active realm (e.g. from chat summary before signing off).
 * If `name` omitted, derive from recent channel lines.
 */
export async function renameActiveOfficeRealm(name?: string): Promise<OfficeRealmMeta> {
  const idx = readIndexSync();
  if (!idx.activeId) throw new Error('no active realm');
  const meta = idx.realms.find((r) => r.id === idx.activeId);
  if (!meta) throw new Error('active realm missing from index');
  let next = name?.trim();
  if (!next) {
    const texts = await readLastChannelTexts(path.join(realmLogsDir(meta.id), CHANNEL_LOG_FILENAME));
    next = suggestRealmNameFromChannelText(texts);
  }
  meta.name = next;
  meta.lastOpenedAt = Date.now();
  await writeIndex(idx);
  await fsp.writeFile(path.join(realmDir(meta.id), 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  return meta;
}
