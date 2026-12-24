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

- `<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` to target a secondary Codex home).
- `codex-deck.conversation` is client-only and registers no exposed RPC services (`/api/plugins/services/...`) or custom HTTP routes (`/api/plugins/codex-deck.conversation/routes/...`).

### HTTP API `curl` Recipes

```bash
# Inspect plugin state, composition, and active components
curl -s <origin>/api/plugins

# Confirm empty plugin config and inspect logs
curl -s <origin>/api/plugins/codex-deck.conversation/config
curl -s <origin>/api/plugins/codex-deck.conversation/logs

# Read plugins.patch.jsonc files (and rev tokens for PUT /api/plugins/patches)
curl -s <origin>/api/plugins/patches

# Read live conversation and plugin docs
curl -s <origin>/doc/plugins/codex-deck.conversation
curl -s <origin>/doc/conversation
```

Mutating calls below require explicit user confirmation before executing:

```bash
# Replace conversation shell parts with a package plugin (or restore with {"with":null})
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"with":"<pkgId>"}' \
  <origin>/api/plugins/codex-deck.conversation/replacement

# Update plugins.patch.jsonc (use rev from GET /api/plugins/patches)
curl -s -X PUT -H "Content-Type: application/json" \
  -d '{"scope":"home","text":"{\"ui\":{\"component.conversation.search:codex-deck.conversation/component\":{\"hidden\":true}}}","rev":"<rev>"}' \
  <origin>/api/plugins/patches
```

## AI Assistant Guidance

- Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Require explicit user confirmation before running mutating requests (`replacement`, `PUT /api/plugins/patches`).
- Do not directly edit `plugin-registry.json` or Codex rollout files, and never trigger Fix dangling automatically (`fixDanglingTurns` is manual-only).
