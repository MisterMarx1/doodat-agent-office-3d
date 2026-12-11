# Local-agent stubs (unwired)

Experimental modules that exist as libraries / unit-test surface only.
They are **not** production-wired: do not import them from `runner.ts`,
`office-chat.ts`, or other live request paths until the corresponding
`is*Wired` flag flips and DESIGN.md is updated.

| Module | Flag | Notes |
|--------|------|--------|
| `../cos-dispatcher.ts` (`CosPendingDispatcher`) | `isCosDispatcherWired = false` | Ethics vs watch priority queue |
| `../board-sync.ts` (`BoardSync`) | `isBoardSyncWired = false` | Shift-board / mission-control adapter sketch |

**Not stubs:** `../cos-standby.ts` — `isCosStandbyProtectedWired = true`; `runProtected` wraps Matthew → CoS triage in `office-chat.ts` (`cosStandby.mode: 'protected'`).

Keep files in place for design review and tests (`tests/cos-unwired-stubs.test.ts`).
Do **not** claim these as implemented runtime behavior.
