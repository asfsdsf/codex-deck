# Codex Deck Computer Use (macOS helper)

The native half of Codex Deck's computer use: one Swift binary in an app
bundle, `Codex Deck Computer Use.app`. See [docs/COMPUTER_USE.md](../../docs/COMPUTER_USE.md)
for how it fits with Codex and Codex Deck.

```sh
node scripts/build-computer-use.mjs            # build dist/computer-use/…app
node scripts/build-computer-use.mjs --install  # and copy it to ~/Applications
```

| Source                | What it does                                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CLI.swift`           | Entry point and commands (`mcp`, `service`, `status`, `check`, `panel`, `guide`, `request-permission`, `open-settings`, `drag-helper`, `reset-permission`, `settings`, `preview-cursor`, `quit`) |
| `MCPServer.swift`     | The stdio MCP server Codex launches; starts the service through LaunchServices                                                                                                                   |
| `Service.swift`       | The background app: socket server, windows, overlay                                                                                                                                              |
| `IPC.swift`           | Newline-delimited JSON over a 0600 Unix socket                                                                                                                                                   |
| `Tools.swift`         | Tool definitions and their implementation                                                                                                                                                        |
| `Accessibility.swift` | AX helpers and the indexed tree the model reads                                                                                                                                                  |
| `Capture.swift`       | ScreenCaptureKit window and display screenshots                                                                                                                                                  |
| `Input.swift`         | Keyboard and mouse events (per process, or foreground)                                                                                                                                           |
| `Overlay.swift`       | Codex's pointer, ripples, highlights and the "Esc to stop" banner                                                                                                                                |
| `UI/`                 | The control panel, the permission guide and its drag helper                                                                                                                                      |
| `IconArt.swift`       | The app icon, drawn in code (also renders the extension icons)                                                                                                                                   |

Useful while developing:

```sh
APP="$HOME/Applications/Codex Deck Computer Use.app/Contents/MacOS/codex-deck-cu"
"$APP" status                       # permissions, switches, version
"$APP" tool get_app_state '{"app":"Calculator"}'
"$APP" preview-cursor               # play the pointer animation
"$APP" drag-helper accessibility    # show the drag-into-System-Settings window
"$APP" reset-permission accessibility  # drop a stale entry, then add this build
"$APP" quit
```

To run a development build next to the installed copy, point both at
another socket with `CODEX_DECK_CU_SOCKET=<path>`. With
`CODEX_DECK_CU_OVERLAY_DUMP=<folder>`, the service also writes each pointer
frame to a PNG there, since the overlay is hidden from screen capture.

The app is signed ad hoc, so macOS ties its permissions to this build:
after a rebuild, allow Accessibility and Screen Recording again. If System
Settings shows the helper switched on but `status` says not allowed, the entry
belongs to an earlier build: use the guide's **Reset and add again** (or
`reset-permission`).
