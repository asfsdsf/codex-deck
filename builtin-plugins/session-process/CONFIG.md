# Configuring Session process (`codex-deck.session-process`)

## Where settings live

- **No standalone plugin config keys:** `codex-deck.session-process` has no server config schema, no `config.toml` keys, no Settings UI page, no browser `localStorage` keys, and no secrets.
- **Enablement, home-kind toggle & UI overrides:** Managed via the Plugins UI, `/api/plugins/codex-deck.session-process/enabled`, `/api/plugins/codex-deck.session-process/homes`, `codex-deck plugin`, or `plugins.patch.jsonc`.

## Supported Options

| Surface | Key / Address | Type / Default | Effect |
| --- | --- | --- | --- |
| `plugins.patch.jsonc` | `plugins["codex-deck.session-process"].enabled` | `boolean` (default `true`) | Enables or disables the row process mark and `codex-deck.session-process` service |
| `plugins.patch.jsonc` | `plugins["codex-deck.session-process"].replaceWith` | `string \| null` (default `null`) | Replaces `codex-deck.session-process` with another plugin ID or restores it |
| `plugins.patch.jsonc` | `ui["slot.session-list.status:codex-deck.session-process/process"]` | `{ hidden?, order?, title? }` | Hides or reorders the status mark in `session-list.status` (falls back to built-in row dots when hidden/disabled) |

Fixed runtime behavior in code (not user-configurable): server `changed` push debounce is `50` ms (`PUSH_DELAY_MS`), `sessionId` max length is `256`, and agent-home pending-start settle timeout is `4000` ms.

## Enable, Disable, and Replacement

- **Disable / enable in a Codex home:**
  - `POST /api/plugins/codex-deck.session-process/enabled` with `{"enabled":false}` or `{"enabled":true}`.
  - `codex-deck plugin disable codex-deck.session-process` / `codex-deck plugin enable codex-deck.session-process`.
- **Toggle Agent-home support:** `POST /api/plugins/codex-deck.session-process/homes` with `{"kind":"agent","enabled":true|false}`.
- **Replacement (`canDisable: true`, `replaceable: true`):**
  - `POST /api/plugins/codex-deck.session-process/replacement` with `{"with":"<pluginId>"}` (or `null` to restore).
  - `codex-deck plugin replace codex-deck.session-process <pluginId>` / `codex-deck plugin restore codex-deck.session-process`.

## Verification & Safety

- Verify plugin status and pins via `codex-deck plugin list --all` or `GET /doc/plugins/codex-deck.session-process/config`.
- Verify live service responsiveness with `POST /api/plugins/services/codex-deck.session-process/list` (`{"params":{}}`) and check `supported` and `sessions` (`status` values: `"idle"`, `"active"`, `"error"`, `"stopping"`).
- **Safety:** Do not hand-edit `<home>/codex-deck/plugin-registry.json`; do not call `stop` on active sessions without user confirmation.
