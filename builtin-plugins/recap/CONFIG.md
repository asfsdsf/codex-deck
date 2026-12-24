# Configuring Conversation recap (`codex-deck.recap`)

## Where settings live

- **Plugin config (`/api/plugins/codex-deck.recap/config`)**: None; this plugin defines no standalone plugin config keys, no `config.toml` keys, no `localStorage` keys, and no secrets.
- **Runtime state**: Recap jobs (`ConversationRecap`: `status`, `phase`, `summary`, `nextAction`, `error`, `startedAt`) live only in server memory (`RecapManager`, capped at 64 entries, 60s generation timeout) while the Codex Deck process runs.
- **Plugin & UI overrides (`plugins.patch.jsonc`)**: Controls plugin enablement, replacement, and UI visibility/labels in `<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`.

## Supported Options

| Setting / Address | Where | Type / Values | Default / Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.recap"]` | `plugins.patch.jsonc` | `{ enabled?, replaceWith? }` | Enable/disable or replace plugin |
| `view:codex-deck.recap/recap` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the Conversation recap dialog view |
| `command:codex-deck.recap/recap` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the `/recap` command |

Example `plugins.patch.jsonc` override:

```jsonc
{
  "plugins": { "codex-deck.recap": { "enabled": true } },
  "ui": { "command:codex-deck.recap/recap": { "title": "Catch up" } }
}
```

## Enable, Disable, and Replacement

- `canDisable: true` and `replaceable: true` (applies to `codex` homes only; `scope: "home"`).
- **HTTP API** (`<origin>` is the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes):
  - Enable/disable *(mutating — confirm with the user before executing)*: `POST <origin>/api/plugins/codex-deck.recap/enabled` with `{"enabled":true|false}`
  - Replace/restore *(mutating — confirm with the user before executing)*: `POST <origin>/api/plugins/codex-deck.recap/replacement` with `{"with":"<pluginId>"}` or `{"with":null}`
- **CLI**: `codex-deck plugin enable codex-deck.recap` / `codex-deck plugin disable codex-deck.recap` / `codex-deck plugin replace codex-deck.recap <withId>` / `codex-deck plugin restore codex-deck.recap`.

## Custom HTTP Routes (`ctx.routes`)

`codex-deck.recap` exposes no RPC service (`ctx.provide`), and mounts HTTP routes at `<origin>/api/plugins/codex-deck.recap/routes`:

- `GET <origin>/api/plugins/codex-deck.recap/routes/threads/:id/recap` (read-only)
  - **Path parameter**: `:id` (thread/session ID).
  - **Response (`200`)**: `{ "recap": ConversationRecap | null }` (`ConversationRecap`: `{ threadId, requestId, status: "generating" | "completed" | "failed", phase, summary, nextAction, error, startedAt }`).
- `POST <origin>/api/plugins/codex-deck.recap/routes/threads/:id/recap` (**starts an ephemeral read-only LLM recap turn — confirm with the user before triggering generation**)
  - **Path parameter**: `:id` (thread/session ID). No request body is required.
  - **Response (`200`)**: `{ "recap": ConversationRecap }` (reuses an active `generating` job for that thread; max 64 jobs; returns HTTP `501` if unavailable, or error if the conversation has no visible text history).

Ready-to-run `curl` examples (replace `<origin>` with the server URL from `/doc`):

```bash
# Read an existing in-memory recap for a conversation (read-only)
curl -sS "<origin>/api/plugins/codex-deck.recap/routes/threads/<threadId>/recap"

# Check plugin status/state and patches (read-only; never use /status or /state)
curl -sS "<origin>/api/plugins"
curl -sS "<origin>/api/plugins/patches"

# Start generating a recap for a conversation (triggers an LLM turn: confirm with user first)
curl -sS -X POST "<origin>/api/plugins/codex-deck.recap/routes/threads/<threadId>/recap"

# Enable/disable or replace/restore the plugin (mutating: require explicit user confirmation)
curl -sS -X POST "<origin>/api/plugins/codex-deck.recap/enabled" \
  -H "Content-Type: application/json" \
  -d '{"enabled":true}'
curl -sS -X POST "<origin>/api/plugins/codex-deck.recap/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":null}'
```

## AI Assistant Guidance & Safety

- **Prefer API-first over browser UI**: Always prefer calling the documented HTTP endpoints above via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or registered `deck-action` supports the requested operation.
- **Require explicit confirmation for mutations / model runs**: Confirm with the user before calling `POST .../routes/threads/<threadId>/recap` (starts an LLM turn), `POST .../enabled`, `POST .../replacement`, or `PUT /api/plugins/patches`.
- Never modify plugin registry files directly, always supply the current `rev` from `GET /api/plugins/patches` before `PUT /api/plugins/patches`, and never trigger `Fix dangling` automatically (manual-only).
