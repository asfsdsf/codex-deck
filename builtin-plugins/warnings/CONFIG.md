# Configuring Retained warnings (`codex-deck.warnings`)

## Where settings live

- **No standalone plugin config keys or secrets**: `codex-deck.warnings` defines no options in `/api/plugins/codex-deck.warnings/config`, no `config.toml` keys, no `localStorage` settings, and no plugin secrets.
- **Retention behavior**: The 256-entry warning buffer in `OperationalNotificationStore` (`api/operational-notifications.ts`) is fixed in code and is not user-configurable.
- **Plugin enablement & UI overrides**: Managed via the plugin registry (`POST /api/plugins/codex-deck.warnings/enabled` or `codex-deck plugin`) and declarative patch files (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

| Surface / Patch Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.warnings"].enabled` | `boolean` | `true` (or follows `codex-deck.diagnostics` on first split) | Enables or disables the plugin in `plugins.patch.jsonc`. |
| `plugins["codex-deck.warnings"].replaceWith` | `string \| null` | `null` | Selects a replacement plugin ID (must declare `replaces: ["codex-deck.warnings"]`). |
| `ui["view:codex-deck.warnings/warnings"]` | `{ hidden?, title? }` | Shown (`"Retained warnings"`) | Hides or renames the dialog view. |
| `ui["command:codex-deck.warnings/warnings"]` | `{ hidden?, title? }` | Shown (`"Retained warnings"`) | Hides or renames the `/warnings` command. |

## Enable, Disable, and Replacement

- `canDisable`: `true` | `replaceable`: `true` | `splitFrom`: `"codex-deck.diagnostics"`
- **HTTP API**:
  - Enable/disable: `POST /api/plugins/codex-deck.warnings/enabled` with `{"enabled": true | false}`
  - Replace/restore: `POST /api/plugins/codex-deck.warnings/replacement` with `{"replaceWith": "<pluginId>" | null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.warnings` / `codex-deck plugin disable codex-deck.warnings`
  - `codex-deck plugin replace codex-deck.warnings <withId>` / `codex-deck plugin restore codex-deck.warnings`

## Verification & Safety

- Verify plugin state via `GET /api/plugins`, `GET /doc/plugins/codex-deck.warnings`, or `codex-deck plugin list --json`.
- Verify the warnings route via `GET /api/plugins/codex-deck.warnings/routes/warnings` (returns `{"warnings": [...]}` or HTTP 501 if unsupported).
- **Do not** manually edit `<home>/codex-deck/plugin-registry.json`; always use the HTTP API or `codex-deck plugin` CLI.
- **Do not** edit `plugins.patch.jsonc` blindly over HTTP — read the current `rev` with `GET /api/plugins/patches` before calling `PUT /api/plugins/patches`.
