/**
 * Phase 2 sub-agent spawning — LangGraph “subagent as tool” + CrewAI DelegateWorkTool.
 *
 * Parent calls `delegate_task`; we either:
 *   1) acquire an idle pool specialist (preferred), or
 *   2) spawn an ephemeral OfficeEngine subagent under the parent (`parentKey`).
 * Child summary returns as the tool observation. Nested depth cannot re-delegate.
 */
import type { OfficeEngine } from '../../shared/engine.ts';
import type { NormalizedEvent } from '../../shared/protocol.ts';
import { runAgentLoop, type AgentLoopOptions } from './loop.ts';
import { inferSpecialty, type AgentPool, type AgentSpecialty } from './pool.ts';

export interface DelegateContext {
  engine: OfficeEngine;
  pool: AgentPool;
  parentSessionId: string;
  parentAgentId: string;
  parentName: string;
  baseUrl: string;
  model: string;
  workspaceRoot: string;
  projectName?: string;
  /** Progress sink (parent task record). */
  onProgress?: (event: string, detail?: string) => void;
  onEvent?: (ev: NormalizedEvent) => void;
  /** Soft / blocking whisper hooks for pool peers mid-delegate. */
  drainSoftWhispers?: (agentId: string) => string | null;
  peekBlockingWhisper?: (agentId: string) => string | null;
}

export interface DelegateArgs {
  task: string;
  specialty?: string;
}

const SPECIALTY_LABEL: Partial<Record<AgentSpecialty, string>> = {
  coder: 'Coder helper',
  watcher: 'Watcher helper',
  reviewer: 'Reviewer helper',
  general: 'Helper',
};

function emit(
  engine: OfficeEngine,
  onEvent: ((e: NormalizedEvent) => void) | undefined,
  ev: NormalizedEvent,
): void {
  engine.ingest(ev);
  onEvent?.(ev);
}

/**
 * Run a delegated sub-task. Prefer idle pool peer; else ephemeral subagent.
 */
export async function runDelegateTask(
  ctx: DelegateContext,
  args: DelegateArgs,
): Promise<{ ok: boolean; result: string }> {
  const task = String(args.task || '').trim();
  if (!task) return { ok: false, result: 'delegate_task requires a non-empty task' };

  const preferred =
    args.specialty && ['coder', 'watcher', 'reviewer', 'general'].includes(args.specialty)
      ? (args.specialty as AgentSpecialty)
      : inferSpecialty(task);

  const childTaskId = `delegate-${Date.now().toString(36)}`;
  const peer = ctx.pool.acquire(preferred, childTaskId, ctx.parentAgentId);

  if (peer) {
    ctx.onProgress?.(
      'delegate.pool',
      `${ctx.parentName} → ${peer.name}(${peer.specialty}) task=${task.slice(0, 60)}`,
    );
    try {
      const result = await runAgentLoop(ctx.engine, task, {
        baseUrl: ctx.baseUrl,
        model: ctx.model,
        workspaceRoot: ctx.workspaceRoot,
        projectName: ctx.projectName || 'workspace',
        sessionId: peer.id,
        agentName: peer.name,
        agentRole: peer.roleLabel,
        depth: 1,
        maxRounds: 5,
        skipSessionStart: true,
        onProgress: ctx.onProgress,
        onEvent: ctx.onEvent,
        drainSoftWhispers: () => ctx.drainSoftWhispers?.(peer.id) ?? null,
        peekBlockingWhisper: () => ctx.peekBlockingWhisper?.(peer.id) ?? null,
      });
      ctx.pool.release(peer.id, result.ok);
      const summary = result.ok
        ? result.summary || 'Sub-agent finished.'
        : result.error || 'Sub-agent failed.';
      return {
        ok: result.ok,
        result: `[${peer.name}] ${summary}`,
      };
    } catch (err) {
      ctx.pool.release(peer.id, false);
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, result: `[${peer.name}] delegate failed: ${msg}` };
    }
  }

  // No idle pool peer — ephemeral subagent under the parent (engine parentKey).
  // Parent loop already emitted tool.start(delegate_task) so the engine can claim this launch.
  const agentId = `sub-${Date.now().toString(36)}`;
  const childName = SPECIALTY_LABEL[preferred] || 'Helper';
  const childRole = preferred === 'general' ? 'ephemeral sub-agent' : preferred;

  ctx.onProgress?.(
    'delegate.ephemeral',
    `${ctx.parentName} → ${childName} (${agentId}) task=${task.slice(0, 60)}`,
  );

  const base = (kind: NormalizedEvent['kind'], extra: Partial<NormalizedEvent> = {}): NormalizedEvent => ({
    provider: 'ollama',
    kind,
    ts: Date.now(),
    sessionId: ctx.parentSessionId,
    projectPath: ctx.workspaceRoot,
    projectName: ctx.projectName || 'workspace',
    model: ctx.model,
    agentName: ctx.parentName,
    ...extra,
  });

  emit(
    ctx.engine,
    ctx.onEvent,
    base('subagent.start', {
      agentId,
      agentType: preferred,
      agentName: childName,
      agentRole: childRole,
      detail: task.slice(0, 100),
    }),
  );

  try {
    const nestedOpts: AgentLoopOptions = {
      baseUrl: ctx.baseUrl,
      model: ctx.model,
      workspaceRoot: ctx.workspaceRoot,
      projectName: ctx.projectName || 'workspace',
      sessionId: ctx.parentSessionId,
      agentId,
      agentName: childName,
      agentRole: childRole,
      agentType: preferred,
      depth: 1,
      maxRounds: 5,
      skipSessionStart: true,
      onProgress: ctx.onProgress,
      onEvent: ctx.onEvent,
    };
    const result = await runAgentLoop(ctx.engine, task, nestedOpts);
    emit(
      ctx.engine,
      ctx.onEvent,
      base('subagent.stop', {
        agentId,
        agentType: preferred,
        agentName: childName,
        detail: (result.summary || result.error || '').slice(0, 100),
      }),
    );
    const summary = result.ok
      ? result.summary || 'Sub-agent finished.'
      : result.error || 'Sub-agent failed.';
    return { ok: result.ok, result: `[${childName}] ${summary}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit(
      ctx.engine,
      ctx.onEvent,
      base('subagent.stop', { agentId, agentType: preferred, agentName: childName, detail: msg.slice(0, 80) }),
    );
    return { ok: false, result: `[${childName}] delegate failed: ${msg}` };
  }
}
