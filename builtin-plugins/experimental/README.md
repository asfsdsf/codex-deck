# Experimental settings (`codex-deck.experimental`)

Discover and configure experimental feature flags advertised by the connected Codex server.

- **ID**: `codex-deck.experimental` (`uuid`: `4ba322d3-09ce-4b03-bad3-41ad301ac807`)
- **Type**: Optional (`canDisable: true`, `replaceable: true`)
- **Default enabled**: `true`
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None
- **Source**: `builtin`

## What it does

- Paginates `experimentalFeature/list` from the Codex app-server (optionally scoped by `threadId`) and deduplicates by feature `name`.
- Shows `stage === "beta"` features by default; toggling **Show all feature stages** reveals every advertised stage (`removed` and `deprecated` items stay disabled).
- Renders each feature's `displayName`, `name`, `stage`, `defaultEnabled`, `description`, and `announcement`, and tracks unsaved form edits (`useReportUnsavedChanges`).
- Persists changes via `config/batchWrite` (`reloadUserConfig: true`), clears `CodexAppServerClient.readCoalescer`, emits `experimental`, `diagnostics`, and `daybreak` native state events, and reads back the resulting state to warn if higher-priority config overrode any selection.

## UI & Server Surfaces

- **Dialog view**: `experimental` ("Experimental features") — patch address `view:codex-deck.experimental/experimental`.
- **Command**: `/experimental` (`id: "experimental"`, `requiresSession: false`) — opens the `experimental` view; patch address `command:codex-deck.experimental/experimental`.
- **Injected server service**: `codex` (`CodexFacadeService`).
- **HTTP routes** (mounted at `/api/plugins/codex-deck.experimental/routes`):
  - `GET /api/plugins/codex-deck.experimental/routes/experimental?threadId=<optional>` — returns `{ features: ExperimentalFeature[] }`.
  - `POST /api/plugins/codex-deck.experimental/routes/experimental` — body `{ "updates": Record<string, boolean>, "threadId"?: string }` (max 100 entries in `updates`); returns `{ features, warning }` (HTTP 400 on invalid payload, HTTP 501 if unavailable).

## AI Assistant Guidance

- Inspect current flags via `GET /api/plugins/codex-deck.experimental/routes/experimental` or `/doc/plugins/codex-deck.experimental`.
- Running tasks keep their existing settings; changes affect newly loaded configuration and subsequent tasks.
- If `warning` indicates a higher-priority configuration override (`status === "okOverridden"` or readback mismatch), inspect layered config with `codex-deck.diagnostics` (`GET /api/plugins/codex-deck.diagnostics/routes/debug-config`) instead of retrying repeatedly.
- Never edit `~/.codex/config.toml` directly without explicit user confirmation, never modify plugin registry files, and never trigger Fix dangling automatically.
