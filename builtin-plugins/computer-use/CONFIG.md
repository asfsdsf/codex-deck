# Configuring Computer use (`codex-deck.computer-use`)

## Where settings live
- **No plugin `/config` keys or secrets**: This plugin stores **no keys** under `/api/plugins/codex-deck.computer-use/config`, **no `localStorage` keys**, and **no plugin secrets**.
- **Settings UI & Native Helper**: Helper installation, local signing, macOS permissions, and helper switches live in **Settings → Computer use** (and the helper app's own panel).
- **Codex CLI `config.toml`**: Connecting Codex writes `[mcp_servers.codex-deck-computer-use]` into `<home>/config.toml`.
- **`plugins.patch.jsonc`**: Controls plugin enablement, replacement, and UI visibility/order.

## Supported Options

### Helper switches (`setSwitch`)
Toggled in **Settings → Computer use** or via `POST /api/plugins/services/codex-deck.computer-use/setSwitch` with `{"params":{"name":"<switch>","value":true|false}}`:

| Switch (`name`) | Type | Default | Effect |
| --- | --- | --- | --- |
| `computerUse` | `boolean` | `true` | Allow Codex to read the screen, click, and type in macOS apps. |
| `browser` | `boolean` | `true` | Helper-side browser control switch shared with the helper panel. |
| `showCursor` | `boolean` | `true` | Show Codex's animated pointer, click ripples, and "Esc to stop" banner. |
| `livePreviews` | `boolean` | Helper-dependent | Show floating live window previews (requires Screen Recording). |

### Codex `config.toml` MCP entry (`[mcp_servers.codex-deck-computer-use]`)
Written by `connectCodex` and removed by `disconnectCodex`:
- `command`: `~/Applications/Codex Deck Computer Use.app/Contents/MacOS/codex-deck-cu`
- `args`: `["mcp"]`
- `startup_timeout_sec`: `30`

### Declarative `plugins.patch.jsonc` targets
- `plugins["codex-deck.computer-use"].enabled`: `boolean`
- `plugins["codex-deck.computer-use"].replaceWith`: `string | null`
- `ui["settings:codex-deck.computer-use/codex-deck.computer-use"]`: `{ hidden, order, priority, title }`
- `ui["command:codex-deck.computer-use/computer-use"]`: `{ hidden, order, priority, title }`

## Enable, Disable, and Replacement
- **Can disable**: Yes (`canDisable: true`).
- **Replaceable**: Yes (`replaceable: true` — not in `PROTECTED_PLUGINS`).
- **HTTP**: `POST /api/plugins/codex-deck.computer-use/enabled` with `{"enabled":true|false}`
- **CLI**: `codex-deck plugin enable codex-deck.computer-use` / `codex-deck plugin disable codex-deck.computer-use`
- **Replace / Restore**: `codex-deck plugin replace codex-deck.computer-use <replacementId>` / `codex-deck plugin restore codex-deck.computer-use`

## Verification & Safety
- Verify setup in **Settings → Computer use** with **Run check** (or service method `check`), which confirms helper readiness without clicking or typing.
- Never inspect or expose keychain private keys, never tamper with `plugin-registry.json`, and remember that changing `config.toml` MCP entries applies to new Codex sessions.
