/**
 * Dev hot-reload entry — esbuild watches this chunk separately from the HTTP shell.
 * Swapping this module updates local-agent behaviour without killing the process
 * (WebSocket / 3D office stay connected).
 */
export { LocalAgentRunner } from './runner.ts';
export type { LocalAgentStatus, TaskRecord } from './runner.ts';
