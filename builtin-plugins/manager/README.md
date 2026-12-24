# Plugin manager (`codex-deck.manager`)

Required UI built-in that provides the Plugins administration view for both Codex Deck plugins and Codex CLI marketplace plugins.

- **ID**: `codex-deck.manager` (`7a624d7c-f73e-4bf8-bb47-4f3edd1a83b2`)
- **Required**: Yes (`canDisable: false`, protected)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (`hasClient: true`)

## What it does

- Registers the `plugins` view (`PluginsAdmin`), which embeds both the Codex Deck plugins directory (`DeckPluginsDirectory`) and Codex CLI marketplace plugin management.
- Lets users browse, filter, install (folder upload, npm, Git, or local path), enable/disable, toggle per home kind (`agent`/`chat`), replace built-ins, edit plugin config/secrets, view logs, and edit `plugins.patch.jsonc`.
- Exposes a command palette entry (`plugins`) to jump directly to the Plugins view.

## UI & Server Surfaces

- **View**: `plugins` (title: `"Plugins"`, view key `codex-deck.manager/plugins`, patch address `view:codex-deck.manager/plugins`).
- **Command**: `plugins` (title: `"Plugins"`, description: `"Browse built-in and installed plugins"`, navigates to view `plugins`).
- **HTTP routes**: None under `/api/plugins/codex-deck.manager/routes/*`. It drives the host management API at `/api/plugins` (install, fetch, patches, replacement, enabled, homes, restart, logs, source, config, secrets, toggle) and Codex marketplace endpoints (`/api/codex/plugins*`).
- **Services**: None provided or injected.

## AI Assistant Guidance

- Inspect all installed/built-in plugins and live states with `GET /api/plugins` or `/doc/plugins`, and check active patch overrides with `GET /api/plugins/patches` or `/doc/extending/patches`.
- Direct users to the **Plugins** view (`codex-deck.manager/plugins`) or `codex-deck plugin` CLI commands (`list`, `init`, `add`, `remove`, `enable`, `disable`, `replace`, `restore`, `patch`, `sdk-path`).
- Never edit `plugin-registry.json` on disk directly; use `/api/plugins/*` endpoints, `codex-deck plugin ...` CLI commands, or `PUT /api/plugins/patches` (`codex-deck plugin patch set`) so host locks and validation stay intact.
- Never request or echo secret values from `/api/plugins/:id/secrets` or `secrets.json`; only secret key names are exposed.
