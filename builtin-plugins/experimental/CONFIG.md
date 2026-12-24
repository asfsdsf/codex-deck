# Configuring Experimental settings (`codex-deck.experimental`)

## Where settings live

- **Plugin config (`/api/plugins/codex-deck.experimental/config`)**: None; this plugin defines no standalone plugin config keys and stores no plugin secrets.
- **Codex CLI user config (`features.<name>`)**: Saved updates call Codex app-server `config/batchWrite` with `mergeStrategy: "replace"` and `reloadUserConfig: true` on `features.<name>`. When setting a flag to `false`, `writeExperimentalFeatures` writes `null` (clearing the override) unless `feature.defaultEnabled` is `true` or `name === "daemon_auto_start"`.
- **Plugin & UI overrides (`plugins.patch.jsonc`)**: Controls plugin enablement, replacement, and UI visibility/labels in `<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`.

## Supported Options

| Setting / Address | Where | Type / Values | Default / Effect |
| --- | --- | --- | --- |
| `updates.<featureName>` | `POST .../experimental` -> Codex `features.*` | `boolean` (<= 100 keys) | Enables/disables non-`removed`, non-`deprecated` flags from `experimentalFeature/list` |
| `plugins["codex-deck.experimental"]` | `plugins.patch.jsonc` | `{ enabled?, replaceWith? }` | Enable/disable or replace plugin |
| `view:codex-deck.experimental/experimental` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the Experimental features dialog view |
| `command:codex-deck.experimental/experimental` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the `/experimental` command |

Example `plugins.patch.jsonc` override:

```jsonc
{
  "plugins": { "codex-deck.experimental": { "enabled": true } },
  "ui": { "command:codex-deck.experimental/experimental": { "hidden": false } }
}
```

## Enable, Disable, and Replacement

- `canDisable`: `true` and `replaceable`: `true` (applies to `codex` homes only; `scope: "home"`).
- **HTTP API** (`<origin>` is the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes):
  - Enable/disable *(mutating — confirm with the user before executing)*: `POST <origin>/api/plugins/codex-deck.experimental/enabled` with `{"enabled":true|false}`
  - Replace/restore *(mutating — confirm with the user before executing)*: `POST <origin>/api/plugins/codex-deck.experimental/replacement` with `{"with":"<pluginId>"}` or `{"with":null}`
- **CLI**: `codex-deck plugin enable codex-deck.experimental` / `codex-deck plugin disable codex-deck.experimental` / `codex-deck plugin replace codex-deck.experimental <withId>` / `codex-deck plugin restore codex-deck.experimental`.

## Custom HTTP Routes (`ctx.routes`)

`codex-deck.experimental` exposes no RPC service (`ctx.provide`), and mounts HTTP routes at `<origin>/api/plugins/codex-deck.experimental/routes`:

- `GET <origin>/api/plugins/codex-deck.experimental/routes/experimental` (read-only)
  - **Query parameters**: `threadId` (optional `string`).
  - **Response (`200`)**: `{ "features": ExperimentalFeature[] }` where each item has `{ name, stage, displayName, description, announcement, enabled, defaultEnabled }`. Returns HTTP `501` if unavailable.
- `POST <origin>/api/plugins/codex-deck.experimental/routes/experimental` (**mutating — require explicit user confirmation before executing**)
  - **Request body**: `{ "updates": Record<string, boolean>, "threadId"?: string | null }` (`updates` must be a plain object with boolean values and at most 100 entries; `removed` and `deprecated` features cannot be changed; returns HTTP `400` on invalid payload or `501` if unavailable).
  - **Response (`200`)**: `{ "features": ExperimentalFeature[], "warning": string | null }` (`warning` is non-null if higher-priority configuration overrode a requested setting).

Ready-to-run `curl` examples (replace `<origin>` with the server URL from `/doc`):

```bash
# List experimental features advertised by the connected Codex server (read-only)
curl -sS "<origin>/api/plugins/codex-deck.experimental/routes/experimental"
curl -sS "<origin>/api/plugins/codex-deck.experimental/routes/experimental?threadId=<threadId>"

# Check plugin status/state and patches (read-only; never use /status or /state)
curl -sS "<origin>/api/plugins"
curl -sS "<origin>/api/plugins/patches"

# Update experimental feature flags (mutating: require explicit user confirmation)
curl -sS -X POST "<origin>/api/plugins/codex-deck.experimental/routes/experimental" \
  -H "Content-Type: application/json" \
  -d '{"updates":{"<featureName>":true},"threadId":null}'

# Enable/disable or replace/restore the plugin (mutating: require explicit user confirmation)
curl -sS -X POST "<origin>/api/plugins/codex-deck.experimental/enabled" \
  -H "Content-Type: application/json" \
  -d '{"enabled":true}'
curl -sS -X POST "<origin>/api/plugins/codex-deck.experimental/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":null}'
```

## AI Assistant Guidance & Safety

- **Prefer API-first over browser UI**: Always prefer calling the documented HTTP endpoints above via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or registered `deck-action` supports the requested operation.
- **Require explicit confirmation for mutations**: `POST .../routes/experimental`, `POST .../enabled`, `POST .../replacement`, and `PUT /api/plugins/patches` modify configuration or plugin state; confirm with the user before running them.
- Never write `~/.codex/config.toml` directly without explicit user confirmation, never submit more than 100 keys in `updates` (server rejects with HTTP `400`), never modify plugin registry files directly, always read `rev` from `GET /api/plugins/patches` before `PUT /api/plugins/patches`, and never trigger `Fix dangling` automatically (manual-only).
