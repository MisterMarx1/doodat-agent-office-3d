/**
 * Conflict-resolution charter — generated artifact (same family as JOB.md).
 * Chief Ethics Officer + ad-hoc committee deliberate under these laws;
 * Chief of Staff must still sign off before a ruling takes effect.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ETHICS_OFFICER_ID, ETHICS_OFFICER_NAME } from './pool.ts';

export const CONFLICT_CHARTER_FILENAME = 'CONFLICT-RESOLUTION-CHARTER.md';

export function conflictCharterPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, 'agents', ETHICS_OFFICER_ID, CONFLICT_CHARTER_FILENAME);
}

/** Stable generated markdown — regenerate when sources change. */
export function buildConflictCharterMarkdown(opts: { generatedAt?: string } = {}): string {
  const stamp = opts.generatedAt ?? 'runtime';
  return `# Conflict-Resolution Charter

> Auto-generated office law for board-edit disputes. Do not hand-edit; regenerates with job descriptions.
> Generated: ${stamp}
> Owner: **${ETHICS_OFFICER_NAME}** (\`${ETHICS_OFFICER_ID}\`)
> Finalizer: **Chief of Staff** (mandatory sign-off — cannot be skipped)

## Scope

Applies when two or more conflicting edits hit the same office board
(Mission Control chalkboard, Shift Board, or any future board) at the same moment
via chat, Grok Build relay, or direct UI click.

## Forbidden resolutions

1. **No last-write-wins.** Simultaneous conflicting patches must not auto-apply by timestamp.
2. **No Matthew confirmation prompt.** The Founder & CEO is not interrupted with a modal.
3. **No silent drop.** Both proposals stay visible until a finalized decision.

## Process

1. **Intake** — Conflict lands with the ${ETHICS_OFFICER_NAME} (skips Chief of Staff triage).
2. **Committee** — Referee forms an ad-hoc committee from available (idle) agents who are
   not authors of the conflicting edits. Prefer diverse specialties; size 2–4.
3. **Deliberation** — Committee applies the Decision Laws below and produces a **recommendation**
   (which proposal wins) plus short reasoning citing charter articles.
4. **Chief of Staff sign-off** — The referee's ruling is a **recommendation only**.
   The Chief of Staff must **approve**, **reject**, or **send back for reconsideration**.
   Sign-off cannot be skipped. Only **approve** finalizes and applies the winning edit.
5. **Log** — Company channel records both the referee recommendation and the Chief of Staff decision.

## Decision Laws

### Article A — Safety of workspace lock
Prefer the edit that keeps a valid locked workspace when live agent loops are running,
unless the clear/unlock is explicit and both sides agree intent.

### Article B — Mode coherence
Prefer Mission Control / dodat transitions that match an explicit operator intent
(chat phrase or UI label) over an implied side-effect.

### Article C — Workload honesty (Shift Board)
Prefer shift-board allocations that sum to 100% and reflect observed busy/idle crew
over speculative reweights that starve an active specialty.

### Article D — Source parity
Chat, Grok Build (via Matthew permission), and UI clicks are equal-rank input paths.
No source wins by privilege alone.

### Article E — Least disruption
When Articles A–D tie, prefer the proposal closer to the board's pre-conflict state.

### Article F — Reconsideration
On Chief of Staff **reconsider**, the committee reconvenes with the CoS note as new
context; the prior recommendation is vacated until a fresh ruling and sign-off.

## Channel log format

- Referee line: recommendation, winning source, charter articles cited, committee names.
- Chief of Staff line: approve | reject | reconsider, and final effect (applied / held / vacated).
`;
}

export async function writeConflictCharter(workspaceRoot: string): Promise<string> {
  const file = conflictCharterPath(workspaceRoot);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const md = buildConflictCharterMarkdown({ generatedAt: 'runtime' });
  try {
    const prev = await fs.readFile(file, 'utf8');
    if (prev === md) return file;
  } catch {
    /* create */
  }
  await fs.writeFile(file, md, 'utf8');
  return file;
}

export async function readConflictCharter(workspaceRoot: string): Promise<string> {
  try {
    return (await fs.readFile(conflictCharterPath(workspaceRoot), 'utf8')).trim();
  } catch {
    return buildConflictCharterMarkdown().trim();
  }
}
