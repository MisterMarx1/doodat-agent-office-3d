/**
 * Dynamic job descriptions — generated from live pool + tool registry + hierarchy.
 * Zero hand-maintained persona files: regenerate on agent/workspace start into
 * `agents/<id>/JOB.md` (gitignored workspace artifact, same family as MEMORY.md).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CSUITE_SPECIALTIES,
  DEFAULT_CREW,
  isCsuiteSpecialty,
  isWorkerSpecialty,
  type AgentSpecialty,
  type PoolAgent,
} from './pool.ts';
import { DELEGATE_TASK_DEF, TOOL_DEFS, WORKSPACE_TOOL_DEFS, toolDefsForDepth } from './tools.ts';

export interface JobHierarchy {
  reportsTo: string;
  reports: string[];
}

/** One-way org chart (source of truth for JOB.md hierarchy section). Matches `hierarchy/graph.ts`. */
export function hierarchyFor(specialty: AgentSpecialty, _name: string): JobHierarchy {
  switch (specialty) {
    case 'ceo':
      return { reportsTo: '— (Matthew / user)', reports: ['Chief of Staff'] };
    case 'cos':
      return {
        reportsTo: 'Founder & CEO',
        reports: [
          'Chief Ethics Officer',
          'Chief Watch Officer',
          'Chief Quality Officer',
          ...CSUITE_SPECIALTIES.map((s) => DEFAULT_CREW.find((c) => c.specialty === s)?.name || s),
        ],
      };
    case 'ethics':
      return { reportsTo: 'Chief of Staff', reports: [] };
    case 'sentinel':
      return { reportsTo: 'Chief of Staff', reports: ['Watcher'] };
    case 'quality':
      return { reportsTo: 'Chief of Staff', reports: ['Reviewer'] };
    case 'cfo':
    case 'coo':
    case 'cio':
    case 'cmo':
    case 'chro':
      return { reportsTo: 'Chief of Staff', reports: [] };
    case 'cto':
      return { reportsTo: 'Chief of Staff', reports: ['Coder', 'Reviewer'] };
    case 'coder':
      return { reportsTo: 'Chief Technology Officer', reports: [] };
    case 'watcher':
      return { reportsTo: 'Chief Watch Officer', reports: [] };
    case 'reviewer':
      // Dual dotted: Quality owns validation standards; CTO owns delivery line.
      return { reportsTo: 'Chief Technology Officer', reports: [] };
    default:
      return { reportsTo: 'Chief of Staff', reports: [] };
  }
}

