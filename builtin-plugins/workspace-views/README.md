# Agent and chat workspaces (`codex-deck.workspace-views`)

Provides the workspace shells rendered when the user switches the home picker to an ACP agent home (`app.agent-workspace`) or a chat provider (`app.chat-workspace`).

- **ID**: `codex-deck.workspace-views`
- **Status**: Required (`canDisable: false`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (scope: `home`)

## What it does

- Renders `AgentWorkspace` (`builtin-plugins/agents/workspace.tsx`) for ACP agent homes (`home.kind === "agent"`): left-pane session list, session opening by ID/folder, composer with slash commands and image attachments, approval handling, and settle chimes.
- Renders `LlmWorkspace` (`web/components/llm-workspace.tsx`) for chat providers (`home.kind === "llm"`): conversation list, draft composer, model/reasoning effort controls, message search, and live reply polling/streaming against `/api/providers/<providerId>`.
- Integrates shared shell parts (`MessageComposer`, `SessionHeader`, `SessionView`, `ConversationCanvas`) and home-compatible left/right workspace plugins.

## UI & Server Surfaces

- **Registered components** (`ctx.components` in `builtin-plugins/workspace-views/client.tsx`):
  - `app.agent-workspace` — `AgentWorkspace` (`builtin-plugins/agents/workspace.tsx`)
  - `app.chat-workspace` — `LlmWorkspace` (`web/components/llm-workspace.tsx`)
- **Server routes**: None (no backend in `builtin-plugins/server.ts`; agent sessions are served by `codex-deck.agents` under `/api/plugins/codex-deck.agents/routes/*` and chat providers by core `/api/providers/*` routes).
- **Provided/injected services**: None.

## AI Assistant Guidance

- Inspect plugin status at `/doc/plugins/codex-deck.workspace-views` and `/doc/plugins/codex-deck.workspace-views/config`.
- For agent home management or chat provider configuration, refer users to `/doc/homes/agents` or `/doc/homes/chat` and the **Settings** modal (`codex-deck.settings`), rather than assuming Codex rollout `.jsonl` files exist for agent/chat homes.
- Never manually modify plugin registry files on disk or trigger Fix dangling automatically.
