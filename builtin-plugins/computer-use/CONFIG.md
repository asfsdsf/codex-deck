# Configuring Computer use (`codex-deck.computer-use`)

> **Server origin**: Replace `<origin>` below with the dynamic Codex Deck server URL from `/doc`. Append `?codexHome=<id>` when targeting a secondary Codex home.

## Where settings live
- **No plugin `/config` keys or secrets**: This plugin stores **no keys** under `<origin>/api/plugins/codex-deck.computer-use/config`, **no `localStorage` keys**, and **no plugin secrets**.
- **Settings UI & Native Helper**: Helper installation, local signing, macOS permissions, and helper switches live in **Settings → Computer use** (and the helper app's own panel).
- **Codex CLI `config.toml`**: Connecting Codex writes `[mcp_servers.codex-deck-computer-use]` into `<home>/config.toml`.
- **`plugins.patch.jsonc`**: Controls plugin enablement, replacement, and UI visibility/order.

## Windows 11

The Windows helper is bundled or built on first use with .NET Framework 4.8. Only the `computerUse` switch applies. Turning it off stops all helper sessions for this Windows user. The disabled flag lives in `%LOCALAPPDATA%\Codex Deck\Computer Use`. Per-process approval requires a local Windows dialog and lasts for one MCP connection. The macOS signing, installation, panel and permission actions are unavailable on Windows.

## Supported Options

### Helper switches (`setSwitch`)
Toggled in **Settings → Computer use** or via `POST <origin>/api/plugins/services/codex-deck.computer-use/setSwitch` with `{"params":{"name":"<switch>","value":true|false}}`:

| Switch (`name`) | Type | Default | Effect |
| --- | --- | --- | --- |
| `computerUse` | `boolean` | `true` | Allow Codex to read the screen, click, and type in approved Windows and macOS apps. |
| `browser` | `boolean` | `true` | Helper-side browser control switch shared with the helper panel. |
| `showCursor` | `boolean` | `true` | Show Codex's animated pointer, click ripples, and "Esc to stop" banner. |
| `livePreviews` | `boolean` | Helper-dependent | Show floating live window previews (requires Screen Recording). |

### Codex `config.toml` MCP entry (`[mcp_servers.codex-deck-computer-use]`)
On Windows, `connectCodex` uses the current Node executable and `native/windows-computer-use/entry.mjs`, followed by `mcp` and the optional tray update directory. The entry point follows the active release. `disconnectCodex` removes only the named server.

On macOS the entry uses the following values.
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
- **HTTP enable/disable**: `POST <origin>/api/plugins/codex-deck.computer-use/enabled` with `{"enabled":true|false}`
- **HTTP replacement**: `POST <origin>/api/plugins/codex-deck.computer-use/replacement` with `{"with":"<replacementId>"}` or `{"with":null}`
- **CLI**: `codex-deck plugin enable codex-deck.computer-use` / `codex-deck plugin disable codex-deck.computer-use`
- **Replace / Restore**: `codex-deck plugin replace codex-deck.computer-use <replacementId>` / `codex-deck plugin restore codex-deck.computer-use`

## Exposed RPC Service API (HTTP)

`codex-deck.computer-use` exposes service **`codex-deck.computer-use`** and registers **no** custom `/api/plugins/codex-deck.computer-use/routes/*` endpoints.

- **Invocation format**:
  `POST <origin>/api/plugins/services/codex-deck.computer-use/<method>` with `-H "Content-Type: application/json"` and `-d '{"params": {...}}'`
- **Async job responses**:
  - HTTP `200` returns `{"done":true,"result":...}` immediately.
  - HTTP `202` returns `{"done":false,"jobId":"<id>"}`. Poll `GET <origin>/api/plugins/jobs/<jobId>` or cancel with `DELETE <origin>/api/plugins/jobs/<jobId>`.

| Method | `params` schema | Confirmation / Effect |
| --- | --- | --- |
| `status` | `{}` | Read-only (cached 1.5s; starts helper service if installed). Returns `ComputerUseStatus`. |
| `check` | `{}` | Read-only. Reads Finder's menu bar and lists windows without clicking/typing (`OwnCheck`: `{ ok, message, items }`). |
| `install` | `{}` | **Mutating — requires explicit user confirmation.** Builds and installs `~/Applications/Codex Deck Computer Use.app` on macOS. |
| `installCommandLineTools` | `{}` | **Mutating / desktop action — requires explicit user confirmation.** Runs `xcode-select --install` on macOS. |
| `setUpSigning` | `{}` | **Mutating — requires explicit user confirmation.** Creates `"Codex Deck Computer Use (local signing)"` certificate in login keychain. |
| `openPanel` | `{}` | **Desktop action — requires explicit user confirmation.** Opens the helper app's panel window on macOS. |
| `openGuide` | `{}` | **Desktop action — requires explicit user confirmation.** Opens the macOS permission guide window. |
| `previewCursor` | `{}` | **Desktop action — requires explicit user confirmation.** Plays Codex's animated pointer preview on screen. |
| `requestPermission` | `{"kind": "accessibility" \| "screen-recording"}` | **Mutating / desktop action — requires explicit user confirmation.** Opens the permission guide if not yet granted. |
| `openSystemSettings` | `{"kind": "accessibility" \| "screen-recording"}` | **Desktop action — requires explicit user confirmation.** Opens macOS System Settings to the requested Privacy pane. |
| `setSwitch` | `{"name": "computerUse" \| "browser" \| "showCursor" \| "livePreviews", "value": boolean}` | **Mutating — requires explicit user confirmation.** Updates the helper switch. |
| `connectCodex` | `{}` | **Mutating — requires explicit user confirmation.** Writes `[mcp_servers.codex-deck-computer-use]` into `<home>/config.toml`. |
| `revokeAppPermission` | `{"id":"<64-character hex permission id>"}` | Revokes one remembered Windows app permission and stops affected active tasks. Only a local Windows dialog can grant access. |
| `revokeAllAppPermissions` | `{}` | Revokes all remembered Windows app permissions. |
| `disconnectCodex` | `{}` | **Mutating/destructive — requires explicit user confirmation.** Removes `[mcp_servers.codex-deck-computer-use]` from `<home>/config.toml`. |

### `curl` Examples

```bash
# Check plugin state in host via GET /api/plugins
curl -sS "<origin>/api/plugins"

# Read helper status and run non-mutating end-to-end check
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.computer-use/status" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

curl -sS -X POST "<origin>/api/plugins/services/codex-deck.computer-use/check" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

# Mutating: toggle a helper switch (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.computer-use/setSwitch" \
  -H "Content-Type: application/json" \
  -d '{"params":{"name":"showCursor","value":true}}'

# Mutating: connect Codex MCP server (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.computer-use/connectCodex" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'
```

## AI Assistant Guidance & Verification
- **API-first rule**: Prefer calling these documented HTTP / RPC endpoints via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or registered `deck-action` supports the requested operation.
- Verify setup via `POST <origin>/api/plugins/services/codex-deck.computer-use/check` (confirms helper readiness without clicking or typing), and check logs via `GET <origin>/api/plugins/codex-deck.computer-use/logs`.
- Ask for explicit user confirmation before executing mutating or desktop-opening calls (`install`, `installCommandLineTools`, `setUpSigning`, `openPanel`, `openGuide`, `previewCursor`, `requestPermission`, `openSystemSettings`, `setSwitch`, `connectCodex`, `disconnectCodex`).
- Never inspect or expose keychain private keys, never tamper with `plugin-registry.json`, never trigger Fix dangling automatically, and remember that changing `config.toml` MCP entries applies to new Codex sessions.

## Windows permission management

`status.windows` reports `graphicsCapture` and `appPermissions` with each saved decision's `id`, `name`, `path` and `updatedAt`. The Settings page polls this status while visible. The two revocation methods require an explicit user request, such as clicking Revoke. They cannot grant or remember access. Decisions are shared across Deck homes on the Windows account, and active helpers detect revocation through the on-disk revision.
