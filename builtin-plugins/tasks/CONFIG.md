# Configuring Tasks (`codex-deck.tasks`)

## Where settings live

`codex-deck.tasks` is a client-only built-in with **no** standalone plugin config keys (`/api/plugins/codex-deck.tasks/config`), `config.toml` keys, `localStorage` keys, plugin secrets, or Settings UI page.

Enablement, replacement, and right-pane tab placement are configured via:
- **Plugins window** or HTTP API (`POST /api/plugins/codex-deck.tasks/enabled`).
- **`plugins.patch.jsonc`** (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`, or via `GET`/`PUT /api/plugins/patches` and `codex-deck plugin patch`).

## Supported Options

| Target / Address | Keys | Type / Values | Default | Effect |
| --- | --- | --- | --- | --- |
| `plugins["codex-deck.tasks"]` | `enabled` | `boolean` | `true` | Enables or disables the plugin for the target scope. |
| `plugins["codex-deck.tasks"]` | `replaceWith` | `string \| null` | `null` | Runs another installed plugin instead of `codex-deck.tasks`. |
| `ui["pane.right:codex-deck.tasks/tasks"]` | `hidden` | `boolean` | `false` | Hides the `Tasks` tab in the right pane. |
| `ui["pane.right:codex-deck.tasks/tasks"]` | `order` | `number` | `30` | Changes tab ordering in the right pane. |
| `ui["pane.right:codex-deck.tasks/tasks"]` | `title` | `string` | `"Tasks"` | Overrides the right-pane tab label. |
| `ui["pane.right:codex-deck.tasks/tasks"]` | `priority` | `number` | — | Optional patch priority override. |

Selected subagent (`selectedTaskId`) and `Background commands` disclosure state are ephemeral React component state.

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`).
- **Replaceable**: Yes (`replaceable: true`).
- **HTTP toggle** (mutating — confirm with the user first):
  - `POST <origin>/api/plugins/codex-deck.tasks/enabled` with `{"enabled": true | false}`
  - `POST <origin>/api/plugins/codex-deck.tasks/replacement` with `{"with": "<replacementId>"}` or `{"with": null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.tasks`
  - `codex-deck plugin disable codex-deck.tasks`
  - `codex-deck plugin replace codex-deck.tasks <replacementId>`
  - `codex-deck plugin restore codex-deck.tasks`

## HTTP API & `curl` Examples

`codex-deck.tasks` is client-only: it registers **no** exposed RPC services (`ctx.provide`) and **no** custom plugin HTTP routes (`/api/plugins/codex-deck.tasks/routes/*`). Use `<origin>` (the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes):

```bash
# Check plugin status/state and recent logs (read-only)
curl -s "<origin>/api/plugins"
curl -s "<origin>/api/plugins/codex-deck.tasks/logs"

# List subagents spawned by a thread and live background terminals (read-only)
curl -s "<origin>/api/codex/threads/<threadId>/agent-threads"
curl -s "<origin>/api/codex/threads/<threadId>/background-terminals"

# Read active plugins.patch.jsonc files (read-only)
curl -s "<origin>/api/plugins/patches"

# Mutating — require explicit user confirmation before running:
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"enabled":false}' "<origin>/api/plugins/codex-deck.tasks/enabled"
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"with":null}' "<origin>/api/plugins/codex-deck.tasks/replacement"
curl -s -X POST "<origin>/api/codex/threads/<threadId>/background-terminals/<processId>/terminate"
curl -s -X POST "<origin>/api/sessions/<sessionId>/terminal-runs/clean"
```

## AI Assistant Guidance & Safety

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- **Confirm mutations**: Always obtain explicit user confirmation before enabling/disabling/replacing the plugin, updating `plugins.patch.jsonc`, terminating a background terminal, or cleaning terminal runs.
- Verify active status and UI patches via `GET <origin>/api/plugins`, `GET <origin>/api/plugins/patches`, `codex-deck plugin list`, or `<origin>/doc/plugins/codex-deck.tasks`.
- Note that `codex-deck.tasks` only applies to `codex` homes (`homes: ["codex"]`).
- Do not modify plugin registry files directly, never expose secrets or ask for API keys/tokens in chat, and never trigger `fixDanglingTurns` ("Fix dangling") automatically.
