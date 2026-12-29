# Computer use and browser use

Codex Deck lets Codex operate the computer it runs on, with open source parts
that ship in this repository:

- **Computer use (Windows 11)** uses Windows UI Automation to inspect and act on approved apps, captures individual windows and sends foreground input. The Windows portable ZIP includes the helper.
- **Computer use (macOS):** _Codex Deck Computer Use.app_, a native helper
  (`native/computer-use`, Swift) that reads app windows through the
  accessibility tree and screenshots, and clicks, types and scrolls, usually
  in the background without taking over the user's mouse. An animated
  pointer shows what Codex is doing.
- **Browser use (Chrome, Edge):** the _Codex Deck Browser_ extension
  (`browser-extension`) and a local bridge (`browser-control`). Codex reads
  and operates the user's real pages (their logins too); the extension draws
  Codex's pointer on the page and adds a chat to the browser's side panel.

Two built-in plugins set them up, each with a page under **Settings**
(`/computer-use`, `/browser-use`).

## How the agent chooses a tool

Each MCP server sends guidance when the agent connects. The agent follows
your choice of tool, browser or profile and asks before switching if that
choice is unavailable. Otherwise these are the defaults.

| Task                                                                                   | Preferred tool                                                                    |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Look up a public fact                                                                  | Web search or a direct fetch                                                      |
| Work without a UI                                                                      | A dedicated connector, API, CLI or file tool                                      |
| Test a site or automate many pages                                                     | An isolated browser such as Playwright, unless the task needs your tab or profile |
| Read the current page, use an existing login or interact with a site in Chrome or Edge | Codex Deck Browser. The side panel supplies the tab ID for its page.              |
| Operate a Windows or Mac app, handle a system dialog or work across apps               | Codex Deck Computer Use. Mac input starts in the background.                      |

For example, the agent uses Browser to click a website's upload button and
Computer Use for the system file picker. If a page action needs Computer Use
because browser tools are unavailable or lack that action, the agent explains
the switch and asks for consent for bulk work, test accounts or changes to
accounts or stored data. It checks an uncertain result before retrying and
stops if you deny an action or stop control.

These are instructions for the model. The two servers work independently
and do not forward calls to each other.

## Windows 11

1. Open **Settings → Computer use**. **Run check** verifies the unlocked desktop, UI Automation and Windows Graphics Capture without sending input.
2. Choose **Connect** in the intended Codex home and start a new session.
3. Check the application identity in the local Windows approval dialog. Choose **Allow once**, **Always allow**, or **Deny**. Executable permissions are tied to the canonical path and SHA-256 digest. Installed application IDs have separate permissions. Executable changes require approval again.
4. Manage saved decisions in **Remembered app permissions**. **Revoke** also ends active tasks using that permission. Decisions apply across Deck homes for the same Windows account.
5. Press **Esc** or click **Stop** during a program to end that connection and release held input. Saved decisions remain until revoked. Turning off **Computer apps** stops all connections. **Disconnect** removes the MCP entry for future sessions.

### Implementation

The Windows entry point in `native/windows-computer-use/entry.mjs` exposes the same three MCP tools as the Mac. It follows the active Windows tray release when available. Portable ZIPs contain an AnyCPU native helper. Source and npm installations compile the C# 5 sources once per source revision using Windows 11's included .NET Framework 4.8 compiler and WinRT metadata. End users need no .NET SDK or additional download. Package builders use the .NET SDK and the Windows SDK Contracts reference package.

Programs run in QuickJS WebAssembly with no Node globals, module loader, network or filesystem access. Each connection has private standard I/O pipes to its C# helper. A desktop-wide mutex permits one program at a time across homes. Timeout, reset and disconnect clear observations, one-time approvals and variables. No background Windows service or network listener is installed.

### Applications and launch

`cua.listApps()` lists visible running applications. `cua.findApps(query?)` also searches the Windows AppsFolder catalog, including stopped applications. It accepts display names, exact application IDs and executable paths. The catalog is bounded to 3,000 entries and refreshed after 30 seconds. Registered shortcuts can be unavailable or incomplete. Select an exact returned ID with `cua.getApp(id)`, or an existing absolute `.exe` path. `app.launch()` starts that selected executable or registered application without caller-supplied arguments. Launch can take focus.

Use `app.getWindows()` and `app.getWindow(windowId)` to select a window. A process selection stays bound to that process's start time. An installed-app selection matches its exact application ID, or its executable path for direct `.exe` selections. Labels never establish ownership.

