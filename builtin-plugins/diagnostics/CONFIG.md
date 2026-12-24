# Configuring Configuration diagnostics (`codex-deck.diagnostics`)

## Where settings live

- **No standalone plugin config keys or secrets**: `codex-deck.diagnostics` defines no options in `/api/plugins/codex-deck.diagnostics/config`, no `config.toml` keys, no `localStorage` settings, and no plugin secrets.
- **Plugin enablement & UI overrides**: Managed via the plugin registry (`POST /api/plugins/codex-deck.diagnostics/enabled` or `codex-deck plugin`) and declarative patch files (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).
- **Inspected settings**: The configuration layers and requirements shown in the view come read-only from the connected Codex CLI/app-server (`config/read`, `configRequirements/read`).

## Supported Options

| Surface / Patch Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.diagnostics"].enabled` | `boolean` | `true` | Enables or disables the plugin in `plugins.patch.jsonc`. |
| `plugins["codex-deck.diagnostics"].replaceWith` | `string \| null` | `null` | Selects a replacement plugin ID (must declare `replaces: ["codex-deck.diagnostics"]`). |
| `ui["view:codex-deck.diagnostics/debug-config"]` | `{ hidden?, title? }` | Shown (`"Configuration diagnostics"`) | Hides or renames the dialog view. |
| `ui["command:codex-deck.diagnostics/debug-config"]` | `{ hidden?, title? }` | Shown (`"Configuration diagnostics"`) | Hides or renames the `/debug-config` command. |

## Enable, Disable, and Replacement

- `canDisable`: `true` | `replaceable`: `true`
- **HTTP API**:
  - Enable/disable: `POST /api/plugins/codex-deck.diagnostics/enabled` with `{"enabled": true | false}`
  - Replace/restore: `POST /api/plugins/codex-deck.diagnostics/replacement` with `{"replaceWith": "<pluginId>" | null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.diagnostics` / `codex-deck plugin disable codex-deck.diagnostics`
  - `codex-deck plugin replace codex-deck.diagnostics <withId>` / `codex-deck plugin restore codex-deck.diagnostics`
- **Note on split plugins**: `codex-deck.warnings` and `codex-deck.performance` declare `splitFrom: "codex-deck.diagnostics"`. If `codex-deck.diagnostics` was already disabled before those plugins have explicit entries in `plugin-registry.json`, they inherit disabled state by default until explicitly enabled.

## Verification & Safety

- Verify plugin state via `GET /api/plugins`, `GET /doc/plugins/codex-deck.diagnostics`, or `codex-deck plugin list --json`.
- Verify the diagnostics endpoint returns HTTP 200 (or 501 if the connected client does not implement `getConfigDiagnostics`) via `GET /api/plugins/codex-deck.diagnostics/routes/debug-config`.
- **Do not** manually edit `<home>/codex-deck/plugin-registry.json` — use `/api/plugins/...` or `codex-deck plugin` commands so directory locks and atomic writes are preserved.
- **Do not** use `PUT /api/plugins/patches` without first reading the current revision (`rev`) via `GET /api/plugins/patches`.
