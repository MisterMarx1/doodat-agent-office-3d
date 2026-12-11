# Dodat Agent Office 3D — Design System

Use this file when generating or editing UI in this repo. Prefer these tokens over inventing a new palette.

## Brand

- Product: **Dodat Agent Office 3D** (dodat fork of Agent Office 3D)
- Voice: local-first, terminal-flavoured, calm — not neon-glow SaaS
- Accent: single pastel green `#77DD77` (`brand`)
- Surfaces: near-black graphite (`ink-950` → `ink-700`)
- Text: `ink-100` primary, `ink-400` secondary (≥ 4.5:1 on dark surfaces)

## Typography

- Sans: **Space Grotesk Variable** (`font-sans`)
- Mono: **JetBrains Mono Variable** (`font-mono`) — labels, chips, commands, TaskIntake
- Avoid Inter / Roboto / system-only stacks for primary UI

## Color tokens (CSS / Tailwind theme)

| Token | Hex | Use |
| --- | --- | --- |
| brand | `#77dd77` | CTA, focus ring, live accent |
| brand-200…900 | greens | soft fills / pressed |
| ink-950 | `#0a0b0a` | page background |
| ink-900 | `#111311` | panels / sidebar |
| ink-800 / 700 | borders, hairlines |
| ink-400 | muted copy |
| ink-100 | primary copy |
| state-available | `#77dd77` | online / ok |
| state-working | `#7fb8ff` | in progress |
| state-waiting | `#ffd166` | blocked / demo |
| state-done | `#a3e8a3` | finished |
| state-error | `#ff5f5f` | errors |
| state-disconnected | `#858d85` | offline |
| state-unknown | `#b39dff` | unknown |

## Layout & components

- Dark shell; no purple gradients, no glow stacks, no pill-stat strips in the hero
- Office app: top bar + sidebar + full-bleed 3D canvas; company channel bottom-left + agent roster top-left (not a card grid)
- Buttons: bordered, mono uppercase micro-labels for tools; brand fill only for primary actions
- Focus: `2px solid brand` outline offset 2px
- Motion: restrained; respect `prefers-reduced-motion`

## Do / don’t

- **Do** reuse existing Tailwind tokens (`bg-ink-950`, `text-brand`, `border-ink-700`, …)
- **Do** keep TaskIntake / HUD readable over the 3D scene (semi-opaque `ink-950` panels)
- **Don’t** introduce a second accent color or light-mode cream theme
- **Don’t** wrap every block in card chrome; cards only when interaction needs a container

## Multi-agent architecture (local Ollama harness)

Pattern adopted: **CrewAI-style named specialists** + **simple specialty router** (phase 1), with **LangGraph subagents-as-tools / OpenAI Swarm handoffs** reserved for phase 2. Avoid a heavy LLM supervisor for routing — keyword specialty match is enough for a three-person crew.

Per project rule `prefer-existing-oss`: evaluated CrewAI / AutoGen / LangGraph / Swarm. We did **not** vendor those runtimes (Python-heavy or wrong stack for this Node Ollama harness); we integrated the **minimal proven pattern** as a thin local pool (`server/local-agent/pool.ts`) on top of the existing OfficeEngine.

### Research notes (why this)

| Framework | Useful bit | What we skip for now |
| --- | --- | --- |
| CrewAI | Persistent agents with `role` / specialty; assign tasks to matching agents | Full hierarchical manager LLM |
| LangGraph | Supervisor→worker; subagents invoked as tools with result callbacks | Graph runtime / Redis queues |
| OpenAI Swarm | Lightweight agent + handoff primitives | Full conversation transfer between models |
| AutoGen | Agent groups / chat | Multi-turn group chat orchestration |
| Upstream Agent Office | Engine already models main + subagent desks, parent links, done→available | Still keyed off session events |

### Phase 1 — persistent pool + reuse (implemented)

- Fixed crew in `server/local-agent/pool.ts` — **primary labels are role titles** (see Phase 2b for full org chart).
- Each member has a **stable `id` used as `sessionId`**, so `OfficeEngine` key `ollama:<id>` reuses the same 3D character. Stale pre-pool Ollama sessions are purged on seed.
- One Ollama loop still runs per task; the runner rejects enqueue when **no idle** eligible member exists (no unbounded spawn).
- On completion the member returns to **idle** and stays in the scene (`done` → `available` via engine tick). No despawn-on-finish.

### Phase 2 — sub-agent spawning (implemented)

**Chosen pattern (OSS):** LangGraph **subagents-as-tools** + CrewAI **`DelegateWorkTool`** / VoltAgent `delegate_task` — one tool, child runs nested, result returns as the tool observation. OpenAI Swarm **handoffs** (full conversation transfer) skipped: wrong fit for “do this sub-task and report back.” Did **not** vendor CrewAI/LangGraph/Swarm runtimes (Python or heavy graph stacks); thin local adapter in `server/local-agent/delegate.ts`.