/** Responsibilities derived from specialty / CoS hats / specialist roles. */
export function responsibilitiesFor(specialty: AgentSpecialty): string[] {
  switch (specialty) {
    case 'ceo':
      return [
        'Set direction as Matthew’s office avatar',
        'Not acquired for hands-on specialty loops',
        'Visible directing flash while specialists run work',
      ];
    case 'cos':
      return [
        'Sole recipient of Matthew’s company channel messages',
        'Triage: workspace lock/clear, dodat↔repo mode, work vs banter',
        'Thin router for Chief Watch Officer alerts — route to an executive or escalate_founder (no deep resolve)',
        'Route Chief Quality Officer channel audits — fix via CMO/CIO/CHRO/CTO or escalate_founder for systemic LLM wiring',
        'Mandatory sign-off on Chief Ethics Officer board-conflict recommendations (approve / reject / reconsider)',
        'Delegate to C-suite (fromCos) or hands-on specialists; may self-handle light hats',
        'Quality-gate worker output before it appears in chat (relay as worker on pass)',
        'Guard side-chat rate / chaos',
      ];
    case 'cfo':
      return ['Own workspace/resources hat under CoS', 'Help lock, clear, and reason about folder capacity'];
    case 'coo':
      return ['Own operations/dispatch hat under CoS', 'Line up queueing and runbook-style execution'];
    case 'cto':
      return ['Own technical execution hat under CoS', 'Default owner for general technical asks'];
    case 'cio':
      return ['Own info/memory hat under CoS', 'Use MEMORY.md / notes as lasting context'];
    case 'cmo':
      return ['Own communication / tone / announcements hat under CoS', 'Keep channel tone clear'];
    case 'chro':
      return ['Own wellbeing / side-chat guard hat under CoS', 'Watch pace and banter health'];
    case 'ethics':
      return [
        'Receive board-edit conflicts (chat / Grok Build / UI) — form an ad-hoc committee',
        'Deliberate under CONFLICT-RESOLUTION-CHARTER.md and issue a recommendation',
        'Route recommendation to Chief of Staff for mandatory approve / reject / reconsider sign-off',
        'Log referee ruling and CoS final decision in the company channel',
      ];
    case 'sentinel':
      return [
        'Continuously monitor macro (throughput, completion, escalation frequency, channel health) and micro (stuck tasks, whisper conflicts, banter quality, dodat vitals)',
        'Own LLM runtime vitals for the office model: response latency, token throughput, error rate, model health',
        'Compute office health + LLM metrics; never alert the Founder & CEO directly',
        'Alert Chief of Staff with structured reports (including periodic LLM vitals lines); CoS routes or escalates',
        'Correlate shift-board workload with live dodat probes when in dodat mode',
      ];
    case 'quality':
      return [
        'Periodically audit the company channel for LLM wiring problems (trait leaks, prompt echoes, non-face emotes, malformed lines)',
        'Spot-check new messages as they post; verify spoken-line-only output',
        'Report structured channel health to Chief of Staff (score, leaks, emote issues, mention-reply rate)',
        'Never alert Founder directly — CoS routes fixes or escalates systemic wiring',
      ];
    case 'coder':
      return ['Write and edit files in the locked workspace', 'Prefer tools over plans; finish_task when done'];
    case 'watcher':
      return ['Monitor workspace and events', 'List/inspect state; report via CoS quality gate'];
    case 'reviewer':
      return ['Check output and validate', 'Critique/verify before CoS relays results'];
    default:
      return ['General pool worker under Chief of Staff'];
  }
}

type ToolLike = { function: { name: string; description: string } };

function toolLines(defs: readonly ToolLike[]): string[] {
  return defs.map((t) => `- \`${t.function.name}\` — ${t.function.description}`);
}

/** Tools this role actually receives when it runs an Ollama loop. */
export function toolsForSpecialty(specialty: AgentSpecialty): { depth0: string[]; nested: string[]; note: string } {
  if (specialty === 'ceo') {
    return {
      depth0: [],
      nested: [],
      note: 'Does not run specialty tool loops; direction is shown via office events only.',
    };
  }
  if (specialty === 'cos') {
    return {
      depth0: [
        '- Company channel triage (plain chat → workspace / dodat mode / dispatch)',
        '- Quality gate + relay for worker lines',
        '- Thin router for Chief Watch Officer alerts (route to executive or escalate_founder — no deep resolve)',
        '- Mandatory sign-off on Chief Ethics Officer board-conflict recommendations',
        '- `enqueueTask(..., { fromCos: true })` for C-suite delegation',
      ],
      nested: [],
      note: 'CoS capability is primarily chat/orchestration; when CoS runs a loop it would share top-level TOOL_DEFS.',
    };
  }
  if (specialty === 'ethics' || specialty === 'sentinel' || specialty === 'quality') {
    return {
      depth0: [
        specialty === 'ethics'
          ? '- Board conflict intake + committee + charter recommendation'
          : specialty === 'quality'
            ? '- Company-channel transcript audits + structured CoS quality reports'
            : '- Office health metrics + structured alerts to Chief of Staff only',
        '- May use `probe_dodat` when work mode is dodat',
      ],
      nested: [],
      note: 'Reports to Chief of Staff; specialty-acquired only via CoS (`fromCos`).',
    };
  }
  // C-suite: same power tier as CoS for loops → full top-level tool surface when delegated.
  if (isCsuiteSpecialty(specialty) || isWorkerSpecialty(specialty)) {
    const top = toolDefsForDepth(0) as unknown as ToolLike[];
    const nested = toolDefsForDepth(1) as unknown as ToolLike[];
    return {
      depth0: toolLines(top),
      nested: toolLines(nested),
      note: isCsuiteSpecialty(specialty)
        ? 'C-suite has the same loop/tool power as CoS-tier workers; work arrives only via CoS (`fromCos`).'
        : 'Hands-on specialist; may receive work via CoS routing or peer `delegate_task`.',
    };
  }
  return { depth0: toolLines(TOOL_DEFS as unknown as ToolLike[]), nested: [], note: '' };
}

