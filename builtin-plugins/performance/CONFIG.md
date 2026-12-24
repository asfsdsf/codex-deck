# Configuring Performance (`codex-deck.performance`)

All HTTP URLs below use `<origin>` (the dynamic Codex Deck server URL from `/doc`); append `?codexHome=<id>` when targeting a secondary Codex home.

## Where settings live

- **No standalone plugin config keys, `config.toml` keys, `localStorage` keys, RPC services, custom routes, or secrets**: `codex-deck.performance` is client-only (`hasClient: true`, no server module). It stores no configuration via `GET/PUT <origin>/api/plugins/codex-deck.performance/config` or `/secrets`, exposes no RPC services (`ctx.provide`), and registers no routes under `<origin>/api/plugins/codex-deck.performance/routes/*`.
- **Ephemeral tab state**: The **Pause/Resume** toggle and **Clear samples** action live only in memory (`PerformanceSamples`) for the current browser tab and reset when the tab reloads.
- **Plugin enablement & UI overrides**: Managed via the plugin registry (`POST <origin>/api/plugins/codex-deck.performance/enabled` or `codex-deck plugin`) and declarative patch files (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

| Surface / Patch Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.performance"].enabled` | `boolean` | `true` (or follows `codex-deck.diagnostics` on first split) | Enables or disables the plugin in `plugins.patch.jsonc`. |
| `plugins["codex-deck.performance"].replaceWith` | `string \| null` | `null` | Selects a replacement plugin ID (must declare `replaces: ["codex-deck.performance"]`). |
| `ui["settings:codex-deck.performance/codex-deck.performance"]` | `{ hidden?, title?, order? }` | Shown (`"Performance"`, `order: 30`) | Hides, renames, or reorders the Settings → Performance tab (`ctx.settings.register` omits `id`, so runtime ID equals `codex-deck.performance`). |
| `ui["command:codex-deck.performance/performance"]` | `{ hidden?, title? }` | Shown (`"Performance"`) | Hides or renames the `/performance` command. |

## Enable, Disable, and Replacement

- `canDisable`: `true` | `replaceable`: `true` | `splitFrom`: `"codex-deck.diagnostics"`
- **HTTP API (mutating — confirm with user first)**:
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.performance/enabled` with `{"enabled": true | false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.performance/replacement` with `{"with":"<pluginId>"}` (or `{"with":null}` to restore; `replaceWith` is only for `plugins.patch.jsonc`).
- **CLI**:
  - `codex-deck plugin enable codex-deck.performance` / `codex-deck plugin disable codex-deck.performance`
  - `codex-deck plugin replace codex-deck.performance <withId>` / `codex-deck plugin restore codex-deck.performance`

## HTTP API (`curl`) Examples

Inspect plugin status/state, logs, and active patches:

```bash
curl -s "<origin>/api/plugins"
curl -s "<origin>/api/plugins/codex-deck.performance/logs"
curl -s "<origin>/api/plugins/patches"
```

Mutating calls below require explicit user confirmation before executing:

```bash
# Enable or disable Performance (confirm with user first)
curl -s -X POST "<origin>/api/plugins/codex-deck.performance/enabled" \
  -H "Content-Type: application/json" \
  -d '{"enabled":false}'

# Replace or restore Performance (confirm with user first)
curl -s -X POST "<origin>/api/plugins/codex-deck.performance/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":"<pluginId>"}'

# Update plugins.patch.jsonc using the current rev from GET /api/plugins/patches (confirm with user first)
curl -s -X PUT "<origin>/api/plugins/patches" \
  -H "Content-Type: application/json" \
  -d '{"scope":"home","rev":"<rev>","text":"{\"plugins\":{},\"ui\":{\"settings:codex-deck.performance/codex-deck.performance\":{\"order\":30}}}"}'
```

## AI Assistant Guidance & Safety

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation (for example, viewing ephemeral in-memory tab samples in **Settings → Performance**).
- Verify plugin state via `GET <origin>/api/plugins`, `GET <origin>/doc/plugins/codex-deck.performance`, or `codex-deck plugin list --json`.
- In the browser, open **Settings → Performance** (or run `/performance`) to confirm metrics are recording.
- **Do not** manually edit `<home>/codex-deck/plugin-registry.json`; use `<origin>/api/plugins/...` or `codex-deck plugin` commands instead.
- **Do not** overwrite `plugins.patch.jsonc` via `PUT <origin>/api/plugins/patches` without reading the current `rev` from `GET <origin>/api/plugins/patches`.
- Never trigger Fix dangling automatically, and never reveal or request secrets/API keys.
