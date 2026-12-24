# Configuring Usage dashboard (`codex-deck.usage`)

## Where settings live

- **No standalone plugin config keys or secrets**: `codex-deck.usage` defines no options in `/api/plugins/codex-deck.usage/config`, no `config.toml` keys, no `localStorage` settings, and no plugin secrets.
- **Account data source**: Rate limits, usage buckets, and reset credits come directly from the authenticated Codex CLI/app-server account.
- **Plugin enablement & UI overrides**: Managed via the plugin registry (`POST /api/plugins/codex-deck.usage/enabled` or `codex-deck plugin`) and declarative patch files (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

| Surface / Patch Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.usage"].enabled` | `boolean` | `true` | Enables or disables the plugin in `plugins.patch.jsonc`. |
| `plugins["codex-deck.usage"].replaceWith` | `string \| null` | `null` | Selects a replacement plugin ID (must declare `replaces: ["codex-deck.usage"]`). |
| `ui["view:codex-deck.usage/usage"]` | `{ hidden?, title? }` | Shown (`"Usage dashboard"`) | Hides or renames the dialog view. |
| `ui["command:codex-deck.usage/usage"]` | `{ hidden?, title? }` | Shown (`"Usage dashboard"`) | Hides or renames the `/usage` command. |

## Enable, Disable, and Replacement

- `canDisable`: `true` | `replaceable`: `true`
- **HTTP API**:
  - Enable/disable: `POST /api/plugins/codex-deck.usage/enabled` with `{"enabled": true | false}`
  - Replace/restore: `POST /api/plugins/codex-deck.usage/replacement` with `{"replaceWith": "<pluginId>" | null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.usage` / `codex-deck plugin disable codex-deck.usage`
  - `codex-deck plugin replace codex-deck.usage <withId>` / `codex-deck plugin restore codex-deck.usage`

## Verification & Safety

- Verify plugin state via `GET /api/plugins`, `GET /doc/plugins/codex-deck.usage`, or `codex-deck plugin list --json`.
- Verify read-only dashboard data via `GET /api/plugins/codex-deck.usage/routes/usage` (returns `{ rates, activity, thread, errors }` or HTTP 501 if unavailable).
- **Do not** call `POST /api/plugins/codex-deck.usage/routes/usage/reset-credit` during verification or without explicit user confirmation — redeeming a reset credit mutates account credit state.
- **Do not** manually edit `<home>/codex-deck/plugin-registry.json`, and always supply the current `rev` from `GET /api/plugins/patches` before calling `PUT /api/plugins/patches`.
