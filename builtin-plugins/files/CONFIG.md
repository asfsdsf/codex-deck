# Configuring Files (`codex-deck.files`)

## Where settings live

`codex-deck.files` has **no** standalone plugin config keys (`/api/plugins/codex-deck.files/config`), `config.toml` keys, plugin secrets, Settings UI page, or `localStorage` keys.

UI placement and plugin enablement/replacement are configured via:
- **Plugins window** or HTTP API (`POST /api/plugins/codex-deck.files/enabled`).
- **`plugins.patch.jsonc`** (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`, or via `GET`/`PUT /api/plugins/patches` and `codex-deck plugin patch`).

## Supported Options

| Target / Address | Keys | Type / Values | Default | Effect |
| --- | --- | --- | --- | --- |
| `plugins["codex-deck.files"]` | `enabled` | `boolean` | `true` | Enables or disables the plugin for the target scope. |
| `plugins["codex-deck.files"]` | `replaceWith` | `string \| null` | `null` | Runs another installed plugin instead of `codex-deck.files`. |
| `ui["pane.right:codex-deck.files/files"]` | `hidden` | `boolean` | `false` | Hides the `Files` tab in the right pane. |
| `ui["pane.right:codex-deck.files/files"]` | `order` | `number` | `10` | Changes tab ordering in the right pane. |
| `ui["pane.right:codex-deck.files/files"]` | `title` | `string` | `"Files"` | Overrides the right-pane tab label. |
| `ui["pane.right:codex-deck.files/files"]` | `priority` | `number` | — | Optional patch priority override. |

In-pane sort (`name` / `type`), `foldersFirst`, source wrapping, and unsaved edit drafts are ephemeral React component state and reset on reload.

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`). Note that `codex-deck.html-preview` depends on `codex-deck.files`, so disabling `codex-deck.files` will block dependents that require it.
- **Replaceable**: Yes (`replaceable: true`).
- **HTTP toggle**:
  - `POST /api/plugins/codex-deck.files/enabled` with `{"enabled": true | false}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.files`
  - `codex-deck plugin disable codex-deck.files`
  - `codex-deck plugin replace codex-deck.files <replacementId>`
  - `codex-deck plugin restore codex-deck.files`

## Verification & Safety

- Verify active status and composition via `GET /api/plugins` or `codex-deck plugin list` (or check `/doc/plugins/codex-deck.files`).
- Validate `plugins.patch.jsonc` edits with `codex-deck plugin patch set` or `PUT /api/plugins/patches` rather than hand-editing internal plugin registry JSON files.
- Never overwrite files blindly or bypass project-root / `.git` confinement checks.
