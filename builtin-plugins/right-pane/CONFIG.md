# Configuring Right pane (`codex-deck.right-pane`)

## Where settings live

`codex-deck.right-pane` has **no standalone plugin config keys**, no plugin secrets, no Settings UI page, and no `config.toml` options (`GET /api/plugins/codex-deck.right-pane/config` returns an empty config).

Layout visibility, priority, replacement, and tab customization live in:
- **`plugins.patch.jsonc`** (home: `<home>/codex-deck/plugins.patch.jsonc`; global: `<main home>/codex-deck/global/plugins.patch.jsonc`)
- **Plugin HTTP API** (`/api/plugins/codex-deck.right-pane/enabled`, `/api/plugins/codex-deck.right-pane/replacement`, `/api/plugins/patches`)
- **Plugins UI** / **`codex-deck plugin` CLI**
- **Workspaces presets** (`codex-deck.workspaces` stores `right`, `rightHidden`, `tool`, `secondary`, `fraction` in saved workspace layouts; runtime defaults in `usePaneLayout` are collapsed by default, width `520` px, min `120`, max `1400`, split default fraction `0.5` clamped `0.2`–`0.8`).

## Supported Options

No plugin-level `config` keys exist. Relevant `plugins.patch.jsonc` targets:

| Address / Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `ui["layout.right:codex-deck.right-pane/layout"].hidden` | `boolean` | `false` | Hides the built-in right layout in Codex homes. |
| `ui["layout.right:codex-deck.right-pane/layout"].priority` | `number` | `0` | Competes with package `layout.right` entries (highest priority wins). |
| `ui["pane.right:<pluginId>/<paneId>"]` | `{ hidden?, title?, order? }` | — | Hides, renames, or reorders individual tabs inside the right pane. |
| `plugins["codex-deck.right-pane"].enabled` | `boolean` | `true` | Enables or disables the plugin in the home/global patch. |
| `plugins["codex-deck.right-pane"].replaceWith` | `string \| null` | `null` | Replaces the built-in right layout with a package plugin. |

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `true` — disabling collapses and hides the right pane in Codex homes (Agent/Chat homes still use the built-in `RightPane` view).
  - HTTP: `POST /api/plugins/codex-deck.right-pane/enabled` with `{"enabled":false}` (or `true`)
  - CLI: `codex-deck plugin disable codex-deck.right-pane` / `codex-deck plugin enable codex-deck.right-pane`
- **Replaceable (`replaceable`)**: `true` — a package registering `ctx.layouts.register("right", ...)` renders inside `PackagePane` (retaining collapse toggle, More menu, AI button, and resize handle).
  - HTTP: `POST /api/plugins/codex-deck.right-pane/replacement` with `{"with":"<package-id>"}` (or `{"with":null}` to restore)
  - CLI: `codex-deck plugin replace codex-deck.right-pane <package-id>` / `codex-deck plugin restore codex-deck.right-pane`

## Verification & Safety

- `<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` to target a secondary Codex home).
- `codex-deck.right-pane` is client-only and registers no exposed RPC services (`/api/plugins/services/...`) or custom HTTP routes (`/api/plugins/codex-deck.right-pane/routes/...`).

### HTTP API `curl` Recipes

```bash
# Inspect plugin state, composition, and active panes
curl -s <origin>/api/plugins

# Confirm empty plugin config and inspect logs
curl -s <origin>/api/plugins/codex-deck.right-pane/config
curl -s <origin>/api/plugins/codex-deck.right-pane/logs

# Read plugins.patch.jsonc files (and rev tokens for PUT /api/plugins/patches)
curl -s <origin>/api/plugins/patches

# Read live right-pane documentation (tool tabs, split/fullscreen notes)
curl -s <origin>/doc/panes/right
```

Mutating calls below require explicit user confirmation before executing:

```bash
# Disable or re-enable right-pane
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"enabled":false}' \
  <origin>/api/plugins/codex-deck.right-pane/enabled

# Replace right-pane layout with a package plugin (or restore with {"with":null})
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"with":"<package-id>"}' \
  <origin>/api/plugins/codex-deck.right-pane/replacement

# Update plugins.patch.jsonc (use rev from GET /api/plugins/patches)
curl -s -X PUT -H "Content-Type: application/json" \
  -d '{"scope":"home","text":"{\"ui\":{\"pane.right:codex-deck.git/git\":{\"order\":1}}}","rev":"<rev>"}' \
  <origin>/api/plugins/patches
```

## AI Assistant Guidance

- Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Require explicit user confirmation before running mutating requests (`enabled`, `replacement`, `PUT /api/plugins/patches`).
- Use `?safeMode=1` in the browser to recover if a replacement right layout fails.
- Never edit internal registry files directly or trigger Fix dangling automatically (`fixDanglingTurns` is manual-only).