- Top-level pool agents get a `delegate_task` tool (`tools.ts`); nested depth ≥1 cannot re-delegate.
- Prefer an **idle pool peer** (exclude self); else spawn an **ephemeral** OfficeEngine subagent (`subagent.start` / `stop`, `parentKey`).
- Parent stays on `delegate_task` while the child loop runs; child summary is fed back into the parent’s messages.
- Engine treats `delegate_task` like Claude Code `Agent`/`Task` for pending-subagent linking (`shared/engine.ts`).
- 3D: pool peers reuse existing desks; ephemeral helpers use existing smaller subagent figures.

### Phase 2b — office chat, workspace lock, CoS hierarchy (implemented)

**Org chart (one-way):**

- **Founder & CEO** (`pool-ceo`) — Matthew’s avatar; never acquired for specialty work.
- **Chief of Staff** (`pool-cos`) — only recipient of Matthew’s chat; thin router above staff. Triages workspace / work / banter; mandatory sign-off on ethics board rulings; routes Watch Officer alerts (or escalates to Founder) without deep-resolving.
- **Direct reports under Chief of Staff** (tier 2; titles spelled out — no shorthand):
  - **Chief Ethics Officer** (`pool-ethics`) — board-edit conflict referee; forms ad-hoc committees under `CONFLICT-RESOLUTION-CHARTER.md`; recommendation only until CoS sign-off.
  - **Chief Watch Officer** (`pool-sentinel`) — macro/micro health metrics **and LLM runtime vitals** (latency, token throughput, error rate, model health from Ollama loop samples); alerts **Chief of Staff only** (never Founder); correlates shift-board workload + dodat probes; posts periodic LLM vitals lines on the company channel.
  - **Chief Quality Officer** (`pool-quality`) — channel health / leak / emoji / wiring audits (`channel-quality.ts`).
  - **Chief Financial Officer** — workspace / resources / shift board
  - **Chief Operating Officer** — operations / dispatch
  - **Chief Technology Officer** — technical execution; **line-manages Coder + Reviewer**
  - **Chief Information Officer** — info / memory / security
  - **Chief Marketing Officer** — communication / message quality
  - **Chief Human Resources Officer** — wellbeing / crew guard
  - C-suite hats **and** CoS officers (ethics / sentinel / quality) require `fromCos: true` for specialty acquire — Matthew never reaches them directly; CoS delegates.
- **Hands-on specialists (tier 3 — not direct CoS reports):** Coder · Reviewer → CTO; Watcher → Chief Watch Officer. Role charters / single-A outcomes: `hierarchy/org-charter.ts`.

**Hierarchy modules:** layered package under `server/local-agent/hierarchy/` (`graph` · `org-charter` · `policy` · `handlers/{whispers,escalation,conflict,standby}` · `facade`) with thin barrel `hierarchy.ts`. Legacy helpers (`hierarchy-structure.ts`, `whisper-rules.ts`, `escalation.ts`, `conflict-routing.ts`) remain for call sites that still import them.

**Hot-standby Chief of Staff (split status):**
- **Visual seat + behavioral failover (wired for triage):** numbered ball-cap replicas in the rec-room closet (`cos-standby.ts` + `CosCloset.tsx` / `CosRecRoom.tsx`); runner health samples (`reportCosSeat` / Ollama detect) drive client phase + teleport weights **and** elect the active replica. Status field `cosStandby.mode: 'protected'` (`isCosStandbyProtectedWired`) means `StandbyHandler.runProtected` wraps Matthew → CoS triage (`office-chat` `chiefOfStaffHandle`): work queues during failing/promoting/recovering and runs on the elected standby once active; primary restore demotes the replica.
- **`runProtected` (wired path):** CoS chat triage only for now — not every CoS-adjacent path. Dispatcher / board-sync remain separate stubs.
- **Behavioral failover / queue priority (stub / unwired):** `CosPendingDispatcher` (`cos-dispatcher.ts`, `isCosDispatcherWired = false`) — ethics vs watch priority queue — is **not** imported from runner / OfficeChat. Quarantined under `server/local-agent/stubs/` (see README there). Do not treat as live runtime behavior.
- **Board sync (stub / unwired):** `BoardSync` (`board-sync.ts`, `isBoardSyncWired = false`) is a local adapter sketch only — not hooked to the live shift board / channel. Same stubs quarantine; do not claim implemented.

