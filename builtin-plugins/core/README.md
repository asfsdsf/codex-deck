# Core (`codex-deck.core`)

Required server-side built-in that provides Codex Deck's seven core plugin services (`sessions`, `bridge`, `ai`, `codexSessions`, `chat`, `codex`, `systemPrompt`).

- **ID**: `codex-deck.core` (`94f6a788-6aa0-48b3-9bf8-5743a4b99c8b`)
- **Required**: Yes (`canDisable: false`, protected)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (`hasClient: false`)

## What it does

- Exposes user Codex session state, turns, lossless rollout item pagination (`items`), sub-agent family trees (`tree`), and idempotent guarded submissions (`submitGuarded`) to answer failed last turns.
- Bridges sessions across Codex homes, ACP agent homes, and LLM chat providers under one unified shape (`bridge`).
- Manages persistent assistant bindings (`ai`) keyed per calling plugin and assistant key across all three home kinds.
- Manages plugin-owned background Codex sessions (`codexSessions`) keyed per `(caller, homeId, key)` and provides read-only Codex CLI `systemPrompt` resolution (cached 10 minutes per model, `cwd`, and `config.toml` mtime).
- Provides structured JSON completion via chat providers (`chat`) and a restricted Codex app-server facade (`codex`) with turn-driving methods stripped.

## UI & Server Surfaces

- **UI registrations**: None (`hasClient: false`).
- **HTTP routes**: No `/api/plugins/codex-deck.core/routes/*` endpoints. Browser-exposed service methods are invoked via `POST <origin>/api/plugins/services/<service>/<method>` (with long-poll jobs at `GET` / `DELETE <origin>/api/plugins/jobs/:jobId`; append `?codexHome=<id>` for secondary Codex homes).
- **Services provided** (browser-exposed methods from `CORE_EXPOSED` in parentheses):
  - `sessions` (`state`, `turns`, `lastTurnEnd`, `items`, `tree`) — plus plugin-only `list`, `submitGuarded`, `submission`, `abandon`.
  - `bridge` (`homes`, `list`, `state`, `turns`, `messages`).
  - `ai` (`homes`, `destination`, `get`, `send`, `unbind`) — plus server-plugin-only `complete`.
  - `codexSessions` (`homes`) — plus plugin-only `ensure`, `submit`, `get`, `interrupt`, `abandon`, `list`, `remove`.
  - `chat` (`providers`) — plus plugin-only `complete`.
  - `codex` (plugin-only `CodexFacadeService`, omitting turn-driving methods).
  - `systemPrompt` (`base`).

## AI Assistant Guidance

- Inspect plugin status via `GET <origin>/api/plugins`, logs via `GET <origin>/api/plugins/codex-deck.core/logs`, and live docs via `<origin>/doc/plugins/codex-deck.core` and `<origin>/doc/plugins/codex-deck.core/config`.
- Use `POST <origin>/api/plugins/services/bridge/homes`, `POST <origin>/api/plugins/services/bridge/list`, `POST <origin>/api/plugins/services/sessions/state`, or `POST <origin>/api/plugins/services/sessions/tree` (or `<origin>/api/sessions` and `<origin>/api/conversation/:id`) rather than reading rollout files directly; `core` intentionally withholds raw rollout file paths from plugins.
- Guarded submissions (`sessions.submitGuarded`, plugin-only) require a fresh `revision` from `sessions.state`, an idle interactive session, an active session toggle, and a `failed` last turn (`expectedTurnId`).
- Never trigger Fix dangling automatically, never bypass `codex` facade restrictions, never ask for or expose credentials, and never edit plugin storage/registry files (`plugin-registry.json`, `plugin-data/codex-deck.core/`) directly on disk.
