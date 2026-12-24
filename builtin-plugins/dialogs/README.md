# Dialogs (`codex-deck.dialogs`)

Provides the modal frame, new-session popover, and operational/workflow dialogs used across Codex Deck.

- **ID**: `codex-deck.dialogs`
- **Status**: Required (`canDisable: false`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (scope: `home`)

## What it does

- Registers the shared native dialog frame (`app.dialog-frame`) and new-session launcher (`app.new-session`).
- Provides Codex, agent, MCP, permission, worktree, voice, review, rewind, memory, organization, and extension dialogs.
- Provides workflow and terminal confirmation/creation/skill-install dialogs (`builtin-plugins/dialogs/*.tsx`).

## UI & Server Surfaces

- **Registered components** (`ctx.components`, 25 total in `builtin-plugins/dialogs/client.tsx`):
  - Shell & session: `app.dialog-frame`, `app.new-session`, `dialog.attachments`, `dialog.delete-session`, `dialog.rename-session`, `dialog.rewind`, `dialog.session-status`
  - Codex & tools: `dialog.agents`, `dialog.auto-review`, `dialog.collaboration-mode`, `dialog.diff-skill`, `dialog.extensions`, `dialog.mcp`, `dialog.memories`, `dialog.organization`, `dialog.permissions`, `dialog.review`, `dialog.voice-settings`, `dialog.worktree`
  - Terminal & workflow: `dialog.delete-terminal`, `dialog.terminal-skill`, `dialog.delete-workflow`, `dialog.new-workflow`, `dialog.workflow-confirm`, `dialog.workflow-skill`
- **Server routes**: None (no backend in `builtin-plugins/server.ts`; individual dialogs call existing core/pane APIs when submitted).
- **Provided/injected services**: None.

## AI Assistant Guidance

- Inspect plugin status and UI contributions via `/doc/plugins/codex-deck.dialogs` and `/doc/plugins/codex-deck.dialogs/config`.
- Because `codex-deck.dialogs` is a shell-part bundle of 25 individual components, third-party plugins can replace a single dialog component (for example `dialog.rename-session`) without losing the remaining 24 dialogs.
- Never modify plugin registry files directly on disk, and never trigger Fix dangling automatically on behalf of a user.
