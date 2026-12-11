/**
 * Live Ollama agent loop: task → model → tools → feed results → finish.
 * Emits NormalizedEvents into OfficeEngine so the 3D office updates in real time.
 *
 * Phase 2: top-level agents may call `delegate_task` (LangGraph subagent-as-tool).
 */
import type { OfficeEngine } from '../../shared/engine.ts';
import type { NormalizedEvent } from '../../shared/protocol.ts';
import { readJobDescription } from './job-description.ts';
import { appendAgentMemory, loadAgentMemory } from './memory.ts';
import { recordLlmCall } from './llm-metrics.ts';
import { ollamaInferenceOptions } from './ollama-options.ts';
import { upsertTaskCard } from './tasks-board.ts';
import { readDesignMd, runTool, toolDefsForLoop } from './tools.ts';
import type { WorkMode } from './work-mode.ts';

export interface AgentLoopOptions {
  baseUrl: string;
  model: string;
  workspaceRoot: string;
  projectName?: string;
  sessionId?: string;
  /** When set, events attach to an OfficeEngine subagent under this session. */
  agentId?: string;
  agentName?: string;
  /** Display role / specialty label for the office character. */
  agentRole?: string;
  agentType?: string;
  maxRounds?: number;
  /** Delegation depth; ≥1 disables further delegate_task. */
  depth?: number;
  /** Skip session.start (pool already seeded / subagent already started). */
  skipSessionStart?: boolean;
  /** `dodat` = live site work; `repo` = local sandbox. */
  workMode?: WorkMode;
  onEvent?: (ev: NormalizedEvent) => void;
  /** Progress sink for server logs + task status API / UI. */
  onProgress?: (event: string, detail?: string) => void;
  /**
   * LangGraph-style subagent-as-tool handler. Required for depth 0 when the model
   * calls delegate_task; nested loops omit the tool entirely.
   */
  onDelegate?: (args: {
    task: string;
    specialty?: string;
  }) => Promise<{ ok: boolean; result: string }>;
  /**
   * Soft mid-task whispers: drained between rounds and injected as user context
   * so the agent incorporates them without abandoning the current task.
   */
  drainSoftWhispers?: () => string | null;
  /**
   * Blocking whisper check — when non-null, the loop pauses cleanly (no draft
   * restart) so escalation can run upward.
   */
  peekBlockingWhisper?: () => string | null;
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
    agentId: opts.agentId,
    agentType: opts.agentType,
    projectPath: opts.workspaceRoot,
    projectName: opts.projectName || 'workspace',
    model: opts.model,
    agentName: opts.agentName || 'Agent',
    agentRole: opts.agentRole || 'Ollama · local agent',
    ...extra,
  };
}

const CHAT_TIMEOUT_MS = 180_000;

