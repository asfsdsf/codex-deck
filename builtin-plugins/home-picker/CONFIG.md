# Configuring Home picker (`codex-deck.home-picker`)

## Where settings live

- **Standalone plugin config (`/api/plugins/codex-deck.home-picker/config`)**: None. `codex-deck.home-picker` defines no plugin-level `config` keys (`config` is `null` by default).
- **Configured homes & providers**: The entries shown in the picker come from Codex Deck's configured Codex homes (`GET /api/codex-homes`), ACP agent homes (`codex-deck.agents`), and LLM chat providers (Settings / main home configuration).
- **UI & replacement (`plugins.patch.jsonc`)**: Controlled via `ui` patch entries or plugin replacement (`replaceWith`).

## Supported Options

`codex-deck.home-picker` exposes no plugin `config` options. Its registered shell component can be addressed in `plugins.patch.jsonc` under `"ui"` (`hidden`, `order`, `priority`, `title`):

| UI Address | Supported `ui` Patch Keys | Effect |
| --- | --- | --- |
| `component.app.home-picker:codex-deck.home-picker/component` | `hidden`, `order`, `priority`, `title` | Controls UI patch properties for the `app.home-picker` component |

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `false` (required built-in). `POST /api/plugins/codex-deck.home-picker/enabled` with `{"enabled":false}` and `codex-deck plugin disable codex-deck.home-picker` are rejected.
- **Replaceable (`replaceable`)**: `true` (member of `SHELL_PART_PLUGINS`, not in `PROTECTED_PLUGINS`). Replace via `POST /api/plugins/codex-deck.home-picker/replacement` (`{"with":"<pkgId>"}`), `codex-deck plugin replace codex-deck.home-picker <pkgId>`, or `"replaceWith"` in `plugins.patch.jsonc`. Restore with `{"with":null}` or `codex-deck plugin restore codex-deck.home-picker`.

## Verification & Safety

- `<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` to target a secondary Codex home).
- `codex-deck.home-picker` is client-only and registers no exposed RPC services (`/api/plugins/services/...`) or custom HTTP routes (`/api/plugins/codex-deck.home-picker/routes/...`).

### HTTP API `curl` Recipes

```bash
# List all configured Codex homes, ACP agent homes, and LLM chat providers
curl -s <origin>/api/codex-homes

# Read current activity across all homes without starting a runtime
curl -s <origin>/api/codex-homes/activity

# Inspect plugin state, composition, and active components
curl -s <origin>/api/plugins

# Confirm empty plugin config and inspect logs
curl -s <origin>/api/plugins/codex-deck.home-picker/config
curl -s <origin>/api/plugins/codex-deck.home-picker/logs

# Read plugins.patch.jsonc files (and rev tokens for PUT /api/plugins/patches)
curl -s <origin>/api/plugins/patches

# Read live homes and home-picker plugin docs
curl -s <origin>/doc/homes
curl -s <origin>/doc/plugins/codex-deck.home-picker
```

Mutating calls below require explicit user confirmation before executing:

```bash
# Replace home-picker with a package plugin (or restore with {"with":null})
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"with":"<pkgId>"}' \
  <origin>/api/plugins/codex-deck.home-picker/replacement

# Update plugins.patch.jsonc (use rev from GET /api/plugins/patches)
curl -s -X PUT -H "Content-Type: application/json" \
  -d '{"scope":"home","text":"{\"ui\":{\"component.app.home-picker:codex-deck.home-picker/component\":{\"hidden\":true}}}","rev":"<rev>"}' \
  <origin>/api/plugins/patches
```

## AI Assistant Guidance

- Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Require explicit user confirmation before running mutating requests (`replacement`, `PUT /api/plugins/patches`).
- Do not edit `plugin-registry.json` manually, and never request or echo chat-provider API keys or agent credentials.
