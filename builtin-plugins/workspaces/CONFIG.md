# Configuring Workspaces (`codex-deck.workspaces`)

All HTTP URLs below use `<origin>` (the dynamic Codex Deck server URL from `/doc`); append `?codexHome=<id>` when targeting a secondary Codex home.

## Where settings live

- **Settings UI & Browser `localStorage` (`ctx.state`):** Saved workspace presets are managed in **Settings → Workspaces** and stored in browser `localStorage` via `ctx.state` under key `layouts.v1.<scope>` (full storage key `codex-deck.plugin-state/<homeId>/codex-deck.workspaces/layouts.v1.<scope>`, synced across tabs via `storage` events).
- **No server config, RPC services, or custom routes:** `codex-deck.workspaces` is client-only (`hasClient: true`, no server module). It has no server config keys at `GET/PUT <origin>/api/plugins/codex-deck.workspaces/config`, no `config.toml` keys, no secrets, no exposed RPC services (`ctx.provide`), and no custom routes under `<origin>/api/plugins/codex-deck.workspaces/routes/*`.
- **Legacy migration:** On startup, `adoptSessionsPresets()` moves any existing `codex-deck.sessions` `layouts.v1.` keys into `codex-deck.workspaces`.

## Supported Options

| Surface | Key / Address | Type / Default | Effect |
| --- | --- | --- | --- |
| `plugins.patch.jsonc` | `plugins["codex-deck.workspaces"].enabled` | `boolean` (default `true`; starts `false` if `codex-deck.sessions` was disabled before split) | Enables or disables Workspaces settings, command, and sidebar switcher |
| `plugins.patch.jsonc` | `plugins["codex-deck.workspaces"].replaceWith` | `string \| null` (default `null`) | Replaces `codex-deck.workspaces` with another plugin ID or restores it |
| `plugins.patch.jsonc` | `ui["settings:codex-deck.workspaces/codex-deck.workspaces"]` | `{ hidden?, order?, title? }` | Hides, reorders, or renames the Workspaces page in Settings |
| `plugins.patch.jsonc` | `ui["command:codex-deck.workspaces/workspaces"]` | `{ hidden?, order?, title? }` | Hides or customizes the `/workspaces` command |
| `plugins.patch.jsonc` | `ui["slot.app.sidebar:codex-deck.workspaces/workspaces"]` | `{ hidden?, order?, title? }` | Hides or reorders the sidebar **Switch workspace** dropdown |

Each saved `WorkspacePreset` in `layouts.v1.<scope>` stores `name` (1–64 chars), `view` (`"session" | "terminal" | "workflow"`), `project`, `item`, `left`, `right`, `composer`, `leftHidden`, `rightHidden`, `tool`, `secondary`, `fraction` (`0.2`–`0.8`), and `list` (`SessionListViewOptions`).

## Enable, Disable, and Replacement

- **Dependency note:** Depends on `codex-deck.sessions` (required built-in).
- **Disable / enable via HTTP (mutating — confirm with user first):** `POST <origin>/api/plugins/codex-deck.workspaces/enabled` with `{"enabled":false}` or `{"enabled":true}`.
- **Disable / enable via CLI:**
  - `codex-deck plugin disable codex-deck.workspaces`
  - `codex-deck plugin enable codex-deck.workspaces`
- **Replacement (`canDisable: true`, `replaceable: true`; mutating — confirm with user first):**
  - `POST <origin>/api/plugins/codex-deck.workspaces/replacement` with `{"with":"<pluginId>"}` (or `{"with":null}` to restore).
  - `codex-deck plugin replace codex-deck.workspaces <pluginId>` / `codex-deck plugin restore codex-deck.workspaces`.

## HTTP API (`curl`) Examples

Inspect plugin status/state, logs, and active `plugins.patch.jsonc` files:

```bash
curl -s "<origin>/api/plugins"
curl -s "<origin>/api/plugins/codex-deck.workspaces/logs"
curl -s "<origin>/api/plugins/patches"
```

Mutating calls below require explicit user confirmation before executing:

```bash
# Enable or disable Workspaces (confirm with user first)
curl -s -X POST "<origin>/api/plugins/codex-deck.workspaces/enabled" \
  -H "Content-Type: application/json" \
  -d '{"enabled":false}'

# Replace or restore Workspaces (confirm with user first)
curl -s -X POST "<origin>/api/plugins/codex-deck.workspaces/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":"<pluginId>"}'

# Update plugins.patch.jsonc using the current rev from GET /api/plugins/patches (confirm with user first)
curl -s -X PUT "<origin>/api/plugins/patches" \
  -H "Content-Type: application/json" \
  -d '{"scope":"home","rev":"<rev>","text":"{\"plugins\":{},\"ui\":{\"settings:codex-deck.workspaces/codex-deck.workspaces\":{\"order\":5}}}"}'
```

## AI Assistant Guidance & Safety

- **API-first rule:** Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation (for example, saving or applying browser-local presets in **Settings → Workspaces**).
- Verify plugin status and patch pins with `codex-deck plugin list --all`, `GET <origin>/api/plugins`, or `GET <origin>/doc/plugins/codex-deck.workspaces/config`.
- Verify presets in **Settings → Workspaces** (saving a preset makes the **Switch workspace** selector appear in the left sidebar).
- **Safety:** Do not hand-edit `<home>/codex-deck/plugin-registry.json`, never trigger Fix dangling automatically, and never alter `codex-deck.plugin-state/...` keys in `localStorage` without user confirmation (`readPresets` safely ignores malformed rows).
