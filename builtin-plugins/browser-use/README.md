# Browser use (`codex-deck.browser-use`)

Let Codex read and operate pages in Google Chrome or Microsoft Edge through the Codex Deck Browser extension, local bridge, and MCP server.

- **ID**: `codex-deck.browser-use`
- **Required**: Optional (`canDisable: true`)
- **Default enabled**: Yes
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Scope**: `home`
- **Source**: `builtin`

## What it does
- Builds and locates the unpacked `Codex Deck Browser` extension (`dist/browser-extension` via `browser-extension/build.mjs`), opens `chrome://extensions` or `edge://extensions` (on macOS), reveals the folder, and opens the drag-and-drop setup guide via the Computer Use helper.
- Runs and monitors the local browser bridge daemon (`browser-control/bridge.mjs` on `127.0.0.1`, port `17860`); on the main Codex home, auto-starts the bridge at startup if `bridge.json` already exists (`control.wasUsed()`).
- Publishes `deck.json` in `~/.codex-deck/browser/` (when running on the main and default `$CODEX_HOME` / `~/.codex`) so the browser side panel discovers Codex Deck; daemon instances (`CODEX_DECK_DAEMON_MANAGED=1`) take precedence over dev servers.
- Connects or disconnects `[mcp_servers.codex-deck-browser]` in `<home>/config.toml` (pointing to `browser-control/mcp.mjs` with a stable Node path) so new Codex sessions receive browser tools.

## UI & Server Surfaces
- **Settings page**: `Browser use` (id `codex-deck.browser-use`, order `11`).
- **Command**: `/browser-use` (`id: "browser-use"` — navigates to Settings).
- **Injected services**: optional `codex`, plus internal child `lease` on the main home.
- **Provided service**: `codex-deck.browser-use`
  - Browser-exposed methods (via `POST /api/plugins/services/codex-deck.browser-use/<method>`): `status`, `buildExtension`, `startBridge`, `restartBridge`, `openExtensionsPage`, `revealExtension`, `openSetupGuide`, `connectCodex`, `disconnectCodex`.
- **Plugin HTTP routes** (`/api/plugins/codex-deck.browser-use/routes/*`): None.

## AI Assistant Guidance
- Inspect plugin details at `/doc/plugins/codex-deck.browser-use` and `/doc/plugins/codex-deck.browser-use/config`, or check live bridge/extension/Codex state via `POST /api/plugins/services/codex-deck.browser-use/status`.
- Walk users through **Settings → Browser use**: build/load unpacked extension in Developer mode, ensure the bridge is running, and click **Connect** to register `codex-deck-browser` in Codex's `config.toml`.
- If the side panel cannot find Codex Deck, verify the daemon is serving the default Codex home (`$CODEX_HOME` or `~/.codex`) so `deck.json` is published.
- Never edit `plugin-registry.json` manually and never trigger Fix dangling automatically.
