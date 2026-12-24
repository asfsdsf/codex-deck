# Process (`codex-deck.process`)

Right-pane monitor for background commands, resource usage, and live ANSI output of a thread.

- **ID**: `codex-deck.process`
- **Kind**: Optional (`canDisable: true`, replaceable)
- **Default enabled**: `true`
- **Homes**: `codex`
- **Dependencies**: None
- **Source**: `builtin`

## What it does

- Registers the **Process** tab in the right pane (`ProcessPane`), requiring an active `threadId`.
- Merges saved session terminal runs with live background terminals (`mergeSessionProcesses`), retaining up to 100 finished processes alongside running ones.
- Provides `All`, `Running`, and `Finished` filters, text search (`command`, `processId`, `cwd`), and per-process inspection (`cwd`, `osPid`, `cpuPercent`, memory in MB from `rssKb`, and ANSI-rendered output).
- Polls at browser-configured intervals while the tab is visible (`usePageVisibility`) and wakes immediately on `background_terminals_changed` runtime events.

## UI & Server Surfaces

- **Right pane**: `id: "process"`, `title: "Process"`, `order: 60`, AI doc `/doc/plugins/codex-deck.process`
  - **AI action**: `refresh-interval` — updates browser refresh polling (`{"mode":"local"|"remote","seconds":0.1..60}`)
- **Command**: `id: "ps"`, `title: "Process"`, `requiresSession: true` (opens right pane `process`)
- **Plugin server routes**: None (client-only built-in; no `/api/plugins/codex-deck.process/routes/*`)
- **Core HTTP endpoints used by the UI**:
  - `GET /api/sessions/:id/terminal-runs` — persisted and live terminal run summaries
  - `GET /api/sessions/:id/terminal-runs/:processId` — merged persisted and live process output
  - `GET /api/codex/threads/:id/background-terminals` — live background terminals and OS metrics
  - Core server also exposes `POST /api/codex/threads/:id/background-terminals/:processId/terminate` and `POST /api/sessions/:id/terminal-runs/clean` (not invoked directly inside `ProcessPane`)

## AI Assistant Guidance

- Fetch `/doc/plugins/codex-deck.process` for live plugin state, or inspect session runs via `GET /api/sessions/<sessionId>/terminal-runs` and `GET /api/codex/threads/<threadId>/background-terminals`.
- Always read the process command, status, CPU/memory metrics, and recent output to explain likely causes and safe checks before suggesting termination or cleanup.
- Use the `refresh-interval` pane AI action when a user asks to change local or remote polling speed from chat.
- Never edit `plugin-registry.json` directly and never trigger Fix dangling (`fixDanglingTurns`) automatically.
