# Doodat local patches

Replay Matthew’s fork customizations after merging `upstream` (vitormenoli/agent-office-3d).

## Run

```bash
# Fetch upstream/main, merge into current branch, re-apply patches
node scripts/sync-upstream.mjs

# Preview replacements without writing
node scripts/sync-upstream.mjs --dry-run

# After resolving a merge conflict by hand
node scripts/sync-upstream.mjs --patches-only
```

## What gets reapplied

Defined in `doodat-local.json`:

- Neutralize user-facing “Claude Code” / “Claude” copy in `src/i18n/*` and landing components
- `shared/engine.ts` default role → “Local agent”
- TopBar structural transforms: remove site header link + Live/Demo mode toggle button

Add new search/replace entries to `replacements` when you invent more doodat-only UI text changes.
