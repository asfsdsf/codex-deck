# Message composer (`codex-deck.composer`)

Required shell-part built-in that registers the message composer, Codex composer toolbar card, realtime voice bar, and IDE context badge.

- **ID**: `codex-deck.composer` (`b8dee231-d250-48a3-80ad-7c1bfb57c679`)
- **Required**: Yes (`canDisable: false`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (`hasClient: true`, shell part)

## What it does

- Renders `MessageComposer` (`conversation.composer`): resizable prompt textarea, `@` project file mentions, `$` skill selector palette, `/` slash command palette, drag/drop or picker image attachments, audio attachments, draft translation button, browser side-panel page chip, and queue / interrupt-and-send actions while a turn is running.
- Renders `CodexComposerCard` (`conversation.composer-card`): Plan mode toggle, model/reasoning effort/service tier/permissions pickers, context usage meter, and responsive compact overflow toolbar.
- Renders `VoiceSessionBar` (`conversation.voice`) for realtime voice sessions and transcripts, and `IdeContextIndicator` (`conversation.ide-context`) for Codex CLI `/ide` context status.

## UI & Server Surfaces

- **Registered shell components** (`ctx.components.register` via `partsClient`):
  - `conversation.composer-card` (`CodexComposerCard`)
  - `conversation.voice` (`VoiceSessionBar`)
  - `conversation.ide-context` (`IdeContextIndicator`)
  - `conversation.composer` (`MessageComposer`)
- **Hosted extension slots**: `composer.dock` (above textarea), `composer.actions` (beside voice/audio/image/translate buttons), `composer.toolbar.left`, and `composer.toolbar.right`.
- **HTTP routes / services**: None of its own (`builtin-plugins/server.ts` has no server entry). Uses app APIs for file search, session skills, draft translation, and realtime voice.

## AI Assistant Guidance

- Inspect composer extension points and docs via `/doc/plugins/codex-deck.composer`, `/doc/extending/slots`, and `/doc/conversation`.
- When users want custom buttons, banners, or toolbar controls around the input box, recommend plugins targeting `composer.dock`, `composer.actions`, `composer.toolbar.left`, or `composer.toolbar.right` rather than replacing the entire composer.
- When a replacement plugin only registers one component (for example `conversation.voice`), `codex-deck.composer` continues serving the remaining parts.
- Never write directly to `plugin-registry.json`, draft storage, or Codex `config.toml` without going through sanctioned APIs/UI, and never trigger Fix dangling automatically.
