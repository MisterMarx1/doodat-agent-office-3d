/**
 * Sandboxed workspace tools for the local Ollama agent.
 * After every write_file, run a syntax/type check before reporting success.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureTaskBoard, upsertTaskCard, type TaskLane } from './tasks-board.ts';

/** Workspace tools only (no delegation). Used by nested sub-agent loops. */
export const WORKSPACE_TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List files and folders in a directory relative to the workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative directory path (default ".")' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a UTF-8 text file from the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a UTF-8 text file in the workspace. Syntax is checked after write.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path' },
          content: { type: 'string', description: 'Full file contents to write' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ground_extractions',
      description:
        'LangExtract-style grounding: given a workspace text file and JSON extractions with verbatim extraction_text, attach character offsets (start/end) for each span. Rejects paraphrases that are not exact substrings.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path to the source text file' },
          extractions: {
            type: 'string',
            description:
              'JSON array of { extraction_class, extraction_text, attributes? }. extraction_text MUST be copied verbatim from the file.',
          },
        },
        required: ['path', 'extractions'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_task_board',
      description:
        'Update the shared TASKS.md kanban (backlog | in-progress | blocked | done). Use when starting, blocking, or finishing work.',
      parameters: {
        type: 'object',
        properties: {
          lane: {
            type: 'string',
            enum: ['backlog', 'in-progress', 'blocked', 'done'],
            description: 'Target lane',
          },
          task: { type: 'string', description: 'Short card text (what the work is)' },
          agent: { type: 'string', description: 'Who owns the card (default: your role title)' },
        },
        required: ['lane', 'task'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'finish_task',
      description: 'Call when the task is complete. Summarize what you did.',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Short summary of the result' },
        },
        required: ['summary'],
      },
    },
  },
] as const;

/** LangGraph / CrewAI-style: parent invokes a child as a tool and gets the result back. */
export const DELEGATE_TASK_DEF = {
  type: 'function',
  function: {
    name: 'delegate_task',
    description:
      'Hand a sub-task to another specialist (Coder, Watcher, or Reviewer) or a temporary helper. ' +
      'Use when the work needs a different role. Returns their summary when they finish.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Clear instructions for the sub-agent' },
        specialty: {
          type: 'string',
          description: 'Preferred specialist: coder | watcher | reviewer | general',
          enum: ['coder', 'watcher', 'reviewer', 'general'],
        },
      },
      required: ['task'],
    },
  },
} as const;

/** Dodat-mode only: probe the live site (HTML/status/vitals). */
export const PROBE_DODAT_DEF = {
  type: 'function',
  function: {
    name: 'probe_dodat',
    description:
      'Probe the live dodat.ai site (or a https URL on that property): status, title, HTML sample, vitals (scripts/images), and console-like hints. Use in dodat mode instead of inventing page content.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Optional https URL (defaults to https://dodat.ai)',
        },
      },
    },
  },
} as const;

/** Full tool list for top-level pool agents (includes delegation). */
export const TOOL_DEFS = [...WORKSPACE_TOOL_DEFS, DELEGATE_TASK_DEF] as const;

/** Tools available at a given delegation depth (depth≥1 cannot re-delegate). */
export function toolDefsForDepth(depth: number): readonly (typeof WORKSPACE_TOOL_DEFS)[number][] | typeof TOOL_DEFS {
  return depth > 0 ? WORKSPACE_TOOL_DEFS : TOOL_DEFS;
}

/**
 * Tools for a loop given depth + work mode.
 * In dodat mode, agents get `probe_dodat` so they can actually load live vitals.
 */
export function toolDefsForLoop(
  depth: number,
  workMode: 'repo' | 'dodat' = 'repo',
): readonly Record<string, unknown>[] {
  const base = [...toolDefsForDepth(depth)] as Record<string, unknown>[];
  if (workMode === 'dodat') base.push(PROBE_DODAT_DEF as unknown as Record<string, unknown>);
  return base;
}

