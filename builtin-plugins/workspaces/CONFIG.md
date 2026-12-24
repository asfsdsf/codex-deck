# Configuring Workspaces (`codex-deck.workspaces`)

## Where settings live

- **Settings UI & Browser `localStorage` (`ctx.state`):** Saved workspace presets are managed in **Settings → Workspaces** and stored in browser `localStorage` via `ctx.state` under key `layouts.v1.<scope>` (full storage key `codex-deck.plugin-state/<homeId>/codex-deck.workspaces/layouts.v1.<scope>`, synced across tabs via `storage` events).
- **No server config or `config.toml` keys:** `codex-deck.workspaces` has no server config keys at `/api/plugins/codex-deck.workspaces/config`, no `config.toml` keys, and no secrets.
- **Legacy migration:** On startup, `adoptSessionsPresets()` moves any existing `codex-deck.sessions` `layouts.v1.` keys into `codex-deck.workspaces`.

## Supported Options

| Surface | Key / Address | Type / Default | Effect |
| --- | --- | --- | --- |
| `plugins.patch.jsonc` | `plugins["codex-deck.workspaces"].enabled` | `boolean` (default `true`; starts `false` if `codex-deck.sessions` was disabled before split) | Enables or disables Workspaces settings, command, and sidebar switcher |
| `plugins.patch.jsonc` | `plugins["codex-deck.workspaces"].replaceWith` | `string \| null` (default `null`) | Replaces `codex-deck.workspaces` with another plugin ID or restores it |
| `plugins.patch.jsonc` | `ui["settings:codex-deck.workspaces/codex-deck.workspaces"]` | `{ hidden?, order?, title? }` | Hides, reorders, or renames the Workspaces page in Settings |
| `plugins.patch.jsonc` | `ui["command:codex-deck.workspaces/workspaces"]` | `{ hidden?, order?, title? }` | Hides or customizes the `/workspaces` command |
| `plugins.patch.jsonc` | `ui["slot.app.sidebar:codex-deck.workspaces/workspaces"]` | `{ hidden?, order?, title? }` | Hides or reorders the sidebar **Switch workspace** dropdown |

Each saved `WorkspacePreset` in `layouts.v1.<scope>` stores `name` (1–64 chars), `view`, `project`, `item`, `left`, `right`, `composer`, `leftHidden`, `rightHidden`, `tool`, `secondary`, `fraction` (`0.2`–`0.8`), and `list` (`SessionListViewOptions`).

## Enable, Disable, and Replacement

- **Dependency note:** Depends on `codex-deck.sessions` (required built-in).
- **Disable / enable via HTTP:** `POST /api/plugins/codex-deck.workspaces/enabled` with `{"enabled":false}` or `{"enabled":true}`.
- **Disable / enable via CLI:**
  - `codex-deck plugin disable codex-deck.workspaces`
  - `codex-deck plugin enable codex-deck.workspaces`
- **Replacement (`canDisable: true`, `replaceable: true`):**
  - `POST /api/plugins/codex-deck.workspaces/replacement` with `{"with":"<pluginId>"}` (or `null` to restore).
  - `codex-deck plugin replace codex-deck.workspaces <pluginId>` / `codex-deck plugin restore codex-deck.workspaces`.

## Verification & Safety

- Verify plugin status and patch pins with `codex-deck plugin list --all` or `GET /doc/plugins/codex-deck.workspaces/config`.
- Verify presets in **Settings → Workspaces** (saving a preset makes the **Switch workspace** selector appear in the left sidebar).
- **Safety:** Do not hand-edit `<home>/codex-deck/plugin-registry.json`; when inspecting or repairing `localStorage`, back up or leave invalid JSON alone (`readPresets` safely ignores malformed rows).