### Capture and accessibility

Screenshots use Windows Graphics Capture and Direct3D, including hardware-rendered content. Windows displays its capture border. Absolute coordinates use physical screenshot pixels with the captured frame's offset accounted for. Capture again after resizing or changing DPI. PrintWindow is used only when Windows Graphics Capture reports unsupported. Neither route crops the desktop. Protected content can remain blank or unavailable, and minimized windows must be restored.

Read `win.getAccessibilityTree()` before using element IDs, and check `listActions()` before invoking UI Automation actions. `showDiff` compares complete snapshots. Native structure, property, text-change and selection events are also collected after the first tree read. `win.getNotifications({waitMs:1500})` drains them without polling a new tree. Each event includes a sequence, kind and available element ID, without text values. Each window holds at most 256 events, and each connection watches at most 32 windows. Overflow requires a fresh tree. Provider support varies, so absence of events does not establish an unchanged UI. Window close, reset and disconnect release subscriptions.

### Sharing the desktop

Raw Input observes timestamps of external mouse and keyboard input. It retains no key contents or device identifiers. The helper marks its own SendInput events so they do not count as user activity. Input, UI Automation actions, launch and focus changes normally wait for 500ms of quiet, with a two-second maximum wait. New external input interrupts an input sequence. Read operations and input release remain available while the user is active. `cua.getDesktopActivity()` reports availability and idle duration. `cua.waitForIdle()` offers a bounded explicit wait.

Keyboard and pointer input use the real foreground window. Ask before taking focus with `show()`, `activate()` or `launch()`. Windows can refuse focus or block input to elevated apps. Paste types Unicode without changing the clipboard. Locked desktops and macOS live previews remain unavailable. Prefer the browser extension for web pages.

### Permission storage

Remembered decisions live in `%LOCALAPPDATA%\Codex Deck\Computer Use\permissions.json`, shared by this Windows user. Updates use a named mutex and atomic file replacement. Revocation changes the decision revision, which active helpers check before operations and while a program runs. Settings can inspect and revoke decisions. Only the local native approval dialog can create an allow decision. These permissions protect against accidental agent access and do not isolate other software running as the same Windows user.

Capture and input-observation code adapt the MIT-licensed DeepSeek Harness implementation. See `native/windows-computer-use/THIRD-PARTY-NOTICES.md`.

## How macOS and the browser extension fit together

```text
                 ┌──────────── Codex (app-server or CLI) ───────────┐
                 │ [mcp_servers.codex-deck-computer-use]            │
                 │ [mcp_servers.codex-deck-browser]                 │
                 └───────┬───────────────────────────────┬──────────┘
            stdio MCP    │                               │ stdio MCP
     codex-deck-cu mcp ──┘                               └── node browser-control/mcp.mjs
            │ Unix socket (0600)                                │ ws://127.0.0.1:17860/client (token)
  Codex Deck Computer Use.app (service)          browser-control/bridge.mjs (daemon)
   permissions · AX · ScreenCaptureKit                          │ ws /extension (pinned origin)
   CGEvent · pointer overlay · panel · guide      Codex Deck Browser extension (Chrome/Edge)
                                                  content script · pointer · side panel chat
                                                                │ HTTP
                                                        Codex Deck (/api/codex/threads/…)
```

### The helper (computer use)

- **One app, several modes.** `codex-deck-cu service` runs in the background,
  started through LaunchServices so macOS attributes Accessibility and Screen
  Recording to the app itself, whatever launched Codex. `codex-deck-cu mcp` is
  the stdio MCP server Codex launches; it forwards each call to the service
  over a Unix socket only this user can open
  (`~/Library/Application Support/Codex Deck/Computer Use/service.sock`) and
  starts the service when needed.
- **Programmable tools.** Helper 2 replaces the eleven direct desktop tools
  with `cua_get_api_reference`, `cua_run_code` and `cua_reset`. Reopen the
  agent after updating. The API follows DeepSeek Harness's macOS `cua` object
  model and implements 25 native operations. Each MCP connection runs a
  separate JavaScriptCore worker with a bundled TypeScript compiler. Programs
  can use top-level `await`, `inspect(...)` and `console.log`. Imports, Node
  APIs and top-level `return` are unavailable. Successful top-level bindings
  persist until reset, timeout or disconnect. Pair key and button down/up in
  one program. The service releases remaining inputs at program end.
