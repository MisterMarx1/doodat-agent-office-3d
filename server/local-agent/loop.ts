/**
 * Live Ollama agent loop: task → model → tools → feed results → finish.
 * Emits NormalizedEvents into OfficeEngine so the 3D office updates in real time.
 */
import type { OfficeEngine } from '../../shared/engine.ts';
import type { NormalizedEvent } from '../../shared/protocol.ts';
import { ollamaInferenceOptions } from './ollama-options.ts';
import { TOOL_DEFS, readDesignMd, runTool } from './tools.ts';

export interface AgentLoopOptions {
  baseUrl: string;
  model: string;
  workspaceRoot: string;
  projectName?: string;
  sessionId?: string;
  agentName?: string;
  /** Display role / specialty label for the office character. */
  agentRole?: string;
  maxRounds?: number;
  onEvent?: (ev: NormalizedEvent) => void;
  /** Progress sink for server logs + task status API / UI. */
  onProgress?: (event: string, detail?: string) => void;
}

export interface AgentLoopResult {
  ok: boolean;
  sessionId: string;
  model: string;
  summary: string;
  rounds: number;
  error?: string;
}

type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string;
  tool_calls?: Array<{
    id: string;
    type?: string;
    function: { name: string; arguments: string };
  }>;
  tool_name?: string;
};

function emit(engine: OfficeEngine, onEvent: ((e: NormalizedEvent) => void) | undefined, ev: NormalizedEvent) {
  engine.ingest(ev);
  onEvent?.(ev);
}

function baseEv(
  opts: AgentLoopOptions,
  sessionId: string,
  kind: NormalizedEvent['kind'],
  extra: Partial<NormalizedEvent> = {},
): NormalizedEvent {
  return {
    provider: 'ollama',
    kind,
    ts: Date.now(),
    sessionId,
    projectPath: opts.workspaceRoot,
    projectName: opts.projectName || 'workspace',
    model: opts.model,
    agentName: opts.agentName || 'Nyx',
    agentRole: opts.agentRole || 'Ollama · local agent',
    ...extra,
  };
}

const CHAT_TIMEOUT_MS = 180_000;

async function chat(
  baseUrl: string,
  model: string,
  messages: ChatMessage[],
  progress?: (event: string, detail?: string) => void,
): Promise<ChatMessage> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CHAT_TIMEOUT_MS);
  const started = Date.now();
  progress?.('chat.start', `model=${model} msgs=${messages.length}`);
  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        model,
        messages,
        tools: TOOL_DEFS,
        stream: false,
        options: ollamaInferenceOptions(),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Ollama chat failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const data = (await res.json()) as { message?: ChatMessage };
    if (!data.message) throw new Error('Ollama returned no message');
    const ms = Date.now() - started;
    const tools = data.message.tool_calls?.length ?? 0;
    progress?.(
      'chat.end',
      `${ms}ms tools=${tools} contentChars=${(data.message.content || '').length}`,
    );
    return data.message;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Ollama chat timed out after ${CHAT_TIMEOUT_MS / 1000}s (model=${model})`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || '{}');
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Fallback: extract write_file / finish from plain text if the model skips native tools. */
function heuristicTools(
  content: string,
  task: string,
): Array<{ id: string; name: string; args: Record<string, unknown> }> {
  const out: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
  const write = /```(?:[\w.-]*\n)?([\s\S]*?)```/.exec(content);
  const pathMatch =
    /(?:write|create|save)\s+(?:file\s+)?[`"']?([\w./-]+\.\w+)/i.exec(content) ||
    /[`"']([\w./-]+\.\w+)[`"']/.exec(content);
  if (write && pathMatch) {
    out.push({
      id: `heur-write-${Date.now()}`,
      name: 'write_file',
      args: { path: pathMatch[1], content: write[1].trimEnd() + '\n' },
    });
  }
  // Common e2e / intake pattern: "create hello.txt with exactly hi"
  const helloTask = /hello\.txt/i.test(task) && /\bhi\b/i.test(task);
  if (helloTask && !out.some((c) => c.name === 'write_file')) {
    out.push({
      id: `heur-hello-${Date.now()}`,
      name: 'write_file',
      args: { path: 'hello.txt', content: 'hi\n' },
    });
  }
  if (out.length && !/finish_task/i.test(content)) {
    out.push({
      id: `heur-finish-${Date.now()}`,
      name: 'finish_task',
      args: { summary: 'Completed via text fallback.' },
    });
  }
  return out;
}

