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

## Exposed RPC Service API (HTTP)

`codex-deck.session-process` exposes service `codex-deck.session-process` via `POST <origin>/api/plugins/services/codex-deck.session-process/<method>` with `-H "Content-Type: application/json"` and `{"params": {...}}` (`<origin>` is the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes). Synchronous calls return HTTP `200` `{"done":true,"result":...}`; long-running calls return HTTP `202` `{"done":false,"jobId":"<id>"}` (poll `GET <origin>/api/plugins/jobs/<jobId>`, cancel with `DELETE`).

| Method | `params` shape | Effect |
| --- | --- | --- |
| `list` | `{}` | Read-only. Returns `{ supported, sessions: [{ sessionId, status }] }` (`"idle" \| "active" \| "error" \| "stopping"`). |
| `start` | `{"sessionId":"<threadId>"}` | **Mutating — confirm with user first.** Starts/loads the session in the app-server. |
| `stop` | `{"sessionId":"<threadId>"}` | **Mutating — confirm with user first.** Stops/unloads the held session process. |

```bash
# List held session processes
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.session-process/list" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

# Start or stop a session process (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.session-process/start" \
  -H "Content-Type: application/json" \
  -d '{"params":{"sessionId":"<threadId>"}}'
```

## Enable, Disable, and Replacement

- **Disable / enable in a Codex home:**
  - `POST <origin>/api/plugins/codex-deck.session-process/enabled` with `{"enabled":false}` or `{"enabled":true}`.
  - `codex-deck plugin disable codex-deck.session-process` / `codex-deck plugin enable codex-deck.session-process`.
- **Toggle Agent-home support:** `POST <origin>/api/plugins/codex-deck.session-process/homes` with `{"kind":"agent","enabled":true|false}`.
- **Replacement (`canDisable: true`, `replaceable: true`):**
  - `POST <origin>/api/plugins/codex-deck.session-process/replacement` with `{"with":"<pluginId>"}` (or `{"with":null}` to restore).
  - `codex-deck plugin replace codex-deck.session-process <pluginId>` / `codex-deck plugin restore codex-deck.session-process`.

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP / RPC endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify plugin status and pins via `GET <origin>/api/plugins`, `codex-deck plugin list --all`, or `GET <origin>/doc/plugins/codex-deck.session-process/config`.
- Verify live service responsiveness with `POST <origin>/api/plugins/services/codex-deck.session-process/list` (`{"params":{}}`).
- **Safety:** Do not hand-edit `<home>/codex-deck/plugin-registry.json`; do not call `stop` on active sessions without user confirmation.
