# Computer use and browser use

Codex Deck lets Codex operate the Mac it runs on through
[Kimi Computer Use](https://www.kimi.com/) (KimiCU.app, by Moonshot AI): apps
in the background, without moving your mouse or bringing them to the front,
and pages in your own Chrome or Edge. Two built-in plugins set it up, each
with a page under **Settings**:

- **Computer use** (`codex-deck.computer-use`): KimiCU.app, its background
  service, its macOS permissions, its "Computer apps" switch and the Codex
  connection, plus an end-to-end check.
- **Browser use** (`codex-deck.browser-use`): the Kimi browser extension, its
  local bridge (`kimi-webbridge`), KimiCU's "Browser" switch and the same Codex
  connection.

`/computer-use` and `/browser-use` open the pages.

## How it fits together

```text
Codex (app-server) ── stdio MCP ──▶ kimi-cu-mcp ──▶ KimiCU service (launchd)
      ▲                                                 │ holds Accessibility and
      │ [mcp_servers.kimi-cu] in config.toml            │ Screen Recording
Codex Deck settings pages ── service calls ──▶ KimiCU CLI (status, windows)
                                                        │
                                   kimi-webbridge ◀──▶ Kimi extension (Chrome/Edge)
```

- **Permissions belong to KimiCU.app**, not to Codex, Codex Deck or your
  terminal. KimiCU's launchd service performs every action, so it does not
  matter how Codex or Codex Deck was started.
- **Codex gets the tools from one MCP server**, KimiCU's CodeAct surface
  (`js` and `js_reset`: the model writes short scripts against KimiCU's `cua`
  API). **Connect to Codex** writes it to the Codex home's `config.toml`
  through Codex's own config API:

  ```toml
  [mcp_servers.kimi-cu]
  command = "/Applications/KimiCU.app/Contents/Resources/kimi-cu-mcp"
  args = ["mcp", "-s", "user", "--surface", "codeact"]
  ```

  This is the entry KimiCU's own "Connect local agents" makes, so either one
  can add it and the pages recognize both. Because it lives in the home's
  config, the Codex CLI and other apps that use the same home get it too. New
  sessions get the tools; sessions already running keep the tools they
  started with. **Disconnect** removes every entry that launches KimiCU.

- **Computer use and Browser use share that server.** KimiCU's own switches
  (its control panel) decide whether Kimi may act in apps, in the browser, or
  both; the pages show the switches and open the panel to change them.

## Setting up

1. **Install KimiCU.** The Computer use page offers **Install**, which runs
   Moonshot's official installer on the Mac after you confirm the command:
   `curl -fsSL https://cdn.kimi.com/kimi-computer-use/latest/setup_macos.sh | bash`.
   Installing the Kimi Computer Use plugin in Kimi Code installs the same app.
2. **Grant permissions.** For each missing permission, **Authorize with
   Kimi** opens KimiCU's guide, which opens System Settings and shows the app
   to drag into the list; **System Settings** opens the pane directly, and
   **Open permission guide** opens KimiCU's full walkthrough at any time. The
   page re-reads the state every few seconds while it is shown.
3. **Connect to Codex**, then start a new session.
4. For the browser: **Install with Kimi's guide** opens KimiCU's panel, whose
   Browser row installs, enables and pins the extension; **Open store page**
   opens the extension in the Chrome Web Store or Edge Add-ons instead.
   **Start** runs the bridge; the page shows when the extension is connected.
5. **Run check** asks KimiCU to verify its service, permissions and runtime
   and to make one read-only call. Nothing is clicked or typed.

## Remote and mobile use

Every button acts on the Mac that runs Codex Deck (in remote mode, the
machine running the `cli`), never on the device showing the page. The pages
name that Mac, so it is clear where windows and System Settings open. Granting
permissions and installing the extension need someone at that Mac.

## Limits

- macOS only. On other systems both pages say why they are unavailable.
- KimiCU.app is proprietary software from Moonshot AI and is installed and
  updated by Moonshot's installer; Codex Deck only calls its documented CLI
  (`service-status`, `xpc-ping`, `fix --check --json`, `request-permissions`,
  `install`) and its window commands (`preview-control-panel`,
  `preview-onboarding`). A KimiCU release that changes them can break the
  pages until Codex Deck follows.
- The "Computer apps" and "Browser" switches are read from
  `~/.kimi-cu/cua-settings.json`; change them in KimiCU's panel.
- Codex may ask for approval before each MCP tool call, depending on the
  session's approval policy. Do not hand Codex anything involving money,
  accounts or publishing through computer use.