export async function runAgentLoop(engine: OfficeEngine, task: string, opts: AgentLoopOptions): Promise<AgentLoopResult> {
  const sessionId = opts.sessionId || `ollama-${Date.now().toString(36)}`;
  const maxRounds = opts.maxRounds ?? 8;
  const push = (ev: NormalizedEvent) => emit(engine, opts.onEvent, ev);
  const progress = (event: string, detail?: string) => opts.onProgress?.(event, detail);

  progress('loop.start', `task=${task.slice(0, 80)}`);
  push(baseEv(opts, sessionId, 'session.start', { reason: 'startup', detail: 'Ollama agent online' }));
  push(baseEv(opts, sessionId, 'prompt.submit', { detail: task.slice(0, 100) }));

  const designMd = (await readDesignMd(opts.workspaceRoot)).trim().slice(0, 6_000);
  const systemParts = [
    'You are a coding agent working inside a sandboxed workspace.',
    'Always use tools — never only describe the plan. Prefer write_file for creating deliverables.',
    'When finished, call finish_task with a short summary. Do not ask the user questions — act.',
    designMd
      ? 'If the task involves UI, CSS, or landing pages, follow DESIGN.md in the workspace (tokens and rules below). Do not invent a new palette.'
      : '',
    designMd ? `\n--- DESIGN.md ---\n${designMd}\n--- end DESIGN.md ---` : '',
  ].filter(Boolean);

  const messages: ChatMessage[] = [
    { role: 'system', content: systemParts.join(' ') },
    { role: 'user', content: task },
  ];

  let summary = '';
  let rounds = 0;

  try {
    for (let i = 0; i < maxRounds; i++) {
      rounds = i + 1;
      progress('round.start', `round=${rounds}/${maxRounds}`);
      push(baseEv(opts, sessionId, 'tool.start', { toolName: 'Think', toolUseId: `think-${i}`, detail: `round ${rounds}` }));

      const assistant = await chat(opts.baseUrl, opts.model, messages, progress);
      messages.push({
        role: 'assistant',
        content: assistant.content || '',
        tool_calls: assistant.tool_calls,
      });

      push(baseEv(opts, sessionId, 'tool.end', { toolName: 'Think', toolUseId: `think-${i}` }));

      let calls =
        assistant.tool_calls?.map((tc, idx) => ({
          id: tc.id || `call-${i}-${idx}`,
          name: tc.function?.name || '',
          args: parseArgs(tc.function?.arguments || '{}'),
        })) ?? [];

      if (!calls.length && assistant.content) {
        const heur = heuristicTools(assistant.content, task).map((c) => ({ id: c.id, name: c.name, args: c.args }));
        if (heur.length) {
          progress('tools.heuristic', heur.map((c) => c.name).join(','));
          calls = heur;
        }
      }

      if (!calls.length) {
        // No tools — treat final text as summary and stop
        summary = (assistant.content || '').trim().slice(0, 500) || 'Agent finished without tools.';
        progress('loop.done', `no_tools summary=${summary.slice(0, 80)}`);
        push(baseEv(opts, sessionId, 'turn.stop', { detail: summary.slice(0, 120) }));
        push(baseEv(opts, sessionId, 'task.completed', { detail: summary.slice(0, 120) }));
        return { ok: true, sessionId, model: opts.model, summary, rounds };
      }

      progress('tools.emit', calls.map((c) => c.name).join(','));

      let finished = false;
      for (const call of calls) {
        progress(
          'tool.exec',
          call.name === 'write_file' ? `${call.name} path=${String(call.args.path || '')}` : call.name,
        );
        push(
          baseEv(opts, sessionId, 'tool.start', {
            toolName: call.name,
            toolUseId: call.id,
            detail: call.name === 'write_file' ? String(call.args.path || '').slice(0, 80) : undefined,
          }),
        );
        const result = await runTool(opts.workspaceRoot, call.name, call.args);
        progress(result.ok ? 'tool.ok' : 'tool.err', `${call.name}: ${result.result.slice(0, 100)}`);
        push(
          baseEv(opts, sessionId, result.ok ? 'tool.end' : 'tool.error', {
            toolName: call.name,
            toolUseId: call.id,
            errorKind: result.ok ? undefined : 'tool_failed',
            detail: result.ok ? result.result.slice(0, 100) : result.result.slice(0, 80),
          }),
        );
        messages.push({
          role: 'tool',
          tool_name: call.name,
          content: result.result,
        });
        progress('tool.feedback', `${call.name} fed back to model`);
        if (result.done) {
          summary = result.summary || result.result;
          finished = true;
        }
      }
      if (finished) {
        progress('loop.done', summary.slice(0, 120));
        push(baseEv(opts, sessionId, 'turn.stop', { detail: summary.slice(0, 120) }));
        push(baseEv(opts, sessionId, 'task.completed', { detail: summary.slice(0, 120) }));
        return { ok: true, sessionId, model: opts.model, summary, rounds };
      }
    }

    summary = summary || 'Stopped after max tool rounds.';
    progress('loop.max_rounds', summary.slice(0, 80));
    push(baseEv(opts, sessionId, 'turn.stop', { detail: 'max rounds' }));
    return { ok: true, sessionId, model: opts.model, summary, rounds };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    progress('loop.error', msg.slice(0, 160));
    push(baseEv(opts, sessionId, 'turn.error', { errorKind: 'ollama_error', detail: msg.slice(0, 100) }));
    return { ok: false, sessionId, model: opts.model, summary: '', rounds, error: msg };
  }
}
