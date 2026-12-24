# Configuring Conversation (`codex-deck.conversation`)

## Where settings live

- **Standalone plugin config (`/api/plugins/codex-deck.conversation/config`)**: None. `codex-deck.conversation` has no plugin-level `config` schema (`config` is `null`).
- **App shell / browser `localStorage`**: Theme, browser title mode, appearance settings, and conversation hover settings used inside the conversation UI are managed by the app shell / Settings (`codex-deck.settings`) rather than this plugin's config.
- **UI & replacement (`plugins.patch.jsonc` / registry)**: Individual shell components can be patched via `ui` entries or replaced part-by-part by another plugin via `replaceWith`.

## Supported Options

`codex-deck.conversation` exposes no plugin config keys. Each registered component can be addressed in `plugins.patch.jsonc` under `"ui"` (supporting `hidden`, `order`, `priority`, `title`):

- `component.app.fullscreen-button:codex-deck.conversation/component`
- `component.app.theme-button:codex-deck.conversation/component`
- `component.app.notices:codex-deck.conversation/component`
- `component.conversation.canvas:codex-deck.conversation/component`
- `component.conversation.diff-guide:codex-deck.conversation/component`
- `component.conversation.plugin-tips:codex-deck.conversation/component`
- `component.conversation.hook-wait:codex-deck.conversation/component`
- `component.conversation.held-notice:codex-deck.conversation/component`
- `component.conversation.empty-header:codex-deck.conversation/component`
- `component.conversation.header:codex-deck.conversation/component`
- `component.conversation.search:codex-deck.conversation/component`
- `component.conversation.side-chats:codex-deck.conversation/component`
- `component.conversation.view:codex-deck.conversation/component`
- `component.conversation.empty:codex-deck.conversation/component`
- `component.terminal.header:codex-deck.conversation/component`
- `component.workflow.header:codex-deck.conversation/component`

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `false` (required built-in). `POST /api/plugins/codex-deck.conversation/enabled` with `{"enabled":false}` and `codex-deck plugin disable codex-deck.conversation` are rejected.
- **Replaceable (`replaceable`)**: `true` (member of `SHELL_PART_PLUGINS`, not in `PROTECTED_PLUGINS`). Replace via `POST /api/plugins/codex-deck.conversation/replacement` (`{"with":"<pkgId>"}`), `codex-deck plugin replace codex-deck.conversation <pkgId>`, or `"replaceWith"` in `plugins.patch.jsonc`. Uncovered parts stay active from `codex-deck.conversation`. Restore with `{"with":null}` or `codex-deck plugin restore codex-deck.conversation`.

## Verification & Safety

- Verify active component replacements and patch rules via `GET /api/plugins`, `GET /api/plugins/patches`, or `/doc/plugins/codex-deck.conversation`.
- Do not directly edit `plugin-registry.json`; use the Plugins UI, HTTP endpoints, or `codex-deck plugin` CLI.
