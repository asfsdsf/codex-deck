# Configuring Memory insights (`codex-deck.memory`)

## Where settings live

- **No standalone plugin config keys or secrets**: `codex-deck.memory` defines no options in `/api/plugins/codex-deck.memory/config`, no `localStorage` settings, and no plugin secrets.
- **Codex Memory settings (CLI config / Memories modal)**: Whether Codex uses and generates memories is stored in Codex CLI config (`memories.use_memories` and `memories.generate_memories`), managed via the **Memories** modal (`web/components/memories-modal.tsx`) or `GET`/`POST /api/codex/memories`.
- **Plugin enablement & UI overrides**: Managed via the plugin registry (`POST /api/plugins/codex-deck.memory/enabled` or `codex-deck plugin`) and declarative patch files (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

### Codex Memory Settings (`/api/codex/memories`)

| Key / Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `useMemories` (`memories.use_memories`) | `boolean` | `false` | Use stored memories in subsequent threads. |
| `generateMemories` (`memories.generate_memories`) | `boolean` | `false` | Generate memories from subsequent threads (also updates the active thread's memory mode when changed via `POST /api/codex/memories` with `threadId`). |

### Plugin & UI Patch Keys (`plugins.patch.jsonc`)

| Surface / Patch Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.memory"].enabled` | `boolean` | `true` | Enables or disables the plugin. |
| `plugins["codex-deck.memory"].replaceWith` | `string \| null` | `null` | Selects a replacement plugin ID (must declare `replaces: ["codex-deck.memory"]`). |
| `ui["slot.memory.settings:codex-deck.memory/insights-inline"]` | `{ hidden?, order?, title? }` | Shown (`"Memory insights"`) | Hides, reorders, or renames the inline panel inside the Memories modal. |
| `ui["view:codex-deck.memory/memory-insights"]` | `{ hidden?, title? }` | Shown (`"Memory insights"`) | Hides or renames the standalone dialog view. |
| `ui["command:codex-deck.memory/memory-insights"]` | `{ hidden?, title? }` | Shown (`"Memory insights"`) | Hides or renames the `/memory-insights` command. |

## Enable, Disable, and Replacement

- `canDisable`: `true` | `replaceable`: `true`
- **HTTP API** (`<origin>` is the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes):
  - Enable/disable *(mutating — confirm with the user before executing)*: `POST <origin>/api/plugins/codex-deck.memory/enabled` with `{"enabled": true | false}`
  - Replace/restore *(mutating — confirm with the user before executing)*: `POST <origin>/api/plugins/codex-deck.memory/replacement` with `{"with": "<pluginId>"}` or `{"with": null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.memory` / `codex-deck plugin disable codex-deck.memory`
  - `codex-deck plugin replace codex-deck.memory <withId>` / `codex-deck plugin restore codex-deck.memory`

## Custom HTTP Routes (`ctx.routes`) & Codex Memory API

`codex-deck.memory` exposes no RPC service (`ctx.provide`), and mounts read-only HTTP routes at `<origin>/api/plugins/codex-deck.memory/routes`:

- `GET <origin>/api/plugins/codex-deck.memory/routes/memories/status` (read-only)
  - **Response (`200`)**: `{ "v2Ready": boolean, "v2ConsolidatedThreads": number }`. Returns HTTP `501` if unavailable.
- `GET <origin>/api/plugins/codex-deck.memory/routes/threads/:id/memory` (read-only)
  - **Path parameter**: `:id` (thread/session ID).
  - **Response (`200`)**: `{ "summary": string | null }`. Returns HTTP `501` if unavailable.
- Codex Memory settings & reset routes (`api/server/settings-routes.ts`):
  - `GET <origin>/api/codex/memories` (optional `?cwd=<path>`, read-only) — reads `useMemories` and `generateMemories`.
  - `POST <origin>/api/codex/memories` (**mutating — require explicit user confirmation**) — body `{"useMemories": boolean, "generateMemories": boolean, "threadId"?: string}`.
  - `POST <origin>/api/codex/memories/reset` (**destructive — require explicit user confirmation**) — permanently deletes local memory files and rollout summaries.

Ready-to-run `curl` examples (replace `<origin>` with the server URL from `/doc`):

```bash
# Inspect Memory v2 readiness, per-thread memory summary, and memory settings (read-only)
curl -sS "<origin>/api/plugins/codex-deck.memory/routes/memories/status"
curl -sS "<origin>/api/plugins/codex-deck.memory/routes/threads/<threadId>/memory"
curl -sS "<origin>/api/codex/memories"

# Check plugin status/state and logs (read-only; never use /status or /state)
curl -sS "<origin>/api/plugins"
curl -sS "<origin>/api/plugins/codex-deck.memory/logs"

# Update Codex memory settings (mutating: require explicit user confirmation)
curl -sS -X POST "<origin>/api/codex/memories" \
  -H "Content-Type: application/json" \
  -d '{"useMemories":true,"generateMemories":true,"threadId":"<threadId>"}'

# Enable/disable or replace/restore the plugin (mutating: require explicit user confirmation)
curl -sS -X POST "<origin>/api/plugins/codex-deck.memory/enabled" \
  -H "Content-Type: application/json" \
  -d '{"enabled":true}'
curl -sS -X POST "<origin>/api/plugins/codex-deck.memory/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":null}'
```

## AI Assistant Guidance & Safety

- **Prefer API-first over browser UI**: Always prefer calling the documented HTTP endpoints above via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or registered `deck-action` supports the requested operation.
- **Require explicit confirmation for mutations/destructive calls**: Never call `POST /api/codex/memories/reset` (permanently deletes local memory files and rollout summaries), `POST /api/codex/memories`, `POST .../enabled`, `POST .../replacement`, or `PUT /api/plugins/patches` without explicit user confirmation.
- **Do not** manually edit `<home>/codex-deck/plugin-registry.json`, always supply the current `rev` from `GET /api/plugins/patches` before calling `PUT /api/plugins/patches`, and never trigger `Fix dangling` automatically (manual-only).
