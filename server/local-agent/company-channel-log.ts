/**
 * Append-only company-channel persistence.
 * Every OfficeChat push lands as one JSONL line — never truncated.
 *
 * Path:
 *   - Active workspace root when locked (repo mode)
 *   - Else active office realm logs dir (`~/.agent-office-3d/realms/<id>/logs`)
 *   - Else `<repo>/logs/company-channel.jsonl` (legacy fallback)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveRepoRoot } from '../core/repo-root.ts';
import type { OfficeChatMessage } from './office-chat.ts';
import { getActiveRealmLogsDir } from './office-realm.ts';

export const CHANNEL_LOG_FILENAME = 'company-channel.jsonl';

/** Repo root of dodat-agent-office-3d (bundle-stable via `resolveRepoRoot`). */
export function defaultRepoRoot(): string {
  return resolveRepoRoot();
}

/** Directory that holds the JSONL file. */
export function resolveChannelLogDir(workspaceRoot: string | null, repoRoot = defaultRepoRoot()): string {
  const ws = workspaceRoot?.trim();
  if (ws) return path.resolve(ws);
  const realmLogs = getActiveRealmLogsDir();
  if (realmLogs) return realmLogs;
  return path.join(path.resolve(repoRoot), 'logs');
}

export function resolveChannelLogPath(workspaceRoot: string | null, repoRoot = defaultRepoRoot()): string {
  return path.join(resolveChannelLogDir(workspaceRoot, repoRoot), CHANNEL_LOG_FILENAME);
}

/** Disk record — author and relay are separate fields for history / triage. */
export interface ChannelLogRecord {
  id: string;
  ts: number;
  iso: string;
  kind: string;
  channel: string;
  tags: string[];
  author: { id: string; name: string };
  relay: { via: string; label: string } | null;
  text: string;
  emote: string | null;
  face: string;
  color: string;
  assignTo?: string;
}

export function toChannelLogRecord(m: OfficeChatMessage): ChannelLogRecord {
  return {
    id: m.id,
    ts: m.ts,
    iso: new Date(m.ts).toISOString(),
    kind: m.kind,
    channel: m.channel,
    tags: [...m.tags],
    author: { id: m.fromId, name: m.from },
    relay: m.relayVia
      ? { via: m.relayVia, label: m.relayLabel ?? m.relayVia }
      : null,
    text: m.text,
    emote: m.emote ?? null,
    face: m.face,
    color: m.color,
    assignTo: m.assignTo,
  };
}

/** Append one message; creates parent dir as needed. Never truncates the log. */
export async function appendChannelMessage(
  message: OfficeChatMessage,
  workspaceRoot: string | null,
  repoRoot = defaultRepoRoot(),
): Promise<string> {
  const file = resolveChannelLogPath(workspaceRoot, repoRoot);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const line = `${JSON.stringify(toChannelLogRecord(message))}\n`;
  await fs.appendFile(file, line, 'utf8');
  return file;
}

/**
 * Read the append-only log (newest `limit` records). Missing file → empty list.
 * Never truncates or rewrites the file.
 */
export async function readChannelLog(
  workspaceRoot: string | null,
  repoRoot = defaultRepoRoot(),
  limit = 500,
): Promise<{ path: string; records: ChannelLogRecord[] }> {
  const file = resolveChannelLogPath(workspaceRoot, repoRoot);
  let raw = '';
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return { path: file, records: [] };
    throw err;
  }
  const records: ChannelLogRecord[] = [];
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      records.push(JSON.parse(t) as ChannelLogRecord);
    } catch {
      /* skip corrupt line */
    }
  }
  const capped = limit > 0 && records.length > limit ? records.slice(-limit) : records;
  return { path: file, records: capped };
}
