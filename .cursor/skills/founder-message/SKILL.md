---
name: founder-message
description: >-
  Post into the office company channel as Matthew (Founder & CEO) via Grok Build
  relay. Use when Matthew explicitly approves dispatching an agreed action into
  the office hierarchy instead of editing files directly.
---

# Founder message (Matthew via Grok Build)

## When to use

Matthew and Grok Build agree on an action on the voice call. Grok Build dispatches it into the office company channel **as Matthew**, so Chief of Staff routes it (workspace / dodat / task / banter) through the normal hierarchy.

## Hard rules

1. **Never** call the endpoint unless Matthew explicitly said yes to sending that message as him on this call.
2. Always send `"matthewPermission": true` only after that verbal yes. Without it the API returns `403 matthew_permission_required`.
3. The channel line is **Matthew via Grok Build** — not a direct Matthew type-in. Do not hide the relay.

## Call

```http
POST http://127.0.0.1:<AGENT_OFFICE_PORT>/api/local-agent/founder-message
Content-Type: application/json
x-agent-office-token: <token from ~/.agent-office-3d/config.json>

{
  "text": "…agreed instruction…",
  "matthewPermission": true,
  "forceTask": false,
  "model": optional
}
```

The ingest token header is required (same as `/api/events/*`). Do not rely on the SPA
session cookie — Grok Build is not a loopback browser handshake. `matthewPermission: true` is an
additional intent flag after Matthew’s verbal yes — not a substitute for the token.

Default port comes from local Agent Office config (often `4317`). Prefer the running `npm run dev` / `npm start` service.

## After send

Confirm on the call that the company channel shows Founder & CEO with a **via Grok Build** badge and that CoS acknowledged the relay.