export function buildJobMarkdown(
  agent: Pick<PoolAgent, 'id' | 'name' | 'specialty' | 'roleLabel'>,
  opts: { designBlurb?: string; generatedAt?: string } = {},
): string {
  const hier = hierarchyFor(agent.specialty, agent.name);
  const duties = responsibilitiesFor(agent.specialty);
  const tools = toolsForSpecialty(agent.specialty);
  const stamp = opts.generatedAt ?? new Date().toISOString();

  const lines = [
    `# Job — ${agent.name}`,
    '',
    `> Auto-generated from pool + tool registry + hierarchy. Do not hand-edit; regenerates on agent start.`,
    `> Generated: ${stamp}`,
    '',
    '## Identity',
    '',
    `- **Title:** ${agent.name}`,
    `- **Pool id:** \`${agent.id}\``,
    `- **Specialty:** \`${agent.specialty}\``,
    `- **Role label:** ${agent.roleLabel}`,
    '',
    '## Hierarchy',
    '',
    `- **Reports to:** ${hier.reportsTo}`,
    `- **Reports:** ${hier.reports.length ? hier.reports.join(', ') : '—'}`,
    '',
    '## Responsibilities',
    '',
    ...duties.map((d) => `- ${d}`),
    '',
    '## Capabilities & commands',
    '',
    tools.note ? `_${tools.note}_` : '',
    '',
    '### Top-level / when running a loop (depth 0)',
    '',
    ...(tools.depth0.length ? tools.depth0 : ['- _(none)_']),
    '',
    '### Nested sub-agent (depth ≥ 1)',
    '',
    ...(tools.nested.length ? tools.nested : ['- _(n/a or no further delegation)_']),
    '',
    '## Delegation map (pool)',
    '',
    `- Preferred specialty routing via \`inferSpecialty\` / CoS \`resolveCosRoute\``,
    `- C-suite acquire requires \`fromCos: true\` (Matthew never reaches them directly)`,
    `- Peer handoff tool: \`${DELEGATE_TASK_DEF.function.name}\` — ${DELEGATE_TASK_DEF.function.description}`,
    `- Workspace-only nested tools: ${WORKSPACE_TOOL_DEFS.map((t) => t.function.name).join(', ')}`,
    '',
  ];

  if (opts.designBlurb?.trim()) {
    lines.push('## DESIGN.md note', '', opts.designBlurb.trim().slice(0, 800), '');
  }

  return lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n') + '\n';
}

export function jobFilePath(workspaceRoot: string, agentId: string): string {
  const safe = agentId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(workspaceRoot, 'agents', safe, 'JOB.md');
}

/** Write JOB.md for every default crew member under the workspace. */
export async function writeAllJobDescriptions(
  workspaceRoot: string,
  agents: ReadonlyArray<Pick<PoolAgent, 'id' | 'name' | 'specialty' | 'roleLabel'>> = DEFAULT_CREW,
  opts: { designBlurb?: string } = {},
): Promise<string[]> {
  const written: string[] = [];
  // Stable stamp so identical content skips rewrite (avoid disk thrash on ensureWorkspace).
  const stamp = 'runtime';
  for (const a of agents) {
    const file = jobFilePath(workspaceRoot, a.id);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const md = buildJobMarkdown(a, { designBlurb: opts.designBlurb, generatedAt: stamp });
    try {
      const prev = await fs.readFile(file, 'utf8');
      if (prev === md) {
        written.push(file);
        continue;
      }
    } catch {
      /* create */
    }
    await fs.writeFile(file, md, 'utf8');
    written.push(file);
  }
  return written;
}

export async function readJobDescription(workspaceRoot: string, agentId: string): Promise<string> {
  try {
    return (await fs.readFile(jobFilePath(workspaceRoot, agentId), 'utf8')).trim();
  } catch {
    return '';
  }
}