- **Using the API.** Pass a `description` and `code` to `cua_run_code`.
  `timeoutMs` defaults to 120000 and may be set up to 600000. For example,
  `const app = await cua.getApp("Calculator"); inspect(await app.getWindows())`
  lists windows. Use `await app.getWindow(windowId)` and inspect its
  `getAccessibilityTree()` and `getScreenshot()` separately. Call
  `inspect(await cua.getCapabilities())` for permissions and native methods.
  A failed operation may already have reached the app. Observe again before
  retrying. Reset drops variables and handles without changing permissions.
- **Window selection.** `app.getWindows()` lists window IDs, titles, bounds,
  focus and minimized status. Pass the exact ID to `app.getWindow(id)`.
  Screenshots match both the owning process and WindowServer number. A stale
  selection fails. `win.show()` is a no-op when the window is already visible
  and active in its app; when it restores or unhides a background window, it
  returns foreground focus to the user's previous app if macOS shifted it.
  `app.pressKey()` uses the app's current focus. A window-specific key or
  paste checks the app's focused/main window and fails if another document in
  that app has focus.
- **Multiple documents.** Keep one object per window. Each retains its own
  elements, diff baseline, last screenshot and pointer. Reordering windows
  preserves their handles. Closing a window or resetting the connection
  invalidates its handle. `app.getAccessibilityTree()` covers all windows
  and the menu bar with its own set of IDs. Window keyboard input still
  requires focus, so check `isFocused` when switching documents.
- **Accessibility observations.** Each row has an opaque string ID that follows
  the element across comparable observations. Use `win.invoke(id)` or
  `win.listActions(id)` with the ID inside the brackets. Call
  `win.getAccessibilityTree({ maxDepth: 8, maxElements: 500, showDiff: true })`
  to bound traversal and see changes. The root counts as depth 1, including
  when an unlabelled container is omitted. Defaults are 45 levels and 700
  visited nodes. `details` adds bounds, identifiers and actions, and
  `includeMenus` expands menus. `+`, `-`, `~` and `>` mark inserted, removed,
  updated and moved rows. The first read, changed options and incomplete
  observations return full trees. Omit `showDiff` for a fresh full view.
- **Background first.** `invoke` uses AXPress. Keys and pointer events default
  to isolated `.privateState` process/window delivery (using SkyLight window
  routing when available) so the user's live modifiers and cursor do not
  collide with background actions. `paste` invokes the app's standard Edit →
  Paste AX menu item when available, marks the temporary pasteboard item as
  `org.nspasteboard.TransientType`, and restores the user's clipboard as soon
  as the target reads the promised data. `useSystemInput: true` requires a
  frontmost target, checks that the user is not holding conflicting keys or
  mouse buttons, and sends real mouse or keyboard events. Pixel coordinates
  refer to the most recent screenshot. Relative coordinates use thousandths
  from 0 through 999.
- **Idle checks.** In the helper panel, choose **Desktop activity → Idle
  checks**. Set the event scope, quiet period and maximum wait independently
  for showing a window (500 ms quiet, 2 s wait, keyboard), activating an app
  (1 s quiet, 4 s wait, keyboard) and system input (500 ms quiet, 1 s wait,
  keyboard and pointer). A quiet period of zero disables that check. A zero
  wait probes once. If the user stays active the operation fails. Release
  events and background reads can always proceed. The helper CLI also accepts
  partial updates such as `settings '{"idleChecks":{"show":{"quietForMs":800}}}'`.
- **Live window previews.** With Screen Recording allowed, accessing an
  explicit window opens a floating preview on the helper Mac. It has no title
  bar: pointing at it shows a close ✕ at the top left and enlarge/shrink at the
  top right, as bare glyphs. Drag anywhere else to move it, double-click to
  enlarge or shrink it, or drag an edge to resize it. Clicking it leaves the
  keyboard with the app in front. ScreenCaptureKit delivers up to 15 frames
  per second directly to a local display layer, sized for the display's
  pixels per point. Video stays on that Mac. ScreenCaptureKit never scales a
  window up to fill its stream (after the window shrinks, or on a display
  with fewer pixels per point) and fills the rest with black, so the preview
  shows only the window's part of each frame, then resizes the stream and the
  panel to the window's new shape. The three most recently used
  windows are shown. Closing a preview hides it for that connection. Idle
  previews expire after 60 seconds. Disconnect, reset and Esc close them.
  The switch defaults to on and is available in Deck's Computer use settings
  and the helper panel. Turning it off stops current streams. The agent can
  still request individual screenshots through `getScreenshot()`.
