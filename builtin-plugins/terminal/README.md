# Terminal (`codex-deck.terminal`)

Open, view, and interact with shared PTY terminals in the left pane, with optional Codex session binding.

- **ID**: `codex-deck.terminal` (`04b579f4-4db3-4107-9343-b5f81b989e07`)
- **Status**: Optional (`canDisable: true`, `replaceable: true`)
- **Default enabled**: `true`
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None
- **Source**: `builtin`

## What it does

- Manages interactive xterm.js terminal sessions backed by a process-wide singleton `LocalTerminalManager`, supporting full-page mode, font sizing, extra mobile/Ctrl key bars, and clickable file/URL links.
- Enforces single-writer ownership (`writeOwnerId`) across concurrent browsers: any client can read output via SSE (`fromSeq` replay up to 2000 buffered events), while typing, resizing, or restarting requires write ownership (`claim-write`).
- Supports binding a terminal to a Codex session (`binding`), sending terminal snapshots/frozen blocks to Codex (`chat-action`), and approving or rejecting AI terminal steps (`message-action`).

## UI & Server Surfaces

- **Left pane**: `id: "terminal"`, title `"Terminal"`, `order: 10` (`pane.left:codex-deck.terminal/terminal`), AI doc `/doc/plugins/codex-deck.terminal`, related guide `/doc/guides/terminal-implementation`.
- **Provided service**: `terminal` (read-only exposed methods: `list()`, `read({ terminalId, fromSeq? })`).
- **Events published**: `terminal/changed` (`{ terminalId }`).
- **HTTP routes** under `/api/plugins/codex-deck.terminal/routes`:
  - `GET /terminals`, `POST /terminals`, `GET /terminals/stream`, `DELETE /terminals/:terminalId`
  - `GET /terminals/:terminalId/events` (`fromSeq`, `waitMs`, `bootstrap=1`), `GET /terminals/:terminalId/stream` (`fromSeq`, `bootstrap=1`, `clientId`)
  - `POST /terminals/:terminalId/claim-write`, `POST /terminals/:terminalId/release-write`
  - `POST /terminals/:terminalId/input`, `POST /terminals/:terminalId/resize`, `POST /terminals/:terminalId/restart`
  - `POST /terminals/:terminalId/binding`, `POST /terminals/:terminalId/chat-action`, `POST /terminals/:terminalId/message-action`, `POST /terminals/session-roles`

## AI Assistant Guidance

- Consult `/doc/plugins/codex-deck.terminal`, `/doc/plugins/codex-deck.terminal/config`, and `/doc/guides/terminal-implementation` before diagnosing terminal issues.
- Explain write ownership when a user cannot type: another tab/client holds `writeOwnerId`; clicking/claiming write in the UI calls `POST .../claim-write` and transfers input control.
- Ask for the exact command and relevant terminal output before diagnosing shell errors, or inspect `GET /api/plugins/codex-deck.terminal/routes/terminals` (and `.../events`).
- **Safety guardrails**: Never send arbitrary input to `/terminals/:id/input` without user intent, and never hand-edit `<codex-home>/codex-deck/terminal/{state,bindings,session-index}/` or `plugin-registry.json`.
