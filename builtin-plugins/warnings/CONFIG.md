# Configuring Retained warnings (`codex-deck.warnings`)

In the HTTP examples below, `<origin>` is the dynamic Codex Deck server URL from `/doc` (for secondary Codex homes, append `?codexHome=<id>`).

## Where settings live

- **No standalone plugin config keys or secrets**: `codex-deck.warnings` defines no options in `<origin>/api/plugins/codex-deck.warnings/config`, no `config.toml` keys, no `localStorage` settings, and no plugin secrets.
- **Retention behavior**: The 256-entry warning buffer in `OperationalNotificationStore` (`api/operational-notifications.ts`) is fixed in code and is not user-configurable.
- **Plugin enablement & UI overrides**: Managed via the plugin registry (`POST <origin>/api/plugins/codex-deck.warnings/enabled` or `codex-deck plugin`) and declarative patch files (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

| Surface / Patch Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.warnings"].enabled` | `boolean` | `true` (or follows `codex-deck.diagnostics` on first split) | Enables or disables the plugin in `plugins.patch.jsonc`. |
| `plugins["codex-deck.warnings"].replaceWith` | `string \| null` | `null` | Selects a replacement plugin ID in `plugins.patch.jsonc` (must declare `replaces: ["codex-deck.warnings"]`). |
| `ui["view:codex-deck.warnings/warnings"]` | `{ hidden?, title? }` | Shown (`"Retained warnings"`) | Hides or renames the dialog view. |
| `ui["command:codex-deck.warnings/warnings"]` | `{ hidden?, title? }` | Shown (`"Retained warnings"`) | Hides or renames the `/warnings` command. |

## Custom HTTP Routes (`ctx.routes`)

Mounted at `<origin>/api/plugins/codex-deck.warnings/routes` while the plugin is active (`builtin-plugins/warnings/server.ts`):

- `GET <origin>/api/plugins/codex-deck.warnings/routes/warnings`
  - **Query parameters**: optional `threadId=<id>` (string). Returns host-level warnings (`threadId == null`) plus warnings matching `threadId`.
  - **Response**: `200` JSON `{ "warnings": CodexOperationalNotification[] }` (entries from `warning`, `configWarning`, and `deprecationNotice`, redacted via `redactDiagnostics`), or `501` if unavailable.
  ```bash
  curl -s "<origin>/api/plugins/codex-deck.warnings/routes/warnings"
  curl -s "<origin>/api/plugins/codex-deck.warnings/routes/warnings?threadId=<threadId>"
  ```

## Enable, Disable, and Replacement

- `canDisable`: `true` | `replaceable`: `true` | `splitFrom`: `"codex-deck.diagnostics"`
- **HTTP API**:
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.warnings/enabled` with `{"enabled": true | false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.warnings/replacement` with `{"with":"<pluginId>"}` or `{"with":null}`
  ```bash
  curl -s -X POST -H "Content-Type: application/json" \
    -d '{"enabled":true}' \
    "<origin>/api/plugins/codex-deck.warnings/enabled"

  curl -s -X POST -H "Content-Type: application/json" \
    -d '{"with":null}' \
    "<origin>/api/plugins/codex-deck.warnings/replacement"
  ```
- **Declarative patches**:
  ```bash
  curl -s "<origin>/api/plugins/patches"
  # Supply the current rev from GET /api/plugins/patches when calling PUT:
  curl -s -X PUT -H "Content-Type: application/json" \
    -d '{"scope":"home","rev":"<rev>","text":"{\n  \"plugins\": {\n    \"codex-deck.warnings\": { \"enabled\": true }\n  }\n}\n"}' \
    "<origin>/api/plugins/patches"
  ```
- **CLI**:
  - `codex-deck plugin enable codex-deck.warnings` / `codex-deck plugin disable codex-deck.warnings`
  - `codex-deck plugin replace codex-deck.warnings <withId>` / `codex-deck plugin restore codex-deck.warnings`

## AI Assistant Guidance

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- **Read-only inspection**:
  ```bash
  curl -s "<origin>/api/plugins"
  curl -s "<origin>/api/plugins/codex-deck.warnings/logs"
  curl -s "<origin>/api/plugins/codex-deck.warnings/routes/warnings"
  ```

## Verification & Safety

- Verify plugin status/state via `GET <origin>/api/plugins`, `GET <origin>/doc/plugins/codex-deck.warnings`, or `codex-deck plugin list --json`, and inspect logs via `GET <origin>/api/plugins/codex-deck.warnings/logs`.
- Verify the warnings route via `GET <origin>/api/plugins/codex-deck.warnings/routes/warnings`.
- **Do not** manually edit `<home>/codex-deck/plugin-registry.json`; always use the HTTP API or `codex-deck plugin` CLI.
- **Do not** edit `plugins.patch.jsonc` blindly over HTTP — read the current `rev` with `GET <origin>/api/plugins/patches` before calling `PUT <origin>/api/plugins/patches`. Never reveal secrets or ask users for API keys/tokens in chat.