- **What the user sees.** A blue pointer tagged "Codex" glides to each target
  and ripples on clicks, the target is outlined, and a banner shows what Codex
  is working on. Plain **Esc** stops Codex when it is operating on the
  frontmost app or using system input (so pressing Esc in another app while
  Codex works in the background does not abort it); **⌃⌥Esc** stops Codex from
  anywhere even during background work. Stopping makes actions fail for 20
  seconds with a message telling Codex to ask the user. The overlay never
  appears in Codex's screenshots. It can be turned off (Show Codex's pointer).
- **Panel and permission guide.** Double-clicking the app, or **Open panel**,
  shows its panel: the Computer apps, Browser and pointer switches, the
  permissions, other agents (below), and a guided browser-extension setup with
  the extension folder to drag onto the extensions page. The panel, the guide
  and the drag window move when dragged by their empty space; cards, labels
  and controls keep their clicks. **Codex Deck
  settings** opens `<Codex Deck>/?settings=codex-deck.computer-use` on the
  Codex Deck named in `deck.json` (falling back to the address the last
  Codex Deck that opened the panel passed), and Codex Deck opens that
  plugin's settings page for a `?settings=<plugin id>` address, then drops
  the parameter. **Allow** opens the permission guide: it
  registers the app with macOS, opens the right page of System Settings and
  floats a small window with the app icon to drag into the list. It watches
  the permissions and offers **Restart helper** when Screen Recording needs a
  restart to apply.
- **Other agents.** The panel's **Other agents** page gives other assistants
  on the Mac the same two MCP servers (`codex-deck-computer-use` and, once
  Codex Deck has published how to start it, `codex-deck-browser`), as Kimi
  Computer Use does for its own. Each switch adds both servers to that
  agent's user-level MCP settings, or removes them:

  | Agent           | Settings                                | Changed with                     |
  | --------------- | --------------------------------------- | -------------------------------- |
  | Claude Code     | `~/.claude.json`                        | `claude mcp add/remove -s user`  |
  | ChatGPT (Codex) | `~/.codex/config.toml`                  | `codex mcp add/remove`           |
  | Kimi Code       | `~/.kimi-code/mcp.json`                 | the file (`mcpServers`)          |
  | Antigravity     | `~/.gemini/antigravity/mcp_config.json` | the file (`mcpServers`)          |
  | Antigravity CLI | `~/.gemini/config/mcp_config.json`      | the file (`agy mcp add` uses it) |

  An agent counts as installed when its CLI (found on the login shell's PATH
  and the usual install folders), its app or its settings folder is there. A
  switch is on when both servers are present, enabled and start this helper
  and the published browser server; an entry that starts something else (an
  older copy, another checkout) or is switched off shows "Partly connected",
  and switching on rewrites it. JSON files keep their other entries and
  their permissions. A settings file that is a symbolic link stays one: the
  file it points to is written. When two agents' files are the same file
  (Antigravity's is often a link to the CLI's), both rows say "shares
  settings with" the other and switch together. Codex homes other than `~/.codex` connect from Codex
  Deck's settings page as before. **Manual setup** shows the servers as
  `mcpServers` JSON and copies it, or instructions for an agent to set itself
  up. The same is available as `codex-deck-cu agents`,
  `connect-agent <id>` and `disconnect-agent <id>`. Agents load new MCP
  servers when they start, so the page reminds the user to reopen them.

- **Building.** **Install** builds the app from the shipped Swift sources
  (`scripts/build-computer-use.mjs`, about a minute; it needs the Xcode
  Command Line Tools, which the page can install) into
  `~/Applications/Codex Deck Computer Use.app`. The page offers **Update**
  when the shipped sources change.
- **Keeping permissions across updates.** macOS ties Accessibility and
  Screen Recording to the app's designated requirement. Signed ad hoc, that
  is the build's own hash, so every update is a new app that needs the
  permissions again. **Keep permissions across updates → Set up** creates a
  self-signed code-signing certificate, "Codex Deck Computer Use (local
  signing)", in the user's login keychain (`build-computer-use.mjs
--setup-signing`; its private key stays on the Mac and only `codesign` may
  use it without asking). Builds are then signed with it, and the requirement
  becomes `identifier "dev.codexdeck.computer-use" and certificate leaf =
