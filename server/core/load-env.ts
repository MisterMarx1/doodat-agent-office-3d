/**
 * Minimal .env loader (no dotenv dependency).
 * Only sets keys that are not already in process.env.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveRepoRoot } from './repo-root.ts';

export function loadEnvFile(filePath: string): void {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return;
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!key || process.env[key] !== undefined) continue;
    process.env[key] = val;
  }
}

/** Load repo-root `.env` when running the local service (source or dist-server bundle). */
export function loadRepoEnv(): void {
  const root = resolveRepoRoot();
  loadEnvFile(path.join(root, '.env'));
}
