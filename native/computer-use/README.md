# Codex Deck Computer Use (macOS helper)

The native half of Codex Deck's computer use: one Swift binary in an app
bundle, `Codex Deck Computer Use.app`. See [docs/COMPUTER_USE.md](../../docs/COMPUTER_USE.md)
for how it fits with Codex and Codex Deck.

```sh
node scripts/build-computer-use.mjs            # build dist/computer-use/…app
node scripts/build-computer-use.mjs --install  # and copy it to ~/Applications
```

| Source                | What it does                                                                                                                                                                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLI.swift`           | Entry point and commands (`mcp`, `service`, `status`, `check`, `panel`, `guide`, `request-permission`, `open-settings`, `drag-helper`, `reset-permission`, `settings`, `agents`, `connect-agent`, `disconnect-agent`, `preview-cursor`, `quit`) |
| `MCPServer.swift`     | The stdio MCP server Codex launches; starts the service through LaunchServices                                                                                                                                                                  |
| `Service.swift`       | The background app: socket server, windows, overlay                                                                                                                                                                                             |
| `IPC.swift`           | Newline-delimited JSON over a 0600 Unix socket                                                                                                                                                                                                  |
| `Program.swift`       | MCP catalog, persistent TypeScript worker and `Runtime/` object API                                                                                                                                                                             |
| `Accessibility.swift` | AX helpers and the accessibility tree the model reads                                                                                                                                                                                           |
| `Capture.swift`       | ScreenCaptureKit window and display screenshots                                                                                                                                                                                                 |
| `Input.swift`         | Keyboard and mouse events (per process, or foreground)                                                                                                                                                                                          |
| `Overlay.swift`       | Codex's pointer, ripples, highlights and the "Esc to stop" banner                                                                                                                                                                               |
| `UI/`                 | The control panel (with its Other agents and Manual setup pages), the permission guide and its drag helper                                                                                                                                      |
| `IconArt.swift`       | The app icon, drawn in code (also renders the extension icons)                                                                                                                                                                                  |
| `Agents.swift`        | Other agents (Claude Code, ChatGPT/Codex, Kimi Code, Antigravity, Antigravity CLI): reading and changing their MCP settings, and Codex Deck's `deck.json`                                                                                       |

Useful while developing:

```sh
APP="$HOME/Applications/Codex Deck Computer Use.app/Contents/MacOS/codex-deck-cu"
"$APP" status                       # permissions, switches, version
echo '{"id":1,"method":"tools/list"}' | "$APP" mcp
"$APP" preview-cursor               # play the pointer animation
"$APP" drag-helper accessibility    # show the drag-into-System-Settings window
"$APP" reset-permission accessibility  # drop a stale entry, then add this build
"$APP" agents                       # which agents have the tools
"$APP" connect-agent kimi-code      # or claude-code, chatgpt, antigravity, antigravity-cli
"$APP" quit
```

To run a development build next to the installed copy, point both at
another socket with `CODEX_DECK_CU_SOCKET=<path>` (at most 104 bytes; a
relative path works) and start it with `codex-deck-cu service` directly, since
`open` would reuse the installed copy. The agent commands read and write under
`$HOME`, so `HOME=<scratch>` keeps a test away from the real settings, and
`CODEX_DECK_BROWSER_STATE_DIR` points at another `deck.json`. With
`CODEX_DECK_CU_OVERLAY_DUMP=<folder>`, the service also writes each pointer
frame to a PNG there, since the overlay is hidden from screen capture.

Signing: with the local signing identity (`node scripts/build-computer-use.mjs
--setup-signing`, or **Set up** in Settings → Computer use), every build is
signed with the same self-signed certificate from the login keychain and keeps
its macOS permissions; `--signing-status` shows whether it exists. Without it
the app is signed ad hoc, macOS ties the permissions to that one build, and
after a rebuild Accessibility and Screen Recording must be allowed again. If
System Settings shows the helper switched on but `status` says not allowed,
the entry belongs to an earlier build: use the guide's **Reset and add again**
(or `reset-permission`).

Run `swift test --package-path native/computer-use` and
`node native/computer-use/Tests/mcp.mjs` from the workspace root after
`pnpm install` and `swift build --package-path native/computer-use`.
The MCP test uses an isolated socket and fixture app. `NativeOperations.swift`
dispatches native calls with per-connection state. `NativeInput.swift` and
`ElementActions.swift` implement the input and accessibility operations.