H"…"`, which every later build on that Mac meets, so the permissions carry
  over. The certificate is not added to any trust settings; code signing and
  TCC need only the same certificate. Another app cannot inherit the
  permissions without that private key; an identifier-only requirement would
  allow that, which is why ad hoc stays the fallback. After setting it up,
  update once and allow the permissions one last time; macOS may ask once
  whether `codesign` can use the key ("Always Allow").
- **Stale permission entries.** After an ad hoc update the old entry stays
  in System Settings, still switched on but no longer matching, and macOS
  keeps it when the new copy is dragged in. The permission guide's **Reset
  and add again** removes the helper's own entry (`tccutil reset <service>
dev.codexdeck.computer-use`) and adds the current copy afresh.

### Browser control

- **Bridge.** `browser-control/bridge.mjs` listens on `127.0.0.1:17860`. The
  extension connects to `/extension`, which accepts only the pinned extension
  origin (`chrome-extension://chmieadiakpljdbkbfhibpiojminjidg`, fixed by the
  `key` in the manifest). MCP servers connect to `/client` with the token in
  `~/.codex-deck/browser/bridge-token` (0600). `GET /status` refuses every
  website origin. The Browser switch of the helper turns browser control off.
- **Tools.** `browser_tabs`, `browser_snapshot` (title, URL, scroll position
  and an outline with `[ref=eN]` on interactive elements), `browser_screenshot`,
  `browser_get_text`, `browser_navigate`, `browser_open_tab` (a background tab
  in a blue "Codex" tab group), `browser_switch_tab`, `browser_close_tab`
  (only tabs Codex opened), `browser_history`, `browser_click`,
  `browser_type`, `browser_press_key`, `browser_select_option`,
  `browser_hover`, `browser_scroll`, `browser_wait`.
- **On the page.** Each action scrolls the target into view, moves Codex's
  pointer there, outlines the element, then acts. While Codex works, the page
  glows blue and shows "Codex is working on this page · Stop"; Stop (or Stop
  in the side panel) blocks further actions until the user sends a new
  message. `javascript:`, `data:` and `file:` URLs and browser pages are
  refused.
- **Side panel.** The toolbar icon opens Codex Deck itself beside the page,
  the way ChatGPT's extension shows the ChatGPT app. The panel frames Codex
  Deck at the address the plugin publishes in
  `~/.codex-deck/browser/deck.json` (or one set in the compact chat's
  settings) with `?embed=browser-sidepanel`. Codex Deck then lays itself out
  for the narrow width (the session list folds into its rail; one pane at a
  time). Its composer shows the tab the user is looking at as a chip and
  sends it with the message as a `<browser_context>` block (title, URL, tab
  id), which the conversation shows as a page tag rather than raw text. The
  panel and Codex Deck talk only through `postMessage`
  (`browser-extension/src/page-context.ts`). Codex Deck accepts page updates
  only when its frame's parent is the pinned extension origin, and the panel
  posts only to Codex Deck's origin. Codex Deck sends
  `Content-Security-Policy: frame-ancestors 'self' chrome-extension://…`, so
  other sites cannot frame it. When Codex Deck cannot be reached, the panel
  says so and retries.
- **Compact chat.** The alternative view (right-click the toolbar icon →
  **Side panel: compact chat**) is a small chat on Codex Deck's session API:
  it starts chats in the home folder by default, attaches the current tab
  the same way, and shows each step ("Clicked button 'Sign in'"), approvals
  and the answer. History keeps recent chats. With code mode, Codex runs
  tools from `exec` scripts; the chat lists each browser or app action
  inside a script as its own step.
- **One `deck.json` per user.** Besides the address, it carries the built
  extension folder (`extensionDir`) and how to start the browser MCP server
  (`browserMcp`), which the Computer Use helper's panel uses for its Codex
  Deck settings button, the folder to drag and the servers it adds to other
  agents. Every Codex Deck of the user shares it, so
  who may write it is restricted. Only a Codex Deck whose main home is the
  user's own Codex home (`$CODEX_HOME`, else `~/.codex`) publishes there;
  dev servers and test runs on other homes never do. Among those, the
  installed daemon (`CODEX_DECK_DAEMON_MANAGED=1`) takes over from one
  started by hand. Otherwise the address is replaced only when the Codex Deck
  recorded there no longer answers. Tests also point
  `CODEX_DECK_BROWSER_STATE_DIR` at a temporary folder
  (`scripts/run-unit-tests.mjs`, `playwright.config.ts`); each browser
  test's Codex Deck gets a folder of its own inside its scratch home
  (`tests/integration/helpers/codex-deck-fixture.ts`), since those tests run
  side by side.
