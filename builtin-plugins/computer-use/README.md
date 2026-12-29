# Computer use (`codex-deck.computer-use`)

Let Codex operate Windows and macOS apps through Codex Deck's open-source native helper and MCP server.

- **ID**: `codex-deck.computer-use`
- **Required**: Optional (`canDisable: true`)
- **Default enabled**: Yes
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Scope**: `home`
- **Source**: `builtin`

## What it does
- Manages `~/Applications/Codex Deck Computer Use.app` (binary `Contents/MacOS/codex-deck-cu`), built locally on macOS (`darwin`) from `native/computer-use` via `scripts/build-computer-use.mjs` and tracked against shipped Swift sources via `CodexDeckSourceHash`.
- Guides setup of Xcode Command Line Tools (`xcode-select --install`), optional local keychain code signing (`"Codex Deck Computer Use (local signing)"`) so macOS permissions survive updates, and Accessibility / Screen Recording permissions.
- Controls helper runtime switches (`computerUse`, `browser`, `showCursor`, `livePreviews`), opens the helper panel/permission guide/System Settings, previews Codex's animated pointer, and runs a non-mutating end-to-end check (`check` reads Finder's menu bar and lists windows).
- Adds or removes `[mcp_servers.codex-deck-computer-use]` in `<home>/config.toml` via the `codex` service's MCP config access.

## UI & Server Surfaces
- **Settings page**: `Computer use` (id `codex-deck.computer-use`, order `10`).
- **Command**: `/computer-use` (`id: "computer-use"` — navigates to Settings).
- **Injected services**: optional `codex`.
- **Provided service**: `codex-deck.computer-use`
  - Browser-exposed methods (via `POST <origin>/api/plugins/services/codex-deck.computer-use/<method>`; append `?codexHome=<id>` for secondary Codex homes): `status`, `check`, `install`, `openPanel`, `openGuide`, `previewCursor`, `requestPermission`, `openSystemSettings`, `setSwitch`, `connectCodex`, `disconnectCodex`, `installCommandLineTools`, `setUpSigning`, `revokeAppPermission`, `revokeAllAppPermissions`.
- **Plugin HTTP routes** (`/api/plugins/codex-deck.computer-use/routes/*`): None.

## AI Assistant Guidance
- Inspect plugin status via `GET <origin>/api/plugins`, live docs at `<origin>/doc/plugins/codex-deck.computer-use` and `<origin>/doc/plugins/codex-deck.computer-use/config`, or query `POST <origin>/api/plugins/services/codex-deck.computer-use/status` and `check`.
- Prefer the documented HTTP/RPC endpoints over clicking the Settings UI; ask for user confirmation before running mutating or desktop-opening calls (`install`, `installCommandLineTools`, `setUpSigning`, `openPanel`, `openGuide`, `previewCursor`, `requestPermission`, `openSystemSettings`, `setSwitch`, `connectCodex`, `disconnectCodex`).
- Windows 11 uses `native/windows-computer-use` and the same three MCP tools. **Run check**, choose **Connect**, then open a new session. Discover running or installed apps, approve access locally, and optionally choose Always allow. Manage remembered access in Settings. Capture uses Windows Graphics Capture, and native UI Automation events complement tree diffs. Input requires the foreground window and waits for a quiet desktop. Press Esc or click Stop during a task to end the connection. Saved permissions remain until revoked. Linux hosts report `supported: false`.
- macOS grants Accessibility and Screen Recording to `Codex Deck Computer Use.app`, not to Codex or the terminal; recommend setting up local signing before updating so permissions are retained across rebuilds.
- Never bypass macOS permission prompts, never auto-run destructive actions without user confirmation, never modify `plugin-registry.json`, and never trigger Fix dangling automatically.
