# Retained warnings (`codex-deck.warnings`)

Read operational configuration warnings and deprecation notices retained in memory by the Codex app-server process.

- **ID**: `codex-deck.warnings` (UUID: `a9ba3096-ce84-4b03-b85a-3538a493013e`)
- **Required / Optional**: Optional (`canDisable: true`, replaceable)
- **Default enabled**: `true` (inherits disabled state if `codex-deck.diagnostics` was disabled via `splitFrom: "codex-deck.diagnostics"` without an explicit entry)
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None in manifest (`dependsOn` unset; server injects the core `codex` service)
- **Source**: builtin

## What it does

- Reads warnings buffered by `OperationalNotificationStore` (`api/operational-notifications.ts`), filtered to `warning`, `configWarning`, and `deprecationNotice` notifications.
- Retains up to 256 recent warnings per running process (separate from tool-call progress notices) and returns host-level warnings (`threadId == null`) plus warnings matching an optional `threadId`.
- Redacts `summary` and `details` with `redactDiagnostics` (`api/codex-diagnostics.ts`) before returning data to the browser.
- Displays retained warnings newest-first in the UI (`retained-warnings.tsx`) with category labels (`Warning`, `Configuration`, `Deprecation`), timestamps, scope (`Conversation warning` or `Host warning`), and expandable JSON `details`.
- Subscribes to `"diagnostics"` native state events (`useNativeSnapshot`) and provides a manual refresh button.

## UI & Server Surfaces

- **Dialog view**: `warnings` ("Retained warnings") — `view:codex-deck.warnings/warnings`
- **Command**: `/warnings` (`id: "warnings"`, "Retained warnings") — navigates to view `warnings`
- **Server HTTP route** (`builtin-plugins/warnings/server.ts`, where `<origin>` is the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary homes):
  - `GET <origin>/api/plugins/codex-deck.warnings/routes/warnings` (optional `?threadId=<id>`)
- **Provided RPC services**: None
- **Injected service**: `codex` (`CodexFacadeService.listRetainedWarnings`)

## AI Assistant Guidance

- Query `GET <origin>/api/plugins/codex-deck.warnings/routes/warnings` (or append `?threadId=<id>`) to check recent `configWarning`, `deprecationNotice`, or general `warning` entries emitted during the current app-server run.
- Check live plugin state via `GET <origin>/api/plugins` and logs via `GET <origin>/api/plugins/codex-deck.warnings/logs`.
- Pair with `<origin>/api/plugins/codex-deck.diagnostics/routes/debug-config` when troubleshooting configuration warnings so you can trace the offending key back to its configuration layer.
- Remember that retained warnings are in-memory for the active app-server process (capped at 256 entries) and clear on process restart.
- **Safety guardrails**: Never edit `<home>/codex-deck/plugin-registry.json` directly, never attempt to unmask redacted fields, and never trigger `fixDanglingTurns` automatically.