- **Tests never meet the user's browser.** The extension's bridge port is
  baked in at build time (`browser-extension/build.mjs --port`; 17860 by
  default). The browser specs build their own copy for a free port and run
  their bridge and MCP server there, so a copy installed in the user's Chrome
  never joins a test bridge and test runs never reach the user's bridge.

## Setting up

1. **Settings → Computer use → Install.** Then **Allow** Accessibility and
   Screen Recording through the guide, and **Connect to Codex**.
2. **Settings → Browser use.** The extension is built into
   `dist/browser-extension`. Click **Google Chrome** or **Microsoft Edge** to
   open the extensions page, turn on Developer mode, and **Load unpacked**
   the folder (**Show folder**, or the **Drag-and-drop guide**, which opens
   the helper panel with the folder to drag). **Connect to Codex** adds the
   MCP server and starts the bridge.
3. Start a new Codex session, or open the side panel from the toolbar icon.
4. Optionally, in the helper's panel (**Open panel**), **Other agents**:
   switch on Claude Code, ChatGPT, Kimi Code, Antigravity or the Antigravity
   CLI, then quit and reopen that agent. **Manual setup** covers any other
   agent that supports MCP.

Connecting writes to the Codex home's `config.toml`:

```toml
[mcp_servers.codex-deck-computer-use]
command = "/Users/you/Applications/Codex Deck Computer Use.app/Contents/MacOS/codex-deck-cu"
args = ["mcp"]
startup_timeout_sec = 30

[mcp_servers.codex-deck-browser]
command = "/path/to/node"
args = ["/path/to/codex-deck/browser-control/mcp.mjs"]
startup_timeout_sec = 20
```

The Codex CLI using the same home gets the tools too. Running sessions keep
the tools they started with.

## Remote and mobile use

Every button acts on the machine that runs Codex Deck (in remote mode, the
machine running the `cli`), never on the device showing the page; the pages
name that machine. Granting permissions and loading the extension need
someone at that machine.

## Prior art

Computer use and browser use follow patterns from open source projects, and
Kimi Computer Use's behaviour (the floating panel, the drag-to-allow guide, the
in-page pointer and the side panel chat) set the bar for the experience.

| Project                                                                                                                             | What we took                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| [Playwright MCP](https://playwright.dev/mcp/snapshots)                                                                              | Text accessibility snapshots with `[ref=eN]` handles instead of screenshots; stale refs fail and ask for a new snapshot            |
| [Browser MCP](https://github.com/browsermcp/mcp), [Chrome MCP Server](https://github.com/hangwin/mcp-chrome)                        | An MCP server plus an extension in the user's own browser, keeping their logins; a local bridge between them                       |
| [Open Claude in Chrome](https://github.com/noemica-io/open-claude-in-chrome)                                                        | A side panel chat beside the page, steps shown as they run                                                                         |
| [cua](https://github.com/trycua/cua), [mac-cua](https://github.com/hyprcat/mac-cua), [OpenAra](https://github.com/Aradotso/OpenAra) | Background input to one app without moving the user's pointer; observe, act and verify with an accessibility tree and a screenshot |
| [Macbeth](https://mcpservers.org/servers/wende/macbeth), [Daemon OS](https://github.com/hammadxcm/daemon-os)                        | Accessibility tree first, ScreenCaptureKit screenshots alongside                                                                   |

What is our own: one native helper app that owns the permissions (so they do
not depend on which terminal started Codex), a pointer and banner drawn over
the screen but hidden from capture, the drag-to-allow guide, a bridge that only
the pinned extension id and token holders can reach, and the side panel built
on Codex Deck's session API so chats are ordinary Codex sessions.

## Limits

- Computer use supports Windows 11 and macOS 14 or later. Browser use works in Chromium browsers. The Swift helper panel is specific to macOS.
- On macOS, background input works with most native apps. Some apps (games, some
  Electron apps) only react to real input, which `useSystemInput: true` provides.
- Synthetic page events cover forms, links and most web apps; sites that
  require trusted input may not react.
- Do not hand Codex anything involving money, accounts or publishing; the
  tool instructions tell Codex to ask first.