/** Resolve a workspace-relative path; rejects `..`, absolute, secrets, and anything outside root. */
export function safeResolve(workspaceRoot: string, rel: string): string {
  const root = path.resolve(workspaceRoot);
  const cleaned = String(rel ?? '.').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) throw new Error('path escape rejected');
  if (cleaned.split('/').includes('..')) throw new Error('path escape rejected');
  if (/^[a-zA-Z]:/.test(cleaned) || cleaned.startsWith('//')) throw new Error('path escape rejected');
  const full = path.resolve(root, cleaned);
  const relToRoot = path.relative(root, full);
  if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) throw new Error('path escape rejected');
  // Lazy import avoided — keep tools free of circular deps by inline basename check.
  const base = full.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
  if (
    base === '.env' ||
    base.startsWith('.env.') ||
    base === 'config.json' ||
    base.endsWith('.pem') ||
    base.endsWith('.key')
  ) {
    throw new Error('secret path denied');
  }
  return full;
}

export async function ensureWorkspace(workspaceRoot: string): Promise<void> {
  await fs.mkdir(workspaceRoot, { recursive: true });
  const readme = path.join(workspaceRoot, 'README.md');
  try {
    await fs.access(readme);
  } catch {
    await fs.writeFile(
      readme,
      '# Agent workspace\n\nFiles created by the local Ollama agent land here.\nUI work should follow DESIGN.md when present.\nSee MEMORY.md (crew memory), agents/<id>/JOB.md (generated), and TASKS.md (kanban).\n',
      'utf8',
    );
  }
  await ensureTaskBoard(workspaceRoot);
  // Regenerate dynamic job descriptions + conflict charter from live pool + tools.
  try {
    const { writeAllJobDescriptions } = await import('./job-description.ts');
    await writeAllJobDescriptions(workspaceRoot);
  } catch {
    /* non-fatal */
  }
  try {
    const { writeConflictCharter } = await import('./conflict-charter.ts');
    await writeConflictCharter(workspaceRoot);
  } catch {
    /* non-fatal */
  }
  // Seed DESIGN.md from the repo root when the workspace copy is missing.
  const designDest = path.join(workspaceRoot, 'DESIGN.md');
  try {
    await fs.access(designDest);
  } catch {
    const candidates = [
      path.resolve(workspaceRoot, '..', 'DESIGN.md'),
      path.resolve(process.cwd(), 'DESIGN.md'),
    ];
    for (const src of candidates) {
      try {
        const text = await fs.readFile(src, 'utf8');
        await fs.writeFile(designDest, text, 'utf8');
        break;
      } catch {
        /* try next */
      }
    }
  }
}

/** Load DESIGN.md from the workspace (or empty string). */
export async function readDesignMd(workspaceRoot: string): Promise<string> {
  try {
    return await fs.readFile(path.join(workspaceRoot, 'DESIGN.md'), 'utf8');
  } catch {
    return '';
  }
}

function runNodeCheck(file: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    // Hard-locked: only `node --check <file>` — never a shell, never argv from the model.
    const child = spawn(process.execPath, ['--check', file], {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {}, // no inherited secrets for the syntax-check child
    });
    let out = '';
    child.stdout?.on('data', (d) => {
      out += String(d);
    });
    child.stderr?.on('data', (d) => {
      out += String(d);
    });
    child.on('error', (err) => resolve({ ok: false, output: err.message }));
    child.on('close', (code) => resolve({ ok: code === 0, output: out.trim() || (code === 0 ? 'ok' : `exit ${code}`) }));
  });
}

