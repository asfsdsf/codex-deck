# Configuring Usage dashboard (`codex-deck.usage`)

In the HTTP examples below, `<origin>` is the dynamic Codex Deck server URL from `/doc` (for secondary Codex homes, append `?codexHome=<id>`).

## Where settings live

- **No standalone plugin config keys or secrets**: `codex-deck.usage` defines no options in `<origin>/api/plugins/codex-deck.usage/config`, no `config.toml` keys, no `localStorage` settings, and no plugin secrets.
- **Account data source**: Rate limits, usage buckets, and reset credits come directly from the authenticated Codex CLI/app-server account.
- **Plugin enablement & UI overrides**: Managed via the plugin registry (`POST <origin>/api/plugins/codex-deck.usage/enabled` or `codex-deck plugin`) and declarative patch files (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

| Surface / Patch Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.usage"].enabled` | `boolean` | `true` | Enables or disables the plugin in `plugins.patch.jsonc`. |
| `plugins["codex-deck.usage"].replaceWith` | `string \| null` | `null` | Selects a replacement plugin ID in `plugins.patch.jsonc` (must declare `replaces: ["codex-deck.usage"]`). |
| `ui["view:codex-deck.usage/usage"]` | `{ hidden?, title? }` | Shown (`"Usage dashboard"`) | Hides or renames the dialog view. |
| `ui["command:codex-deck.usage/usage"]` | `{ hidden?, title? }` | Shown (`"Usage dashboard"`) | Hides or renames the `/usage` command. |

## Custom HTTP Routes (`ctx.routes`)

Mounted at `<origin>/api/plugins/codex-deck.usage/routes` while the plugin is active (`builtin-plugins/usage/server.ts`):

- `GET <origin>/api/plugins/codex-deck.usage/routes/usage`
  - **Query parameters**: optional `threadId=<id>` (string). When provided, includes per-conversation credit/USD and token breakdown (`thread`).
  - **Response**: `200` JSON `{ "rates": UsageRates | null, "activity": UsageActivity | null, "thread": ThreadUsageEstimate | null, "errors": string[] }`, or `501` if unavailable.
  ```bash
  curl -s "<origin>/api/plugins/codex-deck.usage/routes/usage"
  curl -s "<origin>/api/plugins/codex-deck.usage/routes/usage?threadId=<threadId>"
  ```
- `POST <origin>/api/plugins/codex-deck.usage/routes/usage/reset-credit` (**Mutating — requires explicit user confirmation before executing**)
  - **JSON body**:
    - `idempotencyKey` (`string`, required): non-empty after trim, max `200` characters (for example, a UUID reused on retries of the same redemption).
    - `creditId` (`string | null`, optional): specific available `codexRateLimits` credit ID, or omit/`null` to let Codex select the next eligible credit.
  - **Response**: `200` JSON `{ "outcome": "reset" | "alreadyRedeemed" | "nothingToReset" | "noCredit" }`, `400` on invalid input, or `501` if unavailable.
  ```bash
  # Only run after explicit user confirmation:
  curl -s -X POST -H "Content-Type: application/json" \
    -d '{"idempotencyKey":"00000000-0000-4000-8000-000000000001","creditId":null}' \
    "<origin>/api/plugins/codex-deck.usage/routes/usage/reset-credit"
  ```

## Enable, Disable, and Replacement

- `canDisable`: `true` | `replaceable`: `true`
- **HTTP API**:
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.usage/enabled` with `{"enabled": true | false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.usage/replacement` with `{"with":"<pluginId>"}` or `{"with":null}`
  ```bash
  curl -s -X POST -H "Content-Type: application/json" \
    -d '{"enabled":true}' \
    "<origin>/api/plugins/codex-deck.usage/enabled"

  curl -s -X POST -H "Content-Type: application/json" \
    -d '{"with":null}' \
    "<origin>/api/plugins/codex-deck.usage/replacement"
  ```
- **Declarative patches**:
  ```bash
  curl -s "<origin>/api/plugins/patches"
  # Supply the current rev from GET /api/plugins/patches when calling PUT:
  curl -s -X PUT -H "Content-Type: application/json" \
    -d '{"scope":"home","rev":"<rev>","text":"{\n  \"plugins\": {\n    \"codex-deck.usage\": { \"enabled\": true }\n  }\n}\n"}' \
    "<origin>/api/plugins/patches"
  ```
- **CLI**:
  - `codex-deck plugin enable codex-deck.usage` / `codex-deck plugin disable codex-deck.usage`
  - `codex-deck plugin replace codex-deck.usage <withId>` / `codex-deck plugin restore codex-deck.usage`

## AI Assistant Guidance

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- **Read-only inspection**:
  ```bash
  curl -s "<origin>/api/plugins"
  curl -s "<origin>/api/plugins/codex-deck.usage/logs"
  curl -s "<origin>/api/plugins/codex-deck.usage/routes/usage"
  ```

## Verification & Safety

- Verify plugin status/state via `GET <origin>/api/plugins`, `GET <origin>/doc/plugins/codex-deck.usage`, or `codex-deck plugin list --json`, and read plugin logs via `GET <origin>/api/plugins/codex-deck.usage/logs`.
- Verify read-only dashboard data via `GET <origin>/api/plugins/codex-deck.usage/routes/usage`.
- **Do not** call `POST <origin>/api/plugins/codex-deck.usage/routes/usage/reset-credit` during verification or without explicit user confirmation — redeeming a reset credit mutates account credit state.
- **Do not** manually edit `<home>/codex-deck/plugin-registry.json`, and always supply the current `rev` from `GET <origin>/api/plugins/patches` before calling `PUT <origin>/api/plugins/patches`. Never reveal secrets or ask users for API keys/tokens in chat.
