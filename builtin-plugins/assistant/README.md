# Assistant and toasts (`codex-deck.assistant`)

Provides the floating AI assistant window (`app.assistant`) and the plugin notification toast host (`app.toasts`).

- **ID**: `codex-deck.assistant`
- **Status**: Required (`canDisable: false`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (scope: `home`)

## What it does

- Renders `AiWindowHost` (`web/ai/ai-window.tsx`) in a draggable, resizable floating window (`WindowFrame`) with destination switching across Codex homes, ACP agent homes, and chat providers.
- Focus a supported input and choose **Edit … with AI** above the text cursor. The icon follows the cursor as you type or move it. **Include current text** shares the field value when you send. The assistant closes automatically after updating the draft. Reopen it to **Undo** the edit while the generated text is intact. If you change the draft while waiting or the reply fails validation, the window stays open and your draft is preserved. You control when to submit or save. See `GET /doc/inputs` for field guidance and examples.
- Uses the workspace's `SessionPage` (`web/components/session-page.tsx`) and composer components (`web/components/session-composer.tsx`) for both drafts and bound sessions. Make shared layout, search, and toolbar changes there. The floating window supplies the destination, suggestions, optional recent turns, and reviewed actions.
- Codex and agent destinations show the regular project, branch, and worktree picker. The first send creates the selected checkout. Changing destinations preserves each draft's text and project selection. Chat providers use their normal project-free composer.
- With **Agent config** enabled, choose a model and reasoning effort below the message box before the first send. The choices stay with that destination's draft. **Reset** clears them. **Edit defaults** opens the selected agent home's editor for future sessions.
- Binds durable assistant sessions per `(caller, assistant key, destination)` via the core `ai` service, supports unbinding/starting fresh, jumping to the full session, searching the transcript, and optionally sharing up to 3 recent turns (`bridge` service `turns` method).
- Renders `PluginToastHost` (`web/plugin-host/toasts.tsx`) for `info`, `success`, `warning`, and `error` toasts emitted by plugins (`ctx.notify.toast` / `ctx.ui.toast`) or the host, with hover/focus timer pause.

## UI & Server Surfaces

- **Registered components** (`ctx.components` in `builtin-plugins/assistant/client.tsx`):
  - `app.assistant` — `AiWindowHost` (`web/ai/ai-window.tsx`)
  - `app.toasts` — `PluginToastHost` (`web/plugin-host/toasts.tsx`)
- **Runtime services used**: calls core `ai` service (`destination`, `get`, etc.) and `bridge` service (`list`, `turns`) on the client; reads `ToastStore` from the plugin registry.
- **Server routes**: None (no backend in `builtin-plugins/server.ts`).
- **Provided/injected services**: None declared on the plugin manifest.

## AI Assistant Guidance

- Inspect plugin status and docs at `/doc/plugins/codex-deck.assistant` and `/doc/plugins/codex-deck.assistant/config`.
- When launched from a surface or plugin, the assistant receives a context-specific `/doc/...` path (`resolveAssistantDocPath` in `web/ai/assistant.ts`); use relative `/api/...` and `/doc/...` paths rather than hardcoding hosts/ports.
- Never apply reviewed `deck-action` proposals or modify plugin registry files without explicit user confirmation, and never trigger Fix dangling automatically.
