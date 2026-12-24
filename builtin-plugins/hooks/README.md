# Hooks (`codex-deck.hooks`)

Right-pane inspector for reviewing, trusting, toggling, and tracing Codex lifecycle hooks.

- **ID**: `codex-deck.hooks`
- **Kind**: Optional (`canDisable: true`, replaceable)
- **Default enabled**: `true`
- **Homes**: `codex`
- **Dependencies**: None (`inject: ["codex"]` on server)
- **Source**: `builtin`

## What it does

- Registers the **Hooks** tab in the right pane (`HooksPane`) with two views when a thread is open:
  - **Configuration**: lists hooks for the session or workflow project with `All`, `Active`, and `Needs review` filters, warnings/errors notices, a **Trust all** banner when unreviewed hooks exist, per-hook enable/disable (except managed hooks), and a **Trust hook** action.
  - **Executions**: renders `HookExecutionProgress` with live `hook_run` updates and up to 100 recent runs (`eventName`, `status`, `durationMs`, `handlerType`, `executionMode`, `scope`, `source`, `sourcePath`, `turnId`, `statusMessage`, and output entries).
- Refreshes the hooks catalog automatically when the Hooks pane opens (`builtinShell.refreshHooks()`).

## UI & Server Surfaces

- **Right pane**: `id: "hooks"`, `title: "Hooks"`, `order: 50`, AI doc `/doc/plugins/codex-deck.hooks`
- **Command**: `id: "hooks"`, `title: "Hooks"`, `requiresSession: true` (opens right pane `hooks`)
- **Provided service**: `hooks` (`list({ threadId })`, `runs({ threadId })` — read-only)
- **Injected service**: `codex` (`listHooks`, `writeHookState`, `listHookRuns`)
- **Plugin events published**: `hooks/run` (`{ threadId, event }`) on `hook_run` app-server events
- **HTTP routes** (mounted at `/api/plugins/codex-deck.hooks/routes`):
  - `GET /api/plugins/codex-deck.hooks/routes/sessions/:id/hooks`
  - `POST /api/plugins/codex-deck.hooks/routes/sessions/:id/hooks/config`
  - `GET /api/plugins/codex-deck.hooks/routes/workflow-project/:key/hooks` (local mode only; `501` in remote mode)
  - `POST /api/plugins/codex-deck.hooks/routes/workflow-project/:key/hooks/config` (local mode only; `501` in remote mode)
  - `GET /api/plugins/codex-deck.hooks/routes/threads/:id/hook-runs`

## AI Assistant Guidance

- Inspect hook definitions and warnings via `GET /api/plugins/codex-deck.hooks/routes/sessions/<sessionId>/hooks` and recent runs via `GET /api/plugins/codex-deck.hooks/routes/threads/<threadId>/hook-runs`.
- When diagnosing why a hook did not run, check `enabled`, `isManaged`, `trustStatus` (`untrusted` and `modified` require user review unless managed), `eventName`, `matcher`, `timeoutSec`, and `errors`/`warnings`.
- Never trust or enable an `untrusted` or `modified` hook without showing its `command` and `sourcePath` and getting explicit user confirmation.
- Never edit `plugin-registry.json` directly and never trigger Fix dangling (`fixDanglingTurns`) automatically.
