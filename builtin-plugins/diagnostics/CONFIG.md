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
- **HTTP API** (`<origin>` is the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes):
  - Enable/disable *(mutating — confirm with the user before executing)*: `POST <origin>/api/plugins/codex-deck.diagnostics/enabled` with `{"enabled": true | false}`
  - Replace/restore *(mutating — confirm with the user before executing)*: `POST <origin>/api/plugins/codex-deck.diagnostics/replacement` with `{"with": "<pluginId>"}` or `{"with": null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.diagnostics` / `codex-deck plugin disable codex-deck.diagnostics`
  - `codex-deck plugin replace codex-deck.diagnostics <withId>` / `codex-deck plugin restore codex-deck.diagnostics`
- **Note on split plugins**: `codex-deck.warnings` and `codex-deck.performance` declare `splitFrom: "codex-deck.diagnostics"`. If `codex-deck.diagnostics` was already disabled before those plugins have explicit entries in `plugin-registry.json`, they inherit disabled state by default until explicitly enabled.

## Custom HTTP Routes (`ctx.routes`)

`codex-deck.diagnostics` exposes no RPC service (`ctx.provide`), and mounts read-only HTTP routes at `<origin>/api/plugins/codex-deck.diagnostics/routes`:

- `GET <origin>/api/plugins/codex-deck.diagnostics/routes/debug-config`
  - **Query parameters**: `threadId` (optional `string`; when provided, resolves the conversation's `cwd` via `thread/read` before calling `config/read`, otherwise inspects host defaults).
  - **Response (`200`)**: `ConfigDiagnostics` JSON (`{ cwd, config, origins, layers, requirements, requirementSources, supportsIndependentSpeedModes, errors }`), with credentials, env maps, headers, and tokens redacted (`[redacted]`). Returns HTTP `501` if the connected client does not implement `getConfigDiagnostics`.

Ready-to-run `curl` examples (replace `<origin>` with the server URL from `/doc`):

```bash
# Inspect host-default configuration layers, origins, and managed requirements (read-only)
curl -sS "<origin>/api/plugins/codex-deck.diagnostics/routes/debug-config"

# Scope diagnostics to a specific conversation's working directory (read-only)
curl -sS "<origin>/api/plugins/codex-deck.diagnostics/routes/debug-config?threadId=<threadId>"

# Check plugin status/state and logs (never use /status or /state)
curl -sS "<origin>/api/plugins"
curl -sS "<origin>/api/plugins/codex-deck.diagnostics/logs"

# Enable or disable the plugin (mutating: require explicit user confirmation)
curl -sS -X POST "<origin>/api/plugins/codex-deck.diagnostics/enabled" \
  -H "Content-Type: application/json" \
  -d '{"enabled":true}'

# Replace or restore the plugin (mutating: require explicit user confirmation)
curl -sS -X POST "<origin>/api/plugins/codex-deck.diagnostics/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":null}'
```

## AI Assistant Guidance & Safety

- **Prefer API-first over browser UI**: Always prefer calling the documented HTTP endpoints above via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or registered `deck-action` supports the requested operation.
- **Read-only vs mutating**: `GET .../routes/debug-config`, `GET /api/plugins`, `GET /api/plugins/codex-deck.diagnostics/logs`, and `GET /api/plugins/patches` are read-only. Require explicit user confirmation before calling `POST .../enabled`, `POST .../replacement`, or `PUT /api/plugins/patches`.
- **Do not** manually edit `<home>/codex-deck/plugin-registry.json` — use `/api/plugins/...` or `codex-deck plugin` commands so directory locks and atomic writes are preserved.
- **Do not** use `PUT /api/plugins/patches` without first reading the current revision (`rev`) via `GET /api/plugins/patches`.
- Never ask for or attempt to unmask redacted secrets, and never trigger `Fix dangling` automatically (manual-only).