**Workspace:** default is **none**. `AGENT_OFFICE_WORKSPACE` / `startServer({ agentWorkspace })` seed a fallback lock. CoS infers set/clear from **plain chat** (no slash syntax). Locked path applies to all agents until changed. Wall chalkboard (`resolveBoardLabels` / `WallDecor`): **3 states** — (1) true default / bootPreference `default` → **Matt's Mission Control** / `no workspace`; (2) stored bootPreference `dodat` → **online → dodat** / `dodat.ai`; (3) locked repo → **Matt's Mission Control** / repo basename. Boot preference lives in `~/.agent-office-3d/boot-preference.json` (Settings → Boot board). Top-bar chip still uses **online → dodat** when live.

**Dodat mode:** CoS infers `dodat.ai` / “dodat mode” from plain chat → live-site work. Agents get `probe_dodat` in the tool registry (`browse-dodat.ts` / `tools.ts`) to load live status/vitals/console hints; results feed Chief Watch Officer metrics. Workspace path does not apply until back to local-repo mode.

**Job descriptions:** `agents/<id>/JOB.md` generated at workspace start from pool + tools + hierarchy (`job-description.ts`) — not hand-written; regenerated when sources change.

**Company channel** (`server/local-agent/office-chat.ts` + `src/app/OfficeChat.tsx`):

- Single shipped channel id `office`; every message has `tags` (`task` | `banter` | …) so we can split later without a rewrite.
- Matthew → CoS only. Workers never post raw; CoS **quality-gates** task drafts, requests fixes on fail, and on pass relays **as the worker** in the channel. Freeform / ambient banter is **not** quality-gated and is **not** blocked by empty workspace or dodat mode.
- Ambient banter (`ambient-banter.ts`): **grounded** — place/activity come only from live `BanterGrounding` (scene station or conservative desk default), never a random lounge/arcade invent. `banterClaimsFalseLocation` rejects lines that name a catalog spot the agent isn’t at. Role-voiced + dark-empath; traits stay in `ROLE_TRAITS` (never spoken).
- **Identity vs mood:** `AGENT_ICONS` (`agent-icons.ts`) — unique geometric/symbolic glyphs per role on channel rows and the roster. Face emojis (`SPEAK_EMOTES`) are **mood-only** on the message `emote` field (chat + 3D bubble).
- **Scene-change group reactions:** `setWorkMode` / `setWorkspace` → `OfficeChat.noteSceneChange` → riffing crew lines for dodat mode, new repo lock, Mission Control clear, and local-repo mode (tags `banter`+`mode`).
- **Founder dispatch:** `POST /api/local-agent/founder-message` requires the same `x-agent-office-token` as ingest **and** `matthewPermission: true` (intent flag, not the sole gate). Author stays Matthew; `relayVia` / `relayLabel` mark “via Grok Build” in chat, speech bubbles, CoS triage, and logs. Other mutating local-agent POSTs (chat, task, whisper, presence) are token-gated the same way (header or session cookie). GETs stay Origin-only and never mint a write cookie; the SPA bootstraps once via loopback-only `POST /api/local-agent/session`.
- **Repo paths:** `resolveRepoRoot()` (`server/core/repo-root.ts`) finds the checkout from source or `dist-server/*` (or `AGENT_OFFICE_REPO_ROOT`) so `.env`, `logs/`, and `.dodat-scratch` stay under the repo — not the parent of the repo.
- **Office realms (WoW-style):** named continuity under `~/.agent-office-3d/realms/<id>/logs/` (`office-realm.ts`). Close safely and resume the same realm tomorrow, or **Spawn fresh office** for empty history. Settings → Office realm. Auto-migrates legacy `<repo>/logs` once. APIs: `GET/POST /api/local-agent/realms`.
- **Append-only log:** every channel push → `company-channel.jsonl` in the locked workspace root, else the **active realm** logs dir, else `<repo>/logs/`. Never truncated. History button in the chat panel loads it via `GET /api/local-agent/chat/history`.
- **Queryable agent events:** whispers, banter/self-asides, and every dodat patrol/tool probe append to `agent-events.jsonl` (same path rules as the channel log) plus in-memory Maps by `agentId` / `type` (`agent-event-store.ts`). Chose JSONL over `node:sqlite` to mirror the channel log and avoid a new native dep. Query via `GET /api/local-agent/events` and badge counts via `GET /api/local-agent/events/badges`.
- **Whisper single source of truth:** `postWhisper` / `postSelfAside` only `appendAgentEvent` → `agent-events.jsonl`; live SSE/WS listeners fire from that append path (no history ring). `listWhispers` / quality-audit samples / `GET /api/local-agent/whispers` all read `queryAgentEvents` (types `whisper|banter`). **Exception:** `WhisperInbox` pending soft/blocking delivery stays process-RAM (OK across hot-reload only while the runner instance is carried — not durable history).
- **WoW-style mentions + whispers:** agent names in channel text are colored links that open a whisper. A public **mention** also notifies the named agent to *consider* a channel reply (`mention-reply.ts` via `OfficeChat.push` / ambient banter) — they evaluate content + role and only post if warranted (tag `mention-reply`; no auto-post, no reply loops). Whispers stay private (`POST /api/local-agent/whispers`). Soft (default) = mid-task context drained into `runAgentLoop` between rounds (`drainSoft` / `formatSoftContext`). Blocking = any **superior** may pause a subordinate; work is **not** drafted and **not** restarted — escalation walks the full hierarchy to Founder & CEO (`hierarchy.ts` / `WhisperInbox.resolveEscalation`).
- Idle desk agents mostly stay near desks (labels readable) with short tethered lounge roams; overflow agents free-wander.
- **3D speech bubbles** (`SpeechBubble.tsx`): portal-mounted above the speaking character (scene anchor + label portal). Face inside the bubble; keyed by `agent.key`, synced via `pushSpeech`. Visibility is **`settings.showSpeechBubbles`** (default on) — independent of name labels.
- **Name labels** (`AgentLabel.tsx`): hover/select fade by default; **`settings.showLabels`** = always-on. Independent of speech bubbles.
- **Company channel UI** (`OfficeChat.tsx`): model pick, progress, run-after-typing, Ollama badge; collapses to a bar (persisted). Crew chips moved out. Multi-part founder messages (`founder-intents.ts`) apply every request (workspace **and** quality audit, etc.). **LookAtMyQuant / lamq** remains a separate runtime probe (`runtimes/lookatmyquant.ts`) — **unavailable / not selectable** in the task model picker (UI copy notes this).
- **Chief Quality Officer** (`pool-quality`, `channel-quality.ts`): audits transcript; posts structured channel health into the company channel; CoS routes or escalates.
- **Agent roster** (`AgentRoster.tsx`): top-left collapsible panel; Labels + Bubbles toggles (independent); click focuses the character.

