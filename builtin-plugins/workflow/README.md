# Workflow (`codex-deck.workflow`)

Create, inspect, trigger, and manage multi-task Codex workflows and their daemon/task sessions.

- **ID**: `codex-deck.workflow` (`cf5bcf44-81fc-447b-abb3-0b1827c1b050`)
- **Status**: Optional (`canDisable: true`, `replaceable: true`)
- **Default enabled**: `false`
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None
- **Source**: `builtin`

## What it does

- Lists project workflows in the left pane and displays detailed workflow views across six tabs (`overview`, `tasks`, `history`, `logs`, `control`, `raw`).
- Streams real-time workflow state via SSE (`/workflows/stream`) and publishes `workflow/changed` plugin events when workflow files update.
- Manages the workflow daemon (`daemon-start`, `daemon-stop`, `daemon-status`), validates/reconciles/triggers workflows, launches individual tasks, previews/applies branch merges, binds a chat session, and sends control messages.
- Disabling the plugin turns off its UI and API routes (`503`), while any already-running workflow daemon continues running.

## UI & Server Surfaces

- **Left pane**: `id: "workflow"`, title `"Workflow"`, `order: 30` (`pane.left:codex-deck.workflow/workflow`), AI doc `/doc/plugins/codex-deck.workflow`, related guide `/doc/guides/workflow-ui`.
- **Provided service**: `workflow` (`list({ project? })`, `get({ key })`; browser-exposed in local mode, plugin-only in remote mode).
- **Events published**: `workflow/changed` (`{ workflowKey }`).
- **HTTP routes** under `/api/plugins/codex-deck.workflow/routes` (return `501` in remote mode):
  - `GET /workflows`, `GET /workflows/stream`, `GET /workflows/daemon-status`, `GET /workflows/by-session/:sessionId`, `POST /workflows/session-roles`
  - `GET /workflows/:key`, `GET /workflows/:key/log` (`scope=scheduler|task|daemon`, `taskId`), `DELETE /workflows/:key` (`deleteSessions=true`)
  - `POST /workflows/create`, `POST /workflows/daemon-start`, `POST /workflows/daemon-stop`
  - `POST /workflows/:key/{validate,reconcile,trigger,stop-processes,launch-task,merge-preview,merge-apply,bound-session,control-message}`

## AI Assistant Guidance

- Read `/doc/plugins/codex-deck.workflow`, `/doc/plugins/codex-deck.workflow/config`, and `/doc/guides/workflow-ui` for workflow APIs and task progress rules.
- Ask which workflow the user means before diagnosing a specific run, then inspect `GET /api/plugins/codex-deck.workflow/routes/workflows` and `GET .../workflows/:key`.
- **Safety guardrails**: Never auto-merge (`merge-apply`) unless explicitly asked by the user, and never hand-edit `<codex-home>/codex-deck/workflows/` registry files or `plugin-registry.json`.
