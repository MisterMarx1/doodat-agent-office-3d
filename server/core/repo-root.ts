/**
 * Bundle-stable repo root for the local service.
 *
 * Precedence:
 *   1. `AGENT_OFFICE_REPO_ROOT` (explicit override)
 *   2. Detect from `import.meta.url` — `dist-server/*` → parent; `server/*` → grandparent
 *   3. `process.cwd()`
 *
 * Note: `AGENT_OFFICE_HOME` is the **data** directory (`~/.agent-office-3d`), not the
 * git checkout — do not use it here.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export type ResolveRepoRootOpts = {
  /** Module URL to detect from (tests). Default: this file's `import.meta.url`. */
  moduleUrl?: string;
  /** Env map (tests). Default: `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Cwd fallback (tests). Default: `process.cwd()`. */
  cwd?: string;
};

function splitPath(p: string): string[] {
  return path.resolve(p).split(/[/\\]/).filter(Boolean);
}

function joinFromRoot(parts: string[]): string {
  if (process.platform === 'win32') {
    // parts[0] is like "C:" — path.resolve needs a drive + rest.
    if (parts.length === 0) return path.resolve('/');
    return path.resolve(parts[0] + path.sep, ...parts.slice(1));
  }
  return path.resolve('/', ...parts);
}

/**
 * Resolve the dodat-agent-office-3d repository root.
 * Safe when the server is loaded from source (`server/...`) or the esbuild
 * bundle (`dist-server/server.mjs` / `dist-server/local-agent-hot.mjs`).
 */
export function resolveRepoRoot(opts: ResolveRepoRootOpts = {}): string {
  const env = opts.env ?? process.env;
  const override = env.AGENT_OFFICE_REPO_ROOT?.trim();
  if (override) return path.resolve(override);

  const moduleUrl = opts.moduleUrl ?? import.meta.url;
  const filePath = fileURLToPath(moduleUrl);
  const dir = path.dirname(filePath);
  const parts = splitPath(dir);

  const distIdx = parts.lastIndexOf('dist-server');
  if (distIdx >= 0) {
    return joinFromRoot(parts.slice(0, distIdx));
  }

  const serverIdx = parts.lastIndexOf('server');
  if (serverIdx >= 0) {
    return joinFromRoot(parts.slice(0, serverIdx));
  }

  return path.resolve(opts.cwd ?? process.cwd());
}

/** `file://` URL for a path under an imagined layout (unit tests). */
export function fileUrlForLayout(root: string, ...segments: string[]): string {
  return pathToFileURL(path.join(root, ...segments)).href;
}
