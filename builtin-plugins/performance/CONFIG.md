# Configuring Performance (`codex-deck.performance`)

## Where settings live

- **No standalone plugin config keys, `config.toml` keys, `localStorage` keys, or secrets**: `codex-deck.performance` stores no persistent configuration via `/api/plugins/codex-deck.performance/config` or `/secrets`.
- **Ephemeral tab state**: The **Pause/Resume** toggle and **Clear samples** action live only in memory (`PerformanceSamples`) for the current browser tab and reset when the tab reloads.
- **Plugin enablement & UI overrides**: Managed via the plugin registry (`POST /api/plugins/codex-deck.performance/enabled` or `codex-deck plugin`) and declarative patch files (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

| Surface / Patch Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.performance"].enabled` | `boolean` | `true` (or follows `codex-deck.diagnostics` on first split) | Enables or disables the plugin in `plugins.patch.jsonc`. |
| `plugins["codex-deck.performance"].replaceWith` | `string \| null` | `null` | Selects a replacement plugin ID (must declare `replaces: ["codex-deck.performance"]`). |
| `ui["settings:codex-deck.performance/codex-deck.performance"]` | `{ hidden?, title?, order? }` | Shown (`"Performance"`, `order: 30`) | Hides, renames, or reorders the Settings → Performance tab (`ctx.settings.register` omits `id`, so runtime ID equals `codex-deck.performance`). |
| `ui["command:codex-deck.performance/performance"]` | `{ hidden?, title? }` | Shown (`"Performance"`) | Hides or renames the `/performance` command. |

## Enable, Disable, and Replacement

- `canDisable`: `true` | `replaceable`: `true` | `splitFrom`: `"codex-deck.diagnostics"`
- **HTTP API**:
  - Enable/disable: `POST /api/plugins/codex-deck.performance/enabled` with `{"enabled": true | false}`
  - Replace/restore: `POST /api/plugins/codex-deck.performance/replacement` with `{"replaceWith": "<pluginId>" | null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.performance` / `codex-deck plugin disable codex-deck.performance`
  - `codex-deck plugin replace codex-deck.performance <withId>` / `codex-deck plugin restore codex-deck.performance`

## Verification & Safety

- Verify plugin state via `GET /api/plugins`, `GET /doc/plugins/codex-deck.performance`, or `codex-deck plugin list --json`.
- In the browser, open **Settings → Performance** (or run `/performance`) to confirm metrics are recording.
- **Do not** manually edit `<home>/codex-deck/plugin-registry.json`; use `/api/plugins/...` or `codex-deck plugin` commands instead.
- **Do not** overwrite `plugins.patch.jsonc` via `PUT /api/plugins/patches` without reading the current `rev` from `GET /api/plugins/patches`.