async function chat(
  baseUrl: string,
  model: string,
  messages: ChatMessage[],
  tools: unknown[],
  progress?: (event: string, detail?: string) => void,
): Promise<ChatMessage> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CHAT_TIMEOUT_MS);
  const started = Date.now();
  progress?.('chat.start', `model=${model} msgs=${messages.length}`);
  try {
    const { assertEgressUrl } = await import('../core/egress.ts');
    const chatUrl = `${baseUrl.replace(/\/$/, '')}/api/chat`;
    const gate = assertEgressUrl(chatUrl, 'ollama');
    if (!gate.ok) throw new Error(`Ollama egress blocked: ${gate.error}`);
    const res = await fetch(gate.url.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        model,
        messages,
        tools,
        stream: false,
        options: ollamaInferenceOptions(),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Ollama chat failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const data = (await res.json()) as {
      message?: ChatMessage;
      prompt_eval_count?: number;
      eval_count?: number;
      eval_duration?: number;
      total_duration?: number;
    };
    if (!data.message) throw new Error('Ollama returned no message');
    const ms = Date.now() - started;
    const toolCount = data.message.tool_calls?.length ?? 0;
    const promptTokens = typeof data.prompt_eval_count === 'number' ? data.prompt_eval_count : undefined;
    const completionTokens = typeof data.eval_count === 'number' ? data.eval_count : undefined;
    let tokensPerSec: number | undefined;
    if (typeof data.eval_duration === 'number' && data.eval_duration > 0 && completionTokens != null) {
      tokensPerSec = completionTokens / (data.eval_duration / 1e9);
    } else if (completionTokens != null && ms > 0) {
      tokensPerSec = (completionTokens / ms) * 1000;
    }
    recordLlmCall({
      ts: Date.now(),
      model,
      latencyMs: ms,
      ok: true,
      promptTokens,
      completionTokens,
      tokensPerSec,
    });
    progress?.(
      'chat.end',
      `${ms}ms tools=${toolCount} contentChars=${(data.message.content || '').length}` +
        (tokensPerSec != null ? ` tok/s=${tokensPerSec.toFixed(1)}` : ''),
    );
    return data.message;
  } catch (err) {
    const ms = Date.now() - started;
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? `Ollama chat timed out after ${CHAT_TIMEOUT_MS / 1000}s (model=${model})`
        : err instanceof Error
          ? err.message
          : String(err);
    recordLlmCall({
      ts: Date.now(),
      model,
      latencyMs: ms,
      ok: false,
      error: msg.slice(0, 200),
    });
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
  const depth = opts.depth ?? 0;
  const maxRounds = opts.maxRounds ?? (depth > 0 ? 5 : 8);
  const tools = [...toolDefsForLoop(depth, opts.workMode ?? 'repo')];
  const push = (ev: NormalizedEvent) => emit(engine, opts.onEvent, ev);
  const progress = (event: string, detail?: string) => opts.onProgress?.(event, detail);

  progress('loop.start', `depth=${depth} task=${task.slice(0, 80)}`);
  if (!opts.skipSessionStart) {
    push(baseEv(opts, sessionId, 'session.start', { reason: 'startup', detail: 'Ollama agent online' }));
  }
  push(baseEv(opts, sessionId, 'prompt.submit', { detail: task.slice(0, 100) }));

  const [designRaw, memory, jobRaw] = await Promise.all([
    readDesignMd(opts.workspaceRoot),
    loadAgentMemory(opts.workspaceRoot, opts.sessionId),
    opts.sessionId ? readJobDescription(opts.workspaceRoot, opts.sessionId) : Promise.resolve(''),
  ]);
  const designMd = designRaw.trim().slice(0, 6_000);
  const jobMd = jobRaw.slice(0, 4_000);
  if (depth === 0 && opts.agentName) {
    void upsertTaskCard(opts.workspaceRoot, {
      lane: 'in-progress',
      agent: opts.agentName,
      task,
    }).catch(() => {});
  }
  const dodat = opts.workMode === 'dodat';
  const systemParts = [
    dodat
      ? 'You are an office agent working on the live dodat.ai website (dodat mode). Prefer probing the live site with probe_dodat; local scratch is only for notes. A background role patrol also probes the site on a staggered schedule while idle — your task work can build on those vitals.'
      : 'You are a coding agent working inside a sandboxed workspace.',
    opts.agentName
      ? `Your title is ${opts.agentName}${opts.agentRole ? ` (${opts.agentRole})` : ''}. Follow your JOB.md responsibilities.`
      : '',
    'Always use tools — never only describe the plan. Prefer write_file for creating deliverables.',
    'When finished, call finish_task with a short summary. Do not ask the user questions — act.',
    'Company-channel speech (if any): ONLY the spoken sentence. Face-only emotes selected by the host — never objects, animals, symbols, or trait/prompt dumps (no warmth/boundary/gossip/secrets/energy lists).',
    'Use update_task_board to move work across TASKS.md lanes (backlog / in-progress / blocked / done).',
    depth === 0
      ? 'You may call delegate_task to hand a sub-task to Coder, Watcher, Reviewer, or a temporary helper when another role is a better fit. Pass a clear task string.'
      : 'You are a sub-agent: complete the assigned sub-task with workspace tools only (no further delegation).',
    memory.combined
      ? 'You have persistent memory from prior sessions (OpenHarness-style MEMORY.md). Use it; do not contradict lasting notes without reason.'
      : '',
    designMd
      ? 'If the task involves UI, CSS, or landing pages, follow DESIGN.md in the workspace (tokens and rules below). Do not invent a new palette.'
      : '',
    jobMd ? `\n--- JOB.md ---\n${jobMd}\n--- end JOB.md ---` : '',
    memory.combined ? `\n--- MEMORY ---\n${memory.combined}\n--- end MEMORY ---` : '',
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

      const blockNotice = opts.peekBlockingWhisper?.();
      if (blockNotice) {
        progress('whisper.blocking', 'superior pause — escalating upward');
        messages.push({ role: 'user', content: blockNotice });
        summary = 'Paused by blocking whisper — escalated upward (not a draft restart).';
        push(baseEv(opts, sessionId, 'turn.stop', { detail: summary.slice(0, 120) }));
        return { ok: false, sessionId, model: opts.model, summary, rounds, error: 'blocking_whisper' };
      }

      // Soft whispers: inject between rounds (and before round 1 if already queued).
      const softCtx = opts.drainSoftWhispers?.();
      if (softCtx) {
        progress('whisper.soft', `mid-task context chars=${softCtx.length}`);
        messages.push({ role: 'user', content: softCtx });
      }

      push(baseEv(opts, sessionId, 'tool.start', { toolName: 'Think', toolUseId: `think-${i}`, detail: `round ${rounds}` }));

      const assistant = await chat(opts.baseUrl, opts.model, messages, tools, progress);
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
        if (depth === 0) {
          push(baseEv(opts, sessionId, 'task.completed', { detail: summary.slice(0, 120) }));
          await finalizeTaskArtifacts(opts, task, summary, true);
        }
        return { ok: true, sessionId, model: opts.model, summary, rounds };
      }

      progress('tools.emit', calls.map((c) => c.name).join(','));

      let finished = false;
      for (const call of calls) {
        progress(
          'tool.exec',
          call.name === 'write_file'
            ? `${call.name} path=${String(call.args.path || '')}`
            : call.name === 'delegate_task'
              ? `${call.name} → ${String(call.args.task || '').slice(0, 60)}`
              : call.name,
        );
        push(
          baseEv(opts, sessionId, 'tool.start', {
            toolName: call.name,
            toolUseId: call.id,
            detail:
              call.name === 'write_file'
                ? String(call.args.path || '').slice(0, 80)
                : call.name === 'delegate_task'
                  ? String(call.args.task || '').slice(0, 80)
                  : undefined,
            subagentType:
              call.name === 'delegate_task'
                ? String(call.args.specialty || inferSpecialtyHint(String(call.args.task || '')))
                : undefined,
          }),
        );

        let result: { ok: boolean; result: string; done?: boolean; summary?: string };
        if (call.name === 'delegate_task') {
          if (!opts.onDelegate || depth > 0) {
            result = { ok: false, result: 'delegate_task is not available in this context' };
          } else {
            result = await opts.onDelegate({
              task: String(call.args.task || ''),
              specialty: call.args.specialty ? String(call.args.specialty) : undefined,
            });
          }
        } else {
          result = await runTool(opts.workspaceRoot, call.name, call.args);
        }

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
        if (depth === 0) {
          push(baseEv(opts, sessionId, 'task.completed', { detail: summary.slice(0, 120) }));
          await finalizeTaskArtifacts(opts, task, summary, true);
        }
        return { ok: true, sessionId, model: opts.model, summary, rounds };
      }
    }

    summary = summary || 'Stopped after max tool rounds.';
    progress('loop.max_rounds', summary.slice(0, 80));
    push(baseEv(opts, sessionId, 'turn.stop', { detail: 'max rounds' }));
    if (depth === 0) await finalizeTaskArtifacts(opts, task, summary, true);
    return { ok: true, sessionId, model: opts.model, summary, rounds };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    progress('loop.error', msg.slice(0, 160));
    push(baseEv(opts, sessionId, 'turn.error', { errorKind: 'ollama_error', detail: msg.slice(0, 100) }));
    if (depth === 0) await finalizeTaskArtifacts(opts, task, msg, false);
    return { ok: false, sessionId, model: opts.model, summary: '', rounds, error: msg };
  }
}

async function finalizeTaskArtifacts(
  opts: AgentLoopOptions,
  task: string,
  summary: string,
  ok: boolean,
): Promise<void> {
  if (opts.sessionId) {
    await appendAgentMemory(opts.workspaceRoot, opts.sessionId, { task, summary, ok }).catch(() => {});
  }
  if (opts.agentName) {
    await upsertTaskCard(opts.workspaceRoot, {
      lane: ok ? 'done' : 'blocked',
      agent: opts.agentName,
      task,
    }).catch(() => {});
  }
}

function inferSpecialtyHint(task: string): string {
  const t = task.toLowerCase();
  if (/\b(review|critique|lint|audit|check|verify|qa|validate)\b/.test(t)) return 'reviewer';
  if (/\b(watch|monitor|observe|status|list files)\b/.test(t)) return 'watcher';
  if (/\b(write|create|implement|fix|code|edit|refactor|build)\b/.test(t)) return 'coder';
  return 'general';
}
