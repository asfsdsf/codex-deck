# Conversation (`codex-deck.conversation`)

Required shell-part built-in that registers the core conversation canvas, headers, message list view, search bar, side-chat tabs, and status notices.

- **ID**: `codex-deck.conversation` (`5ac7ac4f-8f5d-41cd-8290-96b86278b249`)
- **Required**: Yes (`canDisable: false`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (`hasClient: true`, shell part)

## What it does

- Renders the main conversation experience (`SessionView`, `ConversationCanvas`, `EmptyConversation`) including virtualized messages, collapsible tool rails, pending approvals/user-input/elicitations, and pagination.
- Renders top headers (`SessionHeader`, `EmptyHeader`, `TerminalHeader`, `WorkflowHeader`), theme/fullscreen toggles, in-conversation search (`SessionSearchBar`), and side-chat tabs (`SideChatTabs`).
- Renders operational notices (`OperationalNotices`), diff-guide iframe modal (`DiffGuideViewer`), plugin session tips (`DeckPluginSessionTips`), hook-wait banners (`PluginHookWaitingBanner`), and held-elsewhere lock notices (`HeldElsewhereNotice`).

## UI & Server Surfaces

- **Registered shell components** (`ctx.components.register` via `partsClient`):
  - `app.fullscreen-button`, `app.theme-button`, `app.notices`
  - `conversation.canvas`, `conversation.diff-guide`, `conversation.plugin-tips`, `conversation.hook-wait`, `conversation.held-notice`
  - `conversation.empty-header`, `conversation.header`, `conversation.search`, `conversation.side-chats`, `conversation.view`, `conversation.empty`
  - `terminal.header`, `workflow.header`
- **Hosted extension points**: `conversation.header.leading`, `conversation.header.actions`, `message.actions`, `message.footer`, and the `conversation-header` structured menu.
- **HTTP routes / services**: None of its own (`builtin-plugins/server.ts` has no server entry). Reads conversation data through the app's transport/API (`/api/conversation/:id`, `/api/sessions`, etc.).

## AI Assistant Guidance

- Inspect conversation surfaces and live docs via `/doc/conversation`, `/doc/plugins/codex-deck.conversation`, and `/doc/extending/slots` or `/doc/extending/renderers`.
- To customize individual conversation UI pieces without rebuilding the whole view, author a plugin with `ctx.components.register("<part>", ...)` (or use slots/renderers/menus) and set it as a replacement—shell parts are overridden part-by-part while uncovered parts keep using the built-in.
- Never trigger Fix dangling automatically (`fixDanglingTurns` is manual-only) and never write directly to `plugin-registry.json` or Codex rollout files.