**OSS patterns (not vendored):** chief-of-staff-mcp triage, sage-team dispatcher, WoW chat addon UX (Glassy/iChat).

### Phase 3 — harness memory + task board + channel-ready seams (in progress)

Inspiration (reuse, don’t reinvent): **HKUDS/OpenHarness** (+ ohmo channels), **SAMS / Axial-style Agentic OS** office (labeled Whiteboard / Kanban / Security zones), **Org Studio** kanban + durable org context, **Claw3D / My Virtual Office** as OpenClaw·Hermes visualization peers.

| Upstream | Useful bit we take | What we skip |
| --- | --- | --- |
| [HKUDS/OpenHarness](https://github.com/HKUDS/OpenHarness) (MIT, Python) | `MEMORY.md` persistent memory; team/task registry ideas; swarm delegation (already ≈ phase 2) | Embedding the Python runtime / oh CLI into this Node app |
| [Open-Harness/open-harness](https://github.com/Open-Harness/open-harness) (`@open-harness/core`, TS) | Signal-based multi-agent workflows (evaluate later) | Not default yet — still alpha; our pool+delegate covers the first cut |
| [ToomeSauce/org-studio](https://github.com/ToomeSauce/org-studio) | Kanban lanes backlog→in-progress→blocked→done | Full OpenClaw/Hermes runtime coupling |
| Claw3D / My Virtual Office | Gateway adapter pattern for OpenClaw/Hermes | Replacing our existing 3D office (we already have one) |
| ohmo (OpenHarness) | Slack / Discord / Telegram gateway as a **future adapter** | Shipping a Python gateway inside this repo |

**Implemented in this phase (thin local adapters):**

- **Session memory** — `MEMORY.md` + `agents/<id>/MEMORY.md` injected into the Ollama loop; append outcomes after each top-level task (`server/local-agent/memory.ts`).
- **Task board** — workspace `TASKS.md` kanban + `update_task_board` tool; auto in-progress on start / done|blocked on finish (`server/local-agent/tasks-board.ts`).

**Next (still Phase 3 / 3b):**

- Labeled 3D zone tags (Whiteboard / Kanban wall) à la SAMS — POIs already exist (rolling whiteboard); add Html/CSS2D labels.
- Optional `@open-harness/core` reactive pipeline for multi-step Coder→Reviewer flows when alpha stabilizes.
- Channel ingress adapter (ohmo-shaped): Slack/Discord → `enqueueTask` (Node, not Python embed).
- OpenClaw / Hermes **event adapter** only if we need their gateways — prefer protocol bridge over forking Claw3D.

### Visual goals (later polish)

- Distinct names/colors already come from pool seed + engine color picker.
- Sub-agents: linked figures via existing `parentKey`.
- Optional handoff flash (`waiting` on parent while child `working`) — parent already shows mid-tool working.
- SAMS-style zone labels on collab / kanban furniture once the board is live.
