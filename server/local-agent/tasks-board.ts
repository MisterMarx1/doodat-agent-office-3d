/**
 * Thin task board — Org Studio / SAMS-inspired kanban as markdown.
 *
 * Org Studio (ToomeSauce/org-studio) uses backlog → in-progress → done (+ blocked).
 * SAMS / Axial-style offices surface a Kanban wall in the 3D space; we persist the
 * same lanes in TASKS.md so agents and humans share one board without a new UI kit.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

export type TaskLane = 'backlog' | 'in-progress' | 'blocked' | 'done';

const LANES: TaskLane[] = ['backlog', 'in-progress', 'blocked', 'done'];

function boardPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, 'TASKS.md');
}

const EMPTY_BOARD = `# Task board

## backlog

## in-progress

## blocked

## done
`;

export async function ensureTaskBoard(workspaceRoot: string): Promise<void> {
  const file = boardPath(workspaceRoot);
  try {
    await fs.access(file);
  } catch {
    await fs.writeFile(file, EMPTY_BOARD, 'utf8');
  }
}

export async function readTaskBoard(workspaceRoot: string): Promise<string> {
  await ensureTaskBoard(workspaceRoot);
  try {
    return await fs.readFile(boardPath(workspaceRoot), 'utf8');
  } catch {
    return EMPTY_BOARD;
  }
}

/** Move/add a card: `- [agent] task` under the given lane. */
export async function upsertTaskCard(
  workspaceRoot: string,
  opts: { lane: TaskLane; agent: string; task: string; removeFromOthers?: boolean },
): Promise<void> {
  await ensureTaskBoard(workspaceRoot);
  const file = boardPath(workspaceRoot);
  let text = await fs.readFile(file, 'utf8');
  const card = `- **${opts.agent}**: ${opts.task.replace(/\n/g, ' ').slice(0, 120)}`;
  const needle = opts.task.replace(/\n/g, ' ').slice(0, 80);

  // Drop matching cards from every lane when moving.
  if (opts.removeFromOthers !== false) {
    for (const lane of LANES) {
      text = stripMatchingCards(text, lane, needle);
    }
  }

  text = ensureLane(text, opts.lane);
  text = insertCard(text, opts.lane, card);
  await fs.writeFile(file, text, 'utf8');
}

function ensureLane(text: string, lane: TaskLane): string {
  const heading = `## ${lane}`;
  if (text.includes(heading)) return text;
  return `${text.trimEnd()}\n\n${heading}\n\n`;
}

function stripMatchingCards(text: string, lane: TaskLane, needle: string): string {
  const heading = `## ${lane}`;
  const start = text.indexOf(heading);
  if (start < 0) return text;
  const after = start + heading.length;
  const next = text.slice(after).search(/\n##\s/);
  const end = next < 0 ? text.length : after + next;
  const block = text.slice(after, end);
  const filtered = block
    .split('\n')
    .filter((line) => {
      if (!line.trim().startsWith('-')) return true;
      return !line.toLowerCase().includes(needle.toLowerCase());
    })
    .join('\n');
  return text.slice(0, after) + filtered + text.slice(end);
}

function insertCard(text: string, lane: TaskLane, card: string): string {
  const heading = `## ${lane}`;
  const start = text.indexOf(heading);
  if (start < 0) return `${text.trimEnd()}\n\n${heading}\n\n${card}\n`;
  const insertAt = start + heading.length;
  // Insert after heading line
  const nl = text.indexOf('\n', insertAt);
  const at = nl < 0 ? insertAt : nl + 1;
  return `${text.slice(0, at)}${card}\n${text.slice(at)}`;
}