/** Syntax/type check after write — extension-aware. */
export async function checkWrittenFile(filePath: string, content: string): Promise<{ ok: boolean; detail: string }> {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    const r = await runNodeCheck(filePath);
    return { ok: r.ok, detail: r.ok ? 'node --check passed' : `syntax error: ${r.output.slice(0, 300)}` };
  }
  if (ext === '.json') {
    try {
      JSON.parse(content);
      return { ok: true, detail: 'JSON parse ok' };
    } catch (err) {
      return { ok: false, detail: `invalid JSON: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  if (ext === '.ts' || ext === '.tsx') {
    // Lightweight structural check without full tsc project
    const unbalanced =
      (content.match(/\{/g)?.length ?? 0) !== (content.match(/\}/g)?.length ?? 0) ||
      (content.match(/\(/g)?.length ?? 0) !== (content.match(/\)/g)?.length ?? 0);
    if (unbalanced) return { ok: false, detail: 'unbalanced braces/parens in TypeScript file' };
    return { ok: true, detail: 'TS structural check ok (full tsc not run)' };
  }
  // Plain text / md / txt — always ok if written
  return { ok: true, detail: 'text write ok' };
}

export async function runTool(
  workspaceRoot: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; result: string; done?: boolean; summary?: string }> {
  try {
    if (name === 'list_dir') {
      const dir = safeResolve(workspaceRoot, String(args.path ?? '.'));
      const { isDeniedAgentBasename } = await import('../core/egress.ts');
      const entries = await fs.readdir(dir, { withFileTypes: true });
      const lines = entries
        .filter((e) => !isDeniedAgentBasename(e.name))
        .map((e) => `${e.isDirectory() ? 'dir' : 'file'}\t${e.name}`);
      return { ok: true, result: lines.length ? lines.join('\n') : '(empty)' };
    }
    if (name === 'read_file') {
      const file = safeResolve(workspaceRoot, String(args.path ?? ''));
      const text = await fs.readFile(file, 'utf8');
      return { ok: true, result: text.slice(0, 40_000) };
    }
    if (name === 'write_file') {
      const file = safeResolve(workspaceRoot, String(args.path ?? ''));
      await fs.mkdir(path.dirname(file), { recursive: true });
      const content = String(args.content ?? '');
      await fs.writeFile(file, content, 'utf8');
      const check = await checkWrittenFile(file, content);
      if (!check.ok) {
        return {
          ok: false,
          result: `wrote ${path.relative(workspaceRoot, file)} but check failed: ${check.detail}. Fix the file.`,
        };
      }
      return {
        ok: true,
        result: `wrote ${path.relative(workspaceRoot, file)} (${content.length} chars); ${check.detail}`,
      };
    }
    if (name === 'ground_extractions') {
      const file = safeResolve(workspaceRoot, String(args.path ?? ''));
      const source = await fs.readFile(file, 'utf8');
      let items: Array<{ extraction_class?: string; extraction_text?: string; attributes?: unknown }> = [];
      try {
        const parsed = JSON.parse(String(args.extractions ?? '[]'));
        items = Array.isArray(parsed) ? parsed : [];
      } catch {
        return { ok: false, result: 'extractions must be a JSON array' };
      }
      const grounded = items.map((item, i) => {
        const text = String(item.extraction_text ?? '');
        const start = text ? source.indexOf(text) : -1;
        return {
          index: i,
          extraction_class: String(item.extraction_class ?? 'entity'),
          extraction_text: text,
          attributes: item.attributes ?? {},
          start,
          end: start >= 0 ? start + text.length : -1,
          grounded: start >= 0,
        };
      });
      const okCount = grounded.filter((g) => g.grounded).length;
      const outPath = path.join(path.dirname(file), path.basename(file) + '.extractions.json');
      await fs.writeFile(outPath, JSON.stringify({ source: path.relative(workspaceRoot, file), grounded }, null, 2), 'utf8');
      return {
        ok: okCount > 0,
        result: `grounded ${okCount}/${grounded.length} spans; wrote ${path.relative(workspaceRoot, outPath)}\n${JSON.stringify(grounded, null, 2).slice(0, 8_000)}`,
      };
    }
    if (name === 'update_task_board') {
      const lane = String(args.lane ?? '') as TaskLane;
      if (!['backlog', 'in-progress', 'blocked', 'done'].includes(lane)) {
        return { ok: false, result: 'lane must be backlog | in-progress | blocked | done' };
      }
      const task = String(args.task ?? '').trim();
      if (!task) return { ok: false, result: 'task text required' };
      const agent = String(args.agent ?? 'Agent').slice(0, 40);
      await upsertTaskCard(workspaceRoot, { lane, agent, task });
      return { ok: true, result: `TASKS.md → ${lane}: ${agent}: ${task.slice(0, 80)}` };
    }
    if (name === 'finish_task') {
      const summary = String(args.summary ?? 'done').slice(0, 500);
      return { ok: true, result: summary, done: true, summary };
    }
    if (name === 'probe_dodat') {
      const { formatDodatProbe, probeDodatSite } = await import('./browse-dodat.ts');
      const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
      const result = await probeDodatSite(rawUrl || undefined);
      // Feed last probe into Watch Officer metrics sink when present.
      try {
        const { recordDodatProbe } = await import('./office-health-store.ts');
        recordDodatProbe(result);
      } catch {
        /* optional */
      }
      return { ok: result.ok, result: formatDodatProbe(result) };
    }
    return { ok: false, result: `unknown tool: ${name}` };
  } catch (err) {
    return { ok: false, result: err instanceof Error ? err.message : String(err) };
  }
}
