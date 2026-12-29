# Configuring Browser use (`codex-deck.browser-use`)

> **Server origin**: Replace `<origin>` below with the dynamic Codex Deck server URL from `/doc`. Append `?codexHome=<id>` when targeting a secondary Codex home.

## Where settings live
- **No plugin `/config` keys or secrets**: This plugin stores **no keys** under `<origin>/api/plugins/codex-deck.browser-use/config`, **no `localStorage` keys**, and **no plugin secrets**.
- **Settings UI**: Extension build, bridge start/restart, and Codex MCP connection are managed in **Settings → Browser use**.
- **Codex CLI `config.toml`**: Connecting Codex writes `[mcp_servers.codex-deck-browser]` into `<home>/config.toml`.
- **Bridge state directory & env var**: Runtime state (`deck.json`, `bridge.json`, `bridge.log`) is stored in `~/.codex-deck/browser/`, overridable via `CODEX_DECK_BROWSER_STATE_DIR`.
- **`plugins.patch.jsonc`**: Controls plugin enablement, replacement, and UI metadata.

## Supported Options

### Codex `config.toml` MCP entry (`[mcp_servers.codex-deck-browser]`)
Written by `connectCodex` and removed by `disconnectCodex`:
- `command`: Resolved stable `node` binary path (`stableNodePath()`)
- `args`: `["<packageRoot>/browser-control/mcp.mjs"]`
- `startup_timeout_sec`: `20`

### Environment & runtime state
| Name | Scope | Default | Effect |
| --- | --- | --- | --- |
| `CODEX_DECK_BROWSER_STATE_DIR` | Process env | `~/.codex-deck/browser` | Directory holding `deck.json`, `bridge.json`, and `bridge.log`. |
| `CODEX_DECK_DAEMON_MANAGED` | Process env | Unset | When `"1"`, daemon's `deck.json` registration outranks manual/dev servers. |
| Bridge port (`BRIDGE_PORT`) | Fixed | `17860` (`127.0.0.1`) | Loopback port used by the browser bridge daemon. |

### Declarative `plugins.patch.jsonc` targets
- `plugins["codex-deck.browser-use"].enabled`: `boolean`
- `plugins["codex-deck.browser-use"].replaceWith`: `string | null`
- `ui["settings:codex-deck.browser-use/codex-deck.browser-use"]`: `{ hidden, order, priority, title }`
- `ui["command:codex-deck.browser-use/browser-use"]`: `{ hidden, order, priority, title }`

## Enable, Disable, and Replacement
- **Can disable**: Yes (`canDisable: true`).
- **Replaceable**: Yes (`replaceable: true` — not in `PROTECTED_PLUGINS`).
- **HTTP enable/disable**: `POST <origin>/api/plugins/codex-deck.browser-use/enabled` with `{"enabled":true|false}`
- **HTTP replacement**: `POST <origin>/api/plugins/codex-deck.browser-use/replacement` with `{"with":"<replacementId>"}` or `{"with":null}`
- **CLI**: `codex-deck plugin enable codex-deck.browser-use` / `codex-deck plugin disable codex-deck.browser-use`
- **Replace / Restore**: `codex-deck plugin replace codex-deck.browser-use <replacementId>` / `codex-deck plugin restore codex-deck.browser-use`

## Exposed RPC Service API (HTTP)

`codex-deck.browser-use` exposes service **`codex-deck.browser-use`** and registers **no** custom `/api/plugins/codex-deck.browser-use/routes/*` endpoints.

- **Invocation format**:
  `POST <origin>/api/plugins/services/codex-deck.browser-use/<method>` with `-H "Content-Type: application/json"` and `-d '{"params": {...}}'`
- **Async job responses**:
  - HTTP `200` returns `{"done":true,"result":...}` immediately.
  - HTTP `202` returns `{"done":false,"jobId":"<id>"}`. Poll `GET <origin>/api/plugins/jobs/<jobId>` or cancel with `DELETE <origin>/api/plugins/jobs/<jobId>`.

| Method | `params` schema | Confirmation / Effect |
| --- | --- | --- |
| `status` | `{}` | Read-only (also refreshes `deck.json` on main default home). Returns `BrowserControlStatus` (`host`, `platform`, `deckUrl`, `extension`, `bridge`, `browsers`, `codex`, `build`, `checkedAt`). |
| `buildExtension` | `{}` | **Mutating — requires explicit user confirmation.** Starts building `dist/browser-extension` via `browser-extension/build.mjs`. |
| `startBridge` | `{}` | **Mutating — requires explicit user confirmation.** Starts the local bridge daemon on `127.0.0.1:17860` if not already running. |
| `restartBridge` | `{}` | **Mutating — requires explicit user confirmation.** Terminates the bridge PID in `bridge.json` and restarts the daemon. |
| `openExtensionsPage` | `{"browser": "chrome" \| "edge"}` | **Desktop action — requires explicit user confirmation.** On Windows and macOS, opens `chrome://extensions` or `edge://extensions`. |
| `revealExtension` | `{}` | **Desktop action — requires explicit user confirmation.** On Windows, opens the extension folder in File Explorer. On macOS, reveals the manifest in Finder. |
| `openSetupGuide` | `{}` | **Desktop action — requires explicit user confirmation.** On macOS, opens the Computer Use helper panel on the browser extension setup step. |
| `connectCodex` | `{}` | **Mutating — requires explicit user confirmation.** Adds `[mcp_servers.codex-deck-browser]` to `<home>/config.toml` and starts the bridge. |
| `disconnectCodex` | `{}` | **Mutating/destructive — requires explicit user confirmation.** Removes `[mcp_servers.codex-deck-browser]` from `<home>/config.toml`. |

### `curl` Examples

```bash
# Check plugin enablement/state in host via GET /api/plugins
curl -sS "<origin>/api/plugins"

# Read live extension, bridge, and Codex MCP connection status
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.browser-use/status" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

# Mutating: connect Codex MCP server & start bridge (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.browser-use/connectCodex" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

# Desktop action: open chrome://extensions on macOS (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.browser-use/openExtensionsPage" \
  -H "Content-Type: application/json" \
  -d '{"params":{"browser":"chrome"}}'

# Mutating: disable plugin (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/codex-deck.browser-use/enabled" \
  -H "Content-Type: application/json" \
  -d '{"enabled":false}'
```

## AI Assistant Guidance & Verification
- **API-first rule**: Prefer calling these documented HTTP / RPC endpoints via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or registered `deck-action` supports the requested operation.
- Check `extension.built`, `bridge.running`, `bridge.extensionConnected`, and `codex.connected` via `POST <origin>/api/plugins/services/codex-deck.browser-use/status`, and check plugin logs via `GET <origin>/api/plugins/codex-deck.browser-use/logs`.
- Ask for explicit user confirmation before executing mutating or desktop-opening calls (`buildExtension`, `startBridge`, `restartBridge`, `openExtensionsPage`, `revealExtension`, `openSetupGuide`, `connectCodex`, `disconnectCodex`, or enabling/disabling/replacing the plugin).
- If the bridge fails to start, inspect `bridge.log` in the browser state directory rather than guessing; never hand-edit `plugin-registry.json`, never trigger Fix dangling automatically, and never ask for or expose secrets.
