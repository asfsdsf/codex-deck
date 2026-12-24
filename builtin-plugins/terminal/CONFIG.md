# Configuring Terminal (`codex-deck.terminal`)

## Where settings live

`codex-deck.terminal` has **no standalone plugin config keys** (`/api/plugins/codex-deck.terminal/config` is unused) and **no `config.toml` keys**.

- **Viewport & list preferences**: Stored per browser in `localStorage`.
- **Runtime persistence**: Terminal snapshots, bindings, and session indexes are managed automatically under `<codex-home>/codex-deck/terminal/` (`state/`, `bindings/`, `session-index/`).
- **Enablement & UI overrides**: Stored in `<home>/codex-deck/plugin-registry.json` and `plugins.patch.jsonc`.

## Supported Options

### Browser `localStorage` keys

| Key | Type / Range | Default | Effect |
| --- | --- | --- | --- |
| `codex-deck:terminal-font-size` | Integer `10`–`20` | `13` | Font size (px) in the xterm.js terminal view |
| `codex-deck:terminal-height` | Integer `>= 160` | `256` | Live terminal height (px) when sharing the pane with chat cards |
| `codex-deck:terminal-list-view:v1` | JSON `{ groupBy, sortBy, show, density, includeSideChats }` | `groupBy: "project"`, `sortBy: "created"`, `show: "all"`, `density: "compact"` | Terminal list grouping/density |
| `codex-deck:terminal-list-collapsed:v1` | JSON string array | `[]` | Collapsed project/date groups |
| `codex-deck:terminal-pins:v1` | JSON string array | `[]` | Pinned terminal IDs |

### Declarative `plugins.patch.jsonc` addresses

- `ui["pane.left:codex-deck.terminal/terminal"]` — `hidden`, `order`, `priority`, `title`.
- `plugins["codex-deck.terminal"]` — `enabled` (boolean), `replaceWith` (plugin ID or `null`).

## Exposed RPC Service API & Custom HTTP Routes

`<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` for secondary Codex homes).

### Exposed RPC service (`terminal`)

Invoke via `POST <origin>/api/plugins/services/terminal/<method>` with `-H "Content-Type: application/json"` and `{"params": {...}}` (`200 {"done":true,"result":...}` or `202 {"done":false,"jobId":"<id>"}` polled via `GET <origin>/api/plugins/jobs/<jobId>`):

| Method | `params` shape | Effect |
| --- | --- | --- |
| `list` | `{}` | Read-only. Lists all terminals with their session bindings. |
| `read` | `{"terminalId":"<id>","fromSeq"?:number}` | Read-only. Reads buffered terminal output events starting at `fromSeq` (default `0`). |

### Custom HTTP routes (`/api/plugins/codex-deck.terminal/routes/...`)

- Read: `GET /terminals`, `GET /terminals/stream` (SSE), `GET /terminals/<terminalId>/events?fromSeq=0`, `GET /terminals/<terminalId>/stream` (SSE), `POST /terminals/session-roles`.
- Mutating *(confirm with user before creating, sending input to, restarting, or deleting terminals)*: `POST /terminals`, `DELETE /terminals/<terminalId>`, `POST /terminals/<terminalId>/claim-write`, `POST /terminals/<terminalId>/release-write`, `POST /terminals/<terminalId>/input`, `POST /terminals/<terminalId>/resize`, `POST /terminals/<terminalId>/restart`, `POST /terminals/<terminalId>/binding`, `POST /terminals/<terminalId>/chat-action`, `POST /terminals/<terminalId>/message-action`.

```bash
# List terminals via RPC or HTTP route
curl -sS -X POST "<origin>/api/plugins/services/terminal/list" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

curl -sS "<origin>/api/plugins/codex-deck.terminal/routes/terminals"

# Read buffered events for one terminal
curl -sS -X POST "<origin>/api/plugins/services/terminal/read" \
  -H "Content-Type: application/json" \
  -d '{"params":{"terminalId":"<terminalId>","fromSeq":0}}'
```

## Enable, Disable, and Replacement

- **Can disable (`canDisable: true`)** and **replaceable (`replaceable: true`)**.
- HTTP: `POST <origin>/api/plugins/codex-deck.terminal/enabled` with `{"enabled":true|false}`, or `POST <origin>/api/plugins/codex-deck.terminal/replacement` with `{"with":"<plugin-id>"|null}`.
- CLI: `codex-deck plugin enable codex-deck.terminal` / `codex-deck plugin disable codex-deck.terminal` / `codex-deck plugin replace codex-deck.terminal <plugin-id>`.
- When disabled, its routes under `/api/plugins/codex-deck.terminal/routes/*` respond with HTTP `503`.

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP / RPC endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify active state via `GET <origin>/api/plugins`, `/doc/plugins/codex-deck.terminal`, `GET <origin>/api/plugins/codex-deck.terminal/routes/terminals`, or `codex-deck plugin list --all`.
- Always respect single-writer ownership (`claim-write`) for terminal mutations, and do not modify `plugin-registry.json` or `<codex-home>/codex-deck/terminal/` files manually.
