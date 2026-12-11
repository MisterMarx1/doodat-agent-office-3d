/**
 * App bundler settings (replaces vite.config.ts).
 * Used by scripts/build-app.mjs, scripts/dev-app.mjs, and tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, effectivePort, readConfig } from './paths.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const APP_DEV_PORT = 5173;
export const APP_ENTRY = path.join(ROOT, 'src', 'main.tsx');
export const PUBLIC_DIR = path.join(ROOT, 'public');

/** Port of the local service the UI proxies /api and /ws to. */
export function servicePortForDev() {
  try {
    return effectivePort(readConfig());
  } catch {
    return DEFAULT_PORT;
  }
}

/**
 * @param {'local' | 'pages'} mode
 * @param {{ command?: 'serve' | 'build' }} [opts]
 */
export function resolveAppConfig(mode = 'local', opts = {}) {
  const isPages = mode === 'pages';
  const command = opts.command ?? 'build';
  const servicePort = command === 'serve' && !isPages ? servicePortForDev() : DEFAULT_PORT;
  return {
    mode: isPages ? 'pages' : 'local',
    base: isPages ? '/agent-office-3d/' : '/',
    outDir: isPages ? 'dist-pages' : 'dist',
    deployTarget: isPages ? 'pages' : 'local',
    servicePort,
    proxy: {
      api: `http://127.0.0.1:${servicePort}`,
      ws: `ws://127.0.0.1:${servicePort}`,
    },
    appVersion: readPackageVersion(),
  };
}

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : '0.1.0';
  } catch {
    return '0.1.0';
  }
}
