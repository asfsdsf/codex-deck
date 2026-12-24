# Configuring Left pane (`codex-deck.left-pane`)

## Where settings live

`codex-deck.left-pane` has **no standalone plugin config keys**, no plugin secrets, no Settings UI page, and no `config.toml` options (`GET /api/plugins/codex-deck.left-pane/config` returns an empty config).

Layout visibility, priority, replacement, and tab customization live in:
- **`plugins.patch.jsonc`** (home: `<home>/codex-deck/plugins.patch.jsonc`; global: `<main home>/codex-deck/global/plugins.patch.jsonc`)
- **Plugin HTTP API** (`/api/plugins/codex-deck.left-pane/enabled`, `/api/plugins/codex-deck.left-pane/replacement`, `/api/plugins/patches`)
- **Plugins UI** / **`codex-deck plugin` CLI**
- **Workspaces presets** (`codex-deck.workspaces` stores `left`, `leftHidden` in saved workspace layouts; runtime defaults in `usePaneLayout` are width `320` px, min `120`, max `1200`, collapsed `48` px, collapsed by default only in the browser side panel).

## Supported Options

No plugin-level `config` keys exist. Relevant `plugins.patch.jsonc` targets:

| Address / Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `ui["layout.left:codex-deck.left-pane/layout"].hidden` | `boolean` | `false` | Hides the built-in left layout. |
| `ui["layout.left:codex-deck.left-pane/layout"].priority` | `number` | `0` | Competes with package `layout.left` entries (highest priority wins). |
| `ui["pane.left:<pluginId>/<paneId>"]` | `{ hidden?, title?, order? }` | — | Hides, renames, or reorders individual tabs shown inside the left pane. |
| `plugins["codex-deck.left-pane"].enabled` | `boolean` | `true` | Enables or disables the plugin in the home/global patch. |
| `plugins["codex-deck.left-pane"].replaceWith` | `string \| null` | `null` | Replaces the built-in left layout with a package plugin. |

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `true` — disabling removes the left sidebar (a fallback Plugins button appears in the conversation header).
  - HTTP: `POST /api/plugins/codex-deck.left-pane/enabled` with `{"enabled":false}` (or `true`)
  - CLI: `codex-deck plugin disable codex-deck.left-pane` / `codex-deck plugin enable codex-deck.left-pane`
- **Replaceable (`replaceable`)**: `true` — a package registering `ctx.layouts.register("left", ...)` renders inside `PackagePane` (retaining collapse toggle, More menu, AI button, and resize handle).
  - HTTP: `POST /api/plugins/codex-deck.left-pane/replacement` with `{"with":"<package-id>"}` (or `{"with":null}` to restore)
  - CLI: `codex-deck plugin replace codex-deck.left-pane <package-id>` / `codex-deck plugin restore codex-deck.left-pane`

## Verification & Safety

- Verify active layout and patches via `GET /api/plugins`, `GET /api/plugins/patches`, or `GET /doc/panes/left`.
- Use `?safeMode=1` in the browser to recover if a replacement left layout fails.
- Never edit internal registry files directly or trigger Fix dangling automatically.
