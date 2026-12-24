# Tasks (`codex-deck.tasks`)

Tracks direct child subagents spawned by the active Codex session and background terminal commands in the right pane.

- **ID**: `codex-deck.tasks`
- **Required / Optional**: Optional (`canDisable: true`)
- **Default enabled**: `true`
- **Homes**: `codex`
- **Dependencies**: None
- **Source**: `builtin` (client-only; no server plugin module)

## What it does

- Lists direct subagent threads whose `parentThreadId` matches the current `sessionId`, sorted newest-first by `updatedAt`.
- Displays each subagent's running/status indicator (`active` shown as `running`), name/nickname/role, and latest message preview, with an action button to open the subagent's conversation (`onOpenAgentThread`).
- Includes a collapsible `Background commands` section (`details`) when a `threadId` is present, showing `BackgroundTerminals`, recorded terminal runs (`terminalRuns`), and ANSI-formatted run output.
- Refreshes terminal runs when opened (`onOpen: () => builtinShell.refreshTerminalRuns()`) and refreshes subagent threads when `props.threadId === sessionId`.

## UI & Server Surfaces

- **Right pane**: `id: "tasks"`, `title: "Tasks"`, `order: 30`, AI doc path `/doc/plugins/codex-deck.tasks` (patch address `pane.right:codex-deck.tasks/tasks`).
- **Commands / Slots**: None.
- **Provided server services / Plugin routes**: None (client-only built-in).
- **Host data & core APIs consumed**:
  - `GET /api/codex/threads/:id/agent-threads` (lists subagents for the thread)
  - `GET /api/codex/threads/:id/background-terminals`, `POST /api/codex/threads/:id/background-terminals/:processId/terminate`, and `POST /api/sessions/:id/terminal-runs/clean` (via `BackgroundTerminals`)
  - `GET /api/sessions/:id/terminal-runs` and `GET /api/sessions/:id/terminal-runs/:processId` (terminal runs state/output passed via `RightPaneToolProps`)

## AI Assistant Guidance

- Only direct child subagents (`parentThreadId === sessionId`) appear in the list; if subagent details or output are missing, ask or inspect via `GET /api/codex/threads/<threadId>/agent-threads` rather than inventing progress.
- Explain task ownership (`parentThreadId`), status (`active` shown as `running`, or other thread statuses), and handoff by opening the child thread directly.
- Fetch `/doc/plugins/codex-deck.tasks` for live documentation.
- Do not terminate background terminals without user intent, never edit plugin registry files directly, and never trigger `fixDanglingTurns` ("Fix dangling") automatically.
