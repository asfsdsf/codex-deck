# Configuring Browser use (`codex-deck.browser-use`)

## Where settings live
- **No plugin `/config` keys or secrets**: This plugin stores **no keys** under `/api/plugins/codex-deck.browser-use/config`, **no `localStorage` keys**, and **no plugin secrets**.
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
- **HTTP**: `POST /api/plugins/codex-deck.browser-use/enabled` with `{"enabled":true|false}`
- **CLI**: `codex-deck plugin enable codex-deck.browser-use` / `codex-deck plugin disable codex-deck.browser-use`
- **Replace / Restore**: `codex-deck plugin replace codex-deck.browser-use <replacementId>` / `codex-deck plugin restore codex-deck.browser-use`

## Verification & Safety
- Check `extension.built`, `bridge.running`, `bridge.extensionConnected`, and `codex.connected` in **Settings → Browser use** or via `POST /api/plugins/services/codex-deck.browser-use/status`.
- If the bridge fails to start, inspect `bridge.log` in the browser state directory rather than guessing; never hand-edit `plugin-registry.json`.
