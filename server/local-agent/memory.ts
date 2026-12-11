/**
 * OpenHarness-style persistent memory (MEMORY.md).
 *
 * HKUDS/OpenHarness keeps cross-session knowledge in MEMORY.md and injects it into
 * the agent context. We reuse that file convention in the Node Ollama harness —
 * not the Python runtime — so pool agents remember prior work across tasks.
 *
 * Layout (under workspace):
 *   MEMORY.md                 — shared crew notes
 *   agents/<id>/MEMORY.md     — per-pool-agent notes (Coder / Watcher / Reviewer)
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_INJECT_CHARS = 4_000;
const MAX_FILE_CHARS = 24_000;

function agentMemoryPath(workspaceRoot: string, agentId: string): string {
  const safe = agentId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(workspaceRoot, 'agents', safe, 'MEMORY.md');
}

function sharedMemoryPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, 'MEMORY.md');
}

async function readTrimmed(file: string): Promise<string> {
  try {
    const text = await fs.readFile(file, 'utf8');
    return text.trim();
  } catch {
    return '';
  }
}

/** Load shared + per-agent memory for system-prompt injection. */
export async function loadAgentMemory(
  workspaceRoot: string,
  agentId?: string,
): Promise<{ shared: string; personal: string; combined: string }> {
  const shared = await readTrimmed(sharedMemoryPath(workspaceRoot));
  const personal = agentId ? await readTrimmed(agentMemoryPath(workspaceRoot, agentId)) : '';
  const parts = [
    shared ? `### Shared crew memory (MEMORY.md)\n${shared}` : '',
    personal ? `### Your personal memory\n${personal}` : '',
  ].filter(Boolean);
  const combined = parts.join('\n\n').slice(0, MAX_INJECT_CHARS);
  return { shared, personal, combined };
}

/** Append a short lesson/outcome after a task (OpenHarness persistent memory). */
export async function appendAgentMemory(
  workspaceRoot: string,
  agentId: string,
  entry: { task: string; summary: string; ok: boolean },
): Promise<void> {
  const file = agentMemoryPath(workspaceRoot, agentId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  let existing = await readTrimmed(file);
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const line = `- **${stamp}** (${entry.ok ? 'ok' : 'fail'}) ${entry.task.slice(0, 80)} → ${entry.summary.slice(0, 160)}`;
  const next = existing ? `${existing}\n${line}\n` : `# Memory — ${agentId}\n\n${line}\n`;
  const clipped = next.length > MAX_FILE_CHARS ? next.slice(next.length - MAX_FILE_CHARS) : next;
  await fs.writeFile(file, clipped, 'utf8');

  // Seed shared MEMORY.md once so the crew has a place to write lasting notes.
  const shared = sharedMemoryPath(workspaceRoot);
  try {
    await fs.access(shared);
  } catch {
    await fs.writeFile(
      shared,
      '# Crew memory\n\nShared notes for Coder / Watcher / Reviewer. Prefer short bullets.\n',
      'utf8',
    );
  }
}
