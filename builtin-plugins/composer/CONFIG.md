# Configuring Message composer (`codex-deck.composer`)

## Where settings live

- **Standalone plugin config (`/api/plugins/codex-deck.composer/config`)**: None. `codex-deck.composer` defines no per-plugin configuration keys (`config` is `null` by default).
- **Browser `localStorage` & `sessionStorage`**:
  - `codex-deck:voice-transcript-open` (`"1"` or `"0"`, default open unless `"0"`) in `VoiceSessionBar` remembers whether the voice transcript drawer is expanded.
  - Draft persistence is governed by `codex-deck.drafts`; prompt history (`codex-deck:message-history:v1`) and plan-mode state (`codex-deck:session-plan-mode:v1` in `sessionStorage`) are managed by the app shell (`codex-deck.state`).
- **Codex CLI / Settings UI**: Model, reasoning effort, service tier, and permission presets come from Codex CLI/home configuration and Settings; draft translation uses `codex-deck.translation`.
- **UI & replacement (`plugins.patch.jsonc`)**: Individual parts can be addressed via `ui` patches or replaced part-by-part via `replaceWith`.

## Supported Options

`codex-deck.composer` has no plugin `config` keys. Its registered shell components accept `plugins.patch.jsonc` `ui` entries (`hidden`, `order`, `priority`, `title`):

- `component.conversation.composer:codex-deck.composer/component`
- `component.conversation.composer-card:codex-deck.composer/component`
- `component.conversation.voice:codex-deck.composer/component`
- `component.conversation.ide-context:codex-deck.composer/component`

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `false` (required built-in). `POST /api/plugins/codex-deck.composer/enabled` with `{"enabled":false}` and `codex-deck plugin disable codex-deck.composer` are rejected.
- **Replaceable (`replaceable`)**: `true` (member of `SHELL_PART_PLUGINS`, not in `PROTECTED_PLUGINS`). Replace via `POST /api/plugins/codex-deck.composer/replacement` (`{"with":"<pkgId>"}`), `codex-deck plugin replace codex-deck.composer <pkgId>`, or `"replaceWith"` in `plugins.patch.jsonc`. Uncovered parts keep running from `codex-deck.composer`. Restore with `{"with":null}` or `codex-deck plugin restore codex-deck.composer`.

## Verification & Safety

- `<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` to target a secondary Codex home).
- `codex-deck.composer` is client-only and registers no exposed RPC services (`/api/plugins/services/...`) or custom HTTP routes (`/api/plugins/codex-deck.composer/routes/...`).

### HTTP API `curl` Recipes

```bash
# Inspect plugin state, composition, and active components
curl -s <origin>/api/plugins

# Confirm empty plugin config and inspect logs
curl -s <origin>/api/plugins/codex-deck.composer/config
curl -s <origin>/api/plugins/codex-deck.composer/logs

# Read plugins.patch.jsonc files (and rev tokens for PUT /api/plugins/patches)
curl -s <origin>/api/plugins/patches

# Read live composer plugin docs
curl -s <origin>/doc/plugins/codex-deck.composer
```

Mutating calls below require explicit user confirmation before executing:

```bash
# Replace composer shell parts with a package plugin (or restore with {"with":null})
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"with":"<pkgId>"}' \
  <origin>/api/plugins/codex-deck.composer/replacement

# Update plugins.patch.jsonc (use rev from GET /api/plugins/patches)
curl -s -X PUT -H "Content-Type: application/json" \
  -d '{"scope":"home","text":"{\"ui\":{\"component.conversation.voice:codex-deck.composer/component\":{\"hidden\":true}}}","rev":"<rev>"}' \
  <origin>/api/plugins/patches
```

## AI Assistant Guidance

- Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Require explicit user confirmation before running mutating requests (`replacement`, `PUT /api/plugins/patches`).
- Do not modify `plugin-registry.json` directly, never ask users for credentials or API keys when troubleshooting model/voice/translation options, and never trigger Fix dangling automatically.
