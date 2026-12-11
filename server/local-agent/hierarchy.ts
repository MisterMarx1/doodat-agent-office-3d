/**
 * Hierarchy facade entry — layered architecture lives under `./hierarchy/`.
 *
 *   graph.ts      → org tree as data + queries
 *   policy.ts     → authorization (whisper / block / escalation paths)
 *   handlers/*    → whispers, escalation, conflict, standby failover
 *   facade.ts     → DI composition + stable flat API
 *
 * Org chart:
 * Founder & CEO → Chief of Staff →
 *   Chief Ethics Officer · Chief Watch Officer · C-suite six →
 *   Coder · Watcher · Reviewer
 *
 * External consumers should import from this file only.
 */
export * from './hierarchy/index.ts';
