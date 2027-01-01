<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/header_dark.png">
    <img alt="codex-deck" src="docs/img/header_light.png" width=55%>
  </picture>
</p>

<h3 align="center">
Browse and interact with Codex more easily, and connect Codex with your terminal and workflow in one place.
</h3>

[![npm version](https://img.shields.io/npm/v/codex-deck.svg)](https://www.npmjs.com/package/codex-deck)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)

<div align="center">
<img src="docs/img/terminal.png" alt="Terminal pane preview" width="600" />
</div>
<h4 align="center">
AI Terminal brings Codex's AI capabilities to your terminal.
</h4>

<div align="center">
<img src="docs/img/workflow.png" alt="Workflow board preview" width="600" />
</div>
<h4 align="center">
AI Workflow lets you queue tasks, keep Codex working 24/7, and add new tasks at any time.
</h4>

## Features

Codex capabilities:

- **Session controls** - Stop generation, rename thread, fork thread, compact context, switch agent threads, and delete sessions.
- **Git worktrees** - Click **New**, choose a project in the canvas, and pick **Local** or **Worktree** and a starting branch. Sending the first message creates the session. Use `/worktree` to continue a conversation in a separate checkout, start fresh, or browse existing worktrees.
- **In-browser messaging** - View and send messages across codex-deck instances with real-time updates.
- **AI assistants** - Hover over the home picker, a pane, conversation header, plugin card or settings page and click the speech bubble with a star. Click again to close. Drag an edge or corner to resize the window, or the top grip on a phone. Choose a chat provider, agent home or Codex home in the title bar. The server remembers the choice and a separate conversation per destination for each button across browsers. Review proposed changes before applying them. **Open session** shows the full conversation and **Unbind** starts fresh without deleting the old one. [Plugin API and examples](docs/DECK_PLUGINS.md#ai)
- **Draft with AI** — Focus the message composer, commit message, thread name, custom review instructions, preset input or translation system prompt. Click the AI icon above the text cursor and describe the change. **Include current text** shares the draft when you send. The assistant closes automatically after updating the field. Reopen it to **Undo** the edit before changing the text. You decide when to send, save or commit. [Input assistant API](docs/DECK_PLUGINS.md#input-assistants)
- **Persistent drafts** - Unsent text stays in this browser when you switch conversations or reload. A **Draft** badge helps you pick up where you left off. Attachments last only while the composer stays open.
- **Image attachments** - Attach images by drag/drop, paste, file picker, or mobile camera/gallery.
- **Model, reasoning and permission controls** - Pick a model and reasoning effort per session and before sending, from the list or as a custom value, and the conversation's permissions (Ask for approval, Approve for me, Full Access, Read Only or a configured profile) from the composer toolbar or `/permissions`. The toolbar reads a conversation's permissions without loading it into Codex, so a Codex CLI that has it open keeps it.
- **Plan actions** - Use Plan mode and apply plan proposals.
- **Async questions** - Answer multiple pending questions while Codex keeps working, with choice and free-text replies.
- **`/`, `@`, and `$` support** - Use slash commands, file mentions, and skill mentions in the composer (similar to Codex CLI).
- **Unified plugins** - The /plugins floating window lists Codex CLI marketplace plugins and Codex Deck plugin manifests, labeled by system. Codex Deck manifests are managed in the selected Codex home's data directory. Codex Deck's own features are built-in plugins, small enough to turn off one at a time (Drafts, Deep search, Workspaces, Performance, Workflow notifications and more). A built-in that needs another, such as Workflow notifications with Notifications and Workflow, pauses while that one is off. Your own plugins (installed from npm, Git, or a local folder via the UI or `codex-deck plugin ...`, with bundled `codex-deck/plugin-sdk` types and docs) and patch files can also replace, wrap, configure, hide or reorder almost anything that ships, without touching Codex Deck's files, and `?safeMode=1` always brings the shipped interface back. [Plugin guide](docs/DECK_PLUGINS.md#changing-what-ships)
- **Computer and browser use** - Codex can operate approved Windows apps through UI Automation and macOS apps through Accessibility. The Chrome/Edge extension operates pages and adds a Codex chat to the browser side panel. Settings → Computer use and Browser use install them, guide the macOS permissions and connect them to Codex. [Computer use](docs/COMPUTER_USE.md)
- **SpriteCubby office** - Run a [SpriteCubby](docs/SPRITECUBBY.md) pixel office of agents from a folder or Git repository (branch, tag or commit) and open it from the left pane. Its Codex agents share their sessions with the Codex pane through Codex Deck's own app-server, so either side can send, steer or stop, and you jump between an agent and its conversation in one click.
- **Live session list** - Real-time session updates grouped by project or date, sorted by last activity or creation time, with pins, search, project and status filters, and rows that call out sessions waiting for an approval or an answer. Hover a row for its full title, path and times; the row's `…` or right-click menu pins, renames, archives, copies IDs and paths, marks read or unread, and switches plugin session toggles. The Terminal and Workflow lists in the left pane work the same way, with their own filters (workflows by running, draft or failed), pins and **New** button.
- **Deep search** - Type in the sidebar search box and press Enter to search conversation content. Select a highlighted preview to jump to that message.
- **Push notifications** - Open **Settings → Notifications** or `/notifications` over HTTPS or localhost. Enable alerts for this device and choose approvals, questions, completions or failures. Click an alert to open the conversation or workflow.
- **Environment variables** - Pass environment variables into codex sessions.

Remote mode:

- **Local + remote connection modes** - Browse local `~/.codex` history or connect to a remote codex-deck server.
- **Local + remote updates together** - Pages stay in sync in both local and remote modes, with smooth switching between modes.
- **Network stability** - Provides a flexible experience in poor network conditions in remote mode.
- **Secure remote auth** - OPAQUE-based login flow with trust pins, saved browser auth restore, and machine selection.

UI design:

- **Workspaces** - Save a project, selection, list filters and pane sizes in **Settings → Workspaces** or `/workspaces`. Switch saved layouts from the sidebar in this browser.
- **Performance monitoring** - Open **Settings → Performance** or run `/performance` to see how long pages, conversations and remote requests take. Samples stay in this tab and reset on reload. [Desktop preview](docs/img/performance.png) · [Mobile preview](docs/img/performance-mobile.png)
- **Mobile-friendly interface** - The UI is designed to adapt to mobile phone browsers.
- **Block mode** - View full, detailed message content in blocks.
- **Text mode** - Simplify less important message blocks into readable text lines.
- **Folded steps** - Each run of tool calls and other less important messages folds under one line that sums it up, such as "Ran 3 commands, read 2 files, edited a file". Click the line to show the run in text or block mode and click it again to fold it; search and jumps unfold the run they land in, and a run waiting for an approval stays open. While a turn is working in a run, its line shows animated dots, what the newest step is doing ("Reading web/app.tsx", "Running pnpm test", "Thinking") and how long the run has taken; when the newest message is an important one, a "Working" line in the same style follows it with the time since your request.
- **Expandable blocks** - Toggle blocks between compact and expanded views, with clean copy behavior.
- **Translate complete answers** - Use **Translate all** after a task completes to translate every assistant paragraph for that question, including explanations given during the work and the final answer. **Copy translation** copies the complete translated text. **Copy answer** preserves the original headings, paragraphs, and command/code blocks; tool execution wrappers, logs, private reasoning, and user prompts are excluded.

Code context and inspection:

- **Right pane diffs** - View `unstaged`, `staged`, or `last-turn` file diffs with patch rendering.
- **File tree + search + preview** - Browse the session file tree, search files, and open file content with code, image, and PDF previews.
- **Session skills pane** - Inspect and toggle skill enablement for the selected session.

AI-monitored task workflow:

- **Simple yet powerful task workflow scheduler** - Git-worktree-based workflows let users create workflows, adjust tasks, check status, and merge back into branches using natural language.
- **Workflow automation pane** - Create workflows with AI, bind sessions, launch tasks, view history/logs/raw JSON, send control messages, and manage daemon start/stop.
- **Tabbed workflow views** - Navigate workflow status and actions through `Overview`, `Tasks`, `History`, `Logs`, `Control`, and `Raw JSON`.
- **Bind tasks and Codex sessions** - Each agent/task in a workflow is tied to a Codex session.
- **Agent rules in workflow** - Persistent rules for agent tasks are supported in workflows.

Terminal:

- **Terminal workspace** - Create and manage multiple live terminals with shared read and ownership-based write control. Drag the divider above a terminal to resize it under the chat cards, or use the full-page button to show only the terminal.
- **Background terminal runs** - Inspect per-session terminal run history/output with real-time updates.

### Feature previews:

- Terminal & Workflow & Codex
<div align="center">
<img src="docs/img/stackedMainWorkflowTerminal.png" alt="Codex Deck header" width="700" />
</div>

- Block mode vs Text mode

  <div align="center">
  <img src="docs/img/stackedMode.png" alt="Text mode and block mode preview" width="500" />
  </div>

- Right panes

  <div align="center">
  <img src="docs/img/stackedRightPanes.png" alt="Right pane feature stack preview" width="700" />
  </div>

- Mobile phone page

  <div align="center">
  <img src="docs/img/phone/phoneStacked-framed.png" alt="Mobile UI preview" width="600" />
  </div>

- Images support

  <div align="center">
  <img src="docs/img/imageUse.png" alt="Mobile UI preview" width="400" />
  </div>

- `/`, `@`, and `$` support in the message input box

  <div align="center">
  <img src="docs/img/stackedSkillSearchAtCommandSlash.png" alt="Mobile UI preview" width="600" />
  </div>

- Supported message block views
  - Expanded blocks

    <div align="center">
    <img src="docs/img/blocks/stacked/all-stacked-vertical.png" alt="Expanded block styles (vertical stack)" width="500" />
    </div>

  - Collapsed blocks

    <div align="center">
    <img src="docs/img/blocks/stacked/collapsed-vertical.png" alt="Collapsed block styles (vertical stack)" width="500" />
    </div>

## Requirements

- Windows 11 (ARM64 or x64), macOS, Linux, or WSL
- Node.js 20+ for source and npm installs. Use Node.js 24 on Windows for built-in SQLite support.
- Codex CLI installed and initialized for interactive sessions

Interactive mode uses `codex` under the hood. If `codex` is not on your `PATH`, set:

```bash
export CODEX_CLI_PATH="/absolute/path/to/codex"
```

On macOS and Linux, when a Codex app-server daemon is already running for the selected Codex home,
Deck connects to its local control socket. This lets Deck continue conversations
that are open in the desktop app without opening a second thread writer. Closing
Deck disconnects its client and leaves the shared daemon running. If no daemon
is available, Deck starts its own `codex app-server` as before.

## Installation (Local mode)

### Windows 11

**Portable build.** Extract the whole `windows-arm64` or `windows-x64` ZIP to a local folder. Use ARM64 in Parallels on Apple silicon. Double-click **Codex Deck.exe** to open Deck in your browser. For quicker access, right-click the executable and choose **Pin to Start**.

Closing the browser tab leaves Deck running. Open **Codex Deck.exe** again to return to the same server. Right-click the Deck icon near the clock (look under **Show hidden icons** if needed) to see its status, open Deck, restart it or quit. Finish active turns before restarting or quitting. The launcher listens only on `http://127.0.0.1:12001/` by default. It runs under your Windows account and does not register a service or start at sign-in.

**Live updates.** Open **Settings → Updates** in the tray app. Choose a trusted source checkout on Windows or a shared drive for **Source project root**. Deck copies the build inputs locally, builds with bundled pnpm and restarts. Keep the shared folder accessible during the copy. The npm option requires a release with Windows tray support. Finish active turns before updating.

**Computer use.** In **Settings → Computer use**, click **Run check**, then **Connect** and start a new Codex session. Codex can discover and launch installed apps, read UI Automation events and capture windows with Windows Graphics Capture. Check the app identity in the local approval dialog and choose **Allow once**, **Always allow**, or **Deny**. Manage remembered access in Settings. Saved permissions apply across Deck homes on your Windows account, and executable changes require approval again. Keyboard and mouse actions use the foreground window and wait while you are using the desktop. **Stop** or **Esc** ends the task. Saved permissions remain until revoked.

The ZIP includes Node.js and the native terminal. An npm-installed Codex CLI should match the Node architecture in the bundle. For custom CLI options, quit the tray app first and use `.\codex-deck.cmd --local-only` in PowerShell. Keep the console open and press Ctrl+C to stop it. Omit `--local-only` only if you want access from other devices on your network.

**From source.** In a Windows checkout, run these commands in PowerShell with Node.js 24 installed.

```powershell
npm.cmd install -g pnpm@10.32.1
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
node.exe .\dist\index.js
```

For development use `pnpm.cmd dev`. To verify a build run `pnpm.cmd test` and `pnpm.cmd exec playwright test tests/integration/windows` with Edge installed. This covers the tray startup and shutdown protocol, browser settings and the native terminal. Use separate checkouts for Windows and macOS so each OS has its own `node_modules`. In Parallels you can still open files in a mapped project from Deck. Check the drive letter in Explorer after restarting the VM.

**CLI and history.** You can browse local history without signing in. For interactive sessions, install Codex CLI on Windows and sign in once. The ChatGPT desktop app is optional. With Node.js 24 installed, run these PowerShell commands.

```powershell
npm.cmd install -g @openai/codex
codex.cmd --version
codex.cmd login
```

Deck finds `codex.exe` and npm's `codex.cmd` on `PATH`. To select a specific installation or home, set these in the PowerShell window before starting Deck.

```powershell
$env:CODEX_CLI_PATH = "$env:APPDATA\npm\codex.cmd"
$env:CODEX_HOME = "$env:USERPROFILE\.codex"
```

For another home in `%USERPROFILE%\.codex\codex-deck\config.toml`, use single quotes to preserve backslashes.

```toml
[codex_homes.work]
path = 'D:\Projects\Codex Work\.codex'
```

- Search works without external tools. Install `rg.exe` on `PATH` to speed up searches of large histories. Older Node versions without `node:sqlite` need `sqlite3.exe` for SQLite-backed history operations.
- Install Git for Windows for Git and worktree features. Workflows and diff guides also use Python 3.10+ (`PYTHON_BIN` can specify the executable). Command translation uses `sh.exe` from Git for Windows. Provider translation works without it.
- Use Settings → Browser use to load the bundled extension in Edge or Chrome.
- Windows starts its own `codex app-server`. Shared Unix control sockets, `/ide` socket integration, and the launchd/systemd installer are Unix-only. System translation requires macOS.

### Option 1: Install globally from npm

```bash
npm install -g codex-deck
```

Run from any directory:

```bash
codex-deck
```

By default, Codex Deck opens `http://localhost:12001` in your browser.

Uninstall:

```bash
npm uninstall -g codex-deck
```

### Option 2: Run from source

```bash
git clone https://github.com/asfsdsf/codex-deck.git
cd codex-deck
npm install -g pnpm@10.32.1
pnpm install
pnpm build
pnpm start
```

Uninstall:

```bash
cd ..
rm -rf codex-deck
```

### Run as a user daemon on macOS or Linux

From a source checkout, install a native user service for the built local
server:

```bash
./scripts/install-daemon.sh install
codex-deck-daemon start
```

The installer builds the app, then installs a macOS `launchd` agent or a Linux
user `systemd` service. The service runs the built server with `--no-open`, so
it does not try to open a browser in the background. Installation leaves the
service stopped; start it explicitly with `codex-deck-daemon start`. If
`~/.local/bin` is not on `PATH`, use the full path printed by the installer or
add it to `PATH`.

Manage the service with:

```bash
codex-deck-daemon status
codex-deck-daemon stop
codex-deck-daemon restart
```

After changing the source, rebuild and restart it:

```bash
pnpm build
codex-deck-daemon restart
```

The Web UI also provides **Settings → Updates** for an update-and-restart flow:

- **npm release** checks the `latest` npm version, installs the release into a
  versioned directory under the daemon state directory, switches the daemon to
  that validated release, and restarts it.
- **Source project** runs a frozen `pnpm install` and `pnpm build` against the
  selected codex-deck project root, switches the daemon to that build, and
  restarts it. It intentionally uses the source already on disk and does not
  run `git pull` or require a version check.

The initial source-project field is the directory from which the most recent
`codex-deck-daemon start` command was run. Choose another project root in the
Updates tab when that directory is not the desired codex-deck checkout. A
daemon installed by an older version at the standard state and command paths
upgrades its runner on the first Web UI update. Reinstall a daemon that uses
custom state or command paths so it can expose those paths to the updater.

The status output includes the main Codex home's
`codex-deck/config.toml` path. The server log is written to
`~/.local/state/codex-deck/server.log`. To provide service-only environment
variables such as `CODEX_HOME` or remote connection settings, pass a shell
environment file during installation:

```bash
./scripts/install-daemon.sh install --env-file ~/.config/codex-deck/server.env
```

The equivalent package commands are `pnpm daemon:install`,
`pnpm daemon:start`, `pnpm daemon:stop`, `pnpm daemon:restart`, and
`pnpm daemon:status`. Remove the service with
`codex-deck-daemon uninstall`.

### Option 3: Use a release package

Download `codex-deck-vX.X.X-[arch]` from the [GitHub Releases page](https://github.com/asfsdsf/codex-deck/releases), extract it, and run the `codex-deck` executable from that directory.

Uninstall:

```bash
rm -rf codex-deck-vX.X.X-[arch]
```

No matter which local installation method you use, `codex-deck` supports these options:

```text
codex-deck [options]

Options:
  -V, --version        Show version number
  -p, --port <number>  Port to listen on (default: 12001)
  -d, --dir <path>     Codex directory path (default: $CODEX_HOME or ~/.codex)
  --dev                Enable CORS for development (frontend at localhost:12000)
  --no-open            Do not open browser automatically
  --local-only         Listen on 127.0.0.1 only
  --safe-mode          Run only the built-in plugins, as shipped
  --dump-plugins       Print the plugins the home would run, as JSON, and exit
  -h, --help           Show help

Subcommands:
  plugin <cmd>         Manage plugins (list, init, add, remove, enable, disable,
                       replace, restore, patch, sdk-path); run `codex-deck plugin --help`
```

### Config file

codex-deck reads one optional TOML config file: `<main-codex-home>/codex-deck/config.toml`. A `config.toml` in the directory where codex-deck starts is not read.

The main Codex home is the first of these that is set: `--dir`, `CODEX_HOME`, `~/.codex`. No config file selects it; a `dir` key in the config file is ignored, with a warning at startup and in Settings.

When the same option is set in multiple places, the priority is: command-line arguments > `CODEXDECK_*` environment variables > config file > built-in defaults.
Proxy values in the `[proxy]` table explicitly override matching proxy environment variables passed to the Codex app-server, including their lowercase spellings. Codex Deck also uses a home's `[proxy]` when it fetches that home's models from the model provider (the refresh button in the model picker). Chat providers and agent homes use the main config's `[proxy]` unless one is set to its own proxy or to none (see below).

Proxy changes apply without restarting codex-deck. Every runtime reads `[proxy]` from the config files when it uses it, so edits made in Settings or by hand both count. A Codex app-server keeps the proxy variables it started with, so when a session starts or sends a message after a change, Codex Deck first restarts that home's app-server, as soon as no turn is running in that home; until then, new turns use the old proxy. Model refreshes and plugin fetches use the new values at once. Chat providers left on **Main settings** use them from their next request, and agent homes left on **Main settings** restart with them once no turn is running.

To connect directly for one Codex home, select that home and check **No proxy for this home** in **Settings → Current home settings → Proxy**. For the main home, check **No proxy for the main home** in **Main settings → Proxy**. Apply changes. This sets `disabled_for_home = true` under `[proxy]` in that home's `codex-deck/config.toml`. It bypasses saved and inherited proxies, including shell proxy variables, for that home's Codex app-server, model refreshes and plugin fetches. Other homes, chat providers and agent homes can still use the main proxy values. Uncheck the option to resume using the saved values and normal inheritance.

```toml
port = 12001
dev = false
open = true
translation_backend = "command"   # "macos", "command" or "provider"
translation_command = "translate-command $PROMPT"
# translation_provider = "llm:<provider-uuid>"
# translation_prompt = "Translate the user's text into English."

[proxy]
http_proxy = "http://127.0.0.1:7890"
https_proxy = "http://127.0.0.1:7890"
no_proxy = "localhost,127.0.0.1,::1"

[codex_homes.work]
path = "/path/to/work-codex-home"
label = "Work"

[codex_homes.personal]
path = "/path/to/personal-codex-home"
label = "Personal"

[remote]
server_url = "https://your-server-host"
username = "your-username"
password = "your-password"
setup_token = "your-setup-token"
machine_id = "stable-machine-id"        # optional
pinned_realm_id = "realm-id"            # optional
pinned_opaque_server_key = "public-key" # optional
```

All keys are optional. The `[remote]` keys mirror the `--remote-*` flags and `CODEXDECK_REMOTE_*` environment variables.

Translation has three backends, chosen in **Settings → Translation** or with `translation_backend`:

- `macos` — the macOS built-in Translation framework (macOS 15 or later).
- `command` — runs `translation_command`, substituting `$PROMPT`, `$INPUT_LANG` and `$OUTPUT_LANG` with shell-escaped values, and uses what it prints.
- `provider` — sends the text to a Codex Deck chat provider (added under **Settings → Codex homes → Chat providers**) with `translation_provider` set to its id. The provider's model and reasoning effort are used, the reply streams into the page, and nothing is saved to the provider's conversations. `translation_prompt` is the system prompt and the text to translate is the user message. When it is unset, a built-in Chinese-English translator and dictionary prompt is used: English becomes Chinese, Chinese becomes English, and a single word gets a short dictionary entry in Chinese. Settings shows that prompt and can copy it into the field to edit.

When `translation_backend` is unset, a provider is used if `translation_provider` is set, otherwise a command if `translation_command` is set, otherwise macOS built-in.

Additional Codex homes are declared only by the main config with named `[codex_homes.<id>]` tables. Each available home appears in the selector at the top of the left pane. Missing directories, duplicate paths, reserved IDs, and other invalid entries remain visible but disabled.

The web app's Settings button at the bottom of the left pane opens a structured editor for server startup, the floating message tip, translation, proxy, additional Codex homes, remote connection settings, and daemon updates. Structured controls show the values in the main home's file, and only edited fields are written back to it. The Updates tab can check npm for a newer release or rebuild a selected source checkout, then activate the result and restart the daemon. An Advanced section remains available for direct TOML editing of the main home's file. Applying changes writes `<main-codex-home>/codex-deck/config.toml`, updates `[conversation_hover]`, the `translation_*` keys and the additional Codex home catalog immediately, and preserves unrelated TOML when structured controls are used. Startup and remote settings (`port`, `dev`, `open`, and `[remote]`) are saved but require restarting codex-deck; the UI lists the affected keys after applying. `[proxy]` applies without a restart (see above). Settings shows the main Codex home read-only, with what selected it; change it with `--dir` or `CODEX_HOME`, then restart. When an additional Codex home is selected, two tabs at the top separate **Main settings**, described above, from **Current home settings** for that home; both use the same layout. Its Translation and Proxy sections edit that home's own `codex-deck/config.toml`, and an empty field uses Main settings, whose value is shown as the placeholder. Its Translation section adds a **Main settings** choice, which removes the home's translation keys so it translates exactly as Main settings do. A yellow warning icon on a section header flags where the two meet: in **Main settings**, Translation or Proxy when the selected home sets its own value, which Main settings then do not change for that home; in **Current home settings**, Translation or Proxy when the home sets nothing there and so uses Main settings. Hover over or tap the icon for details. The settings pages of package plugins, such as auto-recovery, prompt-allocator and session-memory, are listed under **Current home settings** because each Codex home installs and configures its own plugins; built-in plugin pages stay under **Main settings**. The main home's settings, its package plugin pages included, are all **Main settings**, so it has no **Current home settings** tab. Translation changes apply immediately without restarting anything, and proxy changes without restarting codex-deck. Proxy entries are passed to the Codex app-server as `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY`, overriding matching variables inherited from the shell. A configured proxy starts a dedicated app-server so the settings reach the Codex process. When a chat provider is selected, the second tab is **Current chat provider**; its **Proxy** section (saved with its own button) chooses **Main settings** (the default), which uses the main home's proxy values as they are now, **Custom**, which sends the provider's requests through its own HTTP, HTTPS or SOCKS5 proxy URL, or **No proxy**, which connects directly, even when Main settings set a proxy or the shell sets proxy variables. Chatting with the provider, translating with it, listing its models and plugin completions all use that choice, and changing it applies at once. When an agent home is selected, the second tab is **Current agent home**. Its **Proxy** section makes the same choice for the agent's process: **Main settings** (the default) starts the agent with the main home's `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` values (none when they are empty; **No proxy for the main home** is the main Codex home's alone), **Custom** sets `HTTP_PROXY` and `HTTPS_PROXY` to its own URL, and **No proxy** starts the agent without `HTTP_PROXY`, `HTTPS_PROXY` or `ALL_PROXY`, even when Main settings or codex-deck's own environment set them. A change restarts the agent once no turn is running, and its open sessions open again. Its **Environment** section sets the agent's environment variables; a proxy variable set there, in either case, wins over the Proxy section. Chat providers and agent homes keep their files in the main home: `codex-deck/providers/<provider uuid>/` (`provider.json` and `conversations/<conversation id>/<n>.json`) and `codex-deck/agents/<agent home id>/agent.json`; data in the older layout moves there on the first start. Removing a chat provider deletes its folder, conversations included. Plugins work in chat providers and agent homes unless they declare themselves for Codex homes only; the Plugins window's **Works in** card shows the kinds each plugin supports and turns it off for agent homes or chat providers.

**Settings → Floating tip** controls each hover field independently and can disable the tip entirely. Available details include numbering, local time, token counts, cache reuse percentage, context usage, model, reasoning effort, service tier, tool duration, command exit code, original tool output tokens, output truncation, and goal usage. Model, reasoning effort, and service tier are off by default; other fields are on. Missing values stay hidden, and collapsed text-mode rows do not show the tip. Context usage uses that call's recorded token count and context capacity; model settings come from the historical turn rather than the current composer selection. Tool measurements come from recorded tool envelopes, with timestamps used as a fallback for duration.

The right pane's **Process** entry lists the selected session's background processes, available CPU/memory metrics, and captured output. Select a process to inspect its output as it updates. Processes observed finishing remain available in the pane for reviewing final output. Refresh defaults to **0.5 seconds locally** and **2 seconds remotely**. Change either interval under **Settings → General → Process refresh** (0.1–60 seconds); these browser preferences save automatically and apply immediately without restarting the daemon. Refreshing pauses while the page is hidden and resumes with a fresh snapshot when it becomes visible.

The floating tip switches are also available in TOML. All are optional. For example:

```toml
[conversation_hover]
enabled = true
model = true
reasoning_effort = true
service_tier = true
cache_hit_rate = true
context_usage = true
cache_creation_tokens = false
timestamp = false
```

See [config.toml.example](config.toml.example) for every field name. These display settings belong to the main config and apply across Codex homes. Local clients reuse the shared sessions SSE connection for settings updates, and remote clients use encrypted polling. Direct file edits and updates in additional-home runtimes are picked up within five seconds in local mode and on the next remote settings poll. No restart is needed.

Each home runs in an isolated runtime with its own sessions, Codex app-server process, terminals, workflows, skills, pets, memories, live updates, and browser state. Only the main codex-deck process opens a network port; additional homes communicate with it over internal process IPC. Switching homes resets model, reasoning effort, and collaboration mode controls to the target home's Codex defaults.

Startup and remote settings (`port`, `dev`, `open`, and `[remote]`) always come from the main config, as do `[conversation_hover]` and `[codex_homes.*]`; each home's runtime reads the same main config. Runtime settings may be overridden by the selected home's own `codex-deck/config.toml`; this applies to the `translation_*` keys and `[proxy]`. If the selected home does not set a value, the main config value is used. The translation backend is the one the home's file selects (with `translation_backend`, or implied by its `translation_provider` or `translation_command`), otherwise the main config's. Chat providers belong to the main home, so every home can translate with them. Other keys in an additional home's file are ignored, with a warning at startup and in Settings. Edit a home's overrides in Settings → **Current home settings** or in the file itself. Every runtime reads the `translation_*` keys from the config files each time it translates, so edits to either file, including edits made by hand, apply on the next translation; the same goes for `[proxy]` (see above for when a running Codex app-server picks it up).

## Installation (Remote mode)

Quick map:

- `Server machine` (Docker host): runs remote `server` and hosts the web app.
- `Local machine` (where Codex runs): starts `codex-deck` CLI and connects to server.
- `Web page` (browser): signs in and controls connected local machines.

Security note:

- Synced Codex payloads are encrypted between `local machine` and `web page`; the `server` stores encrypted blobs plus routing metadata.
- If you open the web app directly from the server URL, that server controls the JavaScript sent to your browser. So only use the server-hosted web URL when you trust that server/operator.
- Use `https://` in real deployments. Use `http://` only for trusted local/lab testing.

### 1. Server machine: build and run

Clone the repository and enter the project root on the server machine:

```bash
git clone https://github.com/asfsdsf/codex-deck.git
cd codex-deck
```

Build the remote server image:

```bash
docker build -t codexdeck-server -f Dockerfile.server .
```

Server environment variables (used in this step):

- `CODEXDECK_REMOTE_ADMIN_PASSWORD` (required): password for `https://your-server-host/admin`.
- `CODEXDECK_REMOTE_SETUP_TOKENS` (optional): comma- or newline-separated setup tokens to seed on first boot. You can also create tokens later in the admin page.
- `PUBLIC_URL` (recommended): the public URL users and CLIs use to reach this server (use `https://...` in production).
- `CODEXDECK_REMOTE_BROWSER_AUTH_PERSISTENCE` (optional): browser login persistence. `session` ends on browser close, `remember` persists.

Run the server:

```bash
docker run -p 3005:3005 \
  -e CODEXDECK_REMOTE_ADMIN_PASSWORD=<admin-password> \
  -e CODEXDECK_REMOTE_BROWSER_AUTH_PERSISTENCE=remember \
  -e PUBLIC_URL=https://your-server-host \
  -v codexdeck-data:/data \
  codexdeck-server
```

This container serves both the remote web app and remote server. Data is stored in `codexdeck-data`.

### 2. Web page: create setup tokens

In a browser, open `https://your-server-host/admin`, log in with `CODEXDECK_REMOTE_ADMIN_PASSWORD`, and create one setup token for each local CLI you want to connect. If you prefer, you can still pre-seed tokens with `CODEXDECK_REMOTE_SETUP_TOKENS` before first boot.

### 3. Local machine: connect each Codex machine

On each local machine (the machine that has Codex CLI history), start `codex-deck` like this:

```bash
codex-deck \
  --remote-server-url https://your-server-host \
  --remote-setup-token <token-a> \
  --remote-username <cli-login-name> \
  --remote-password <cli-login-password>
```

### 4. Web page: sign in

Open `https://your-server-host/` in a browser and sign in with the same remote username and password used for that local machine.

## Guided Git diffs

Use `/codex-deck-diff` or `/ai-diff` in a session composer to fork the conversation and generate a guided tour of its repository's current Git changes. You can add a request, for example `/ai-diff --branch main Explain the API changes`. Enter and the Run button both execute the command. Bound Workflow and Terminal composers also support it.

If `codex-deck-diff` is missing, choose **Install locally**, **Install globally**, or **Cancel**. The fork runs in normal mode even when its parent uses Plan mode; the parent continues unchanged. A disabled installation must be enabled in Skills settings first. Git and Python 3 must be available on the CLI machine.

The fork has a diff guide icon in the session list. Use **Origin session** at the top left of the conversation to return to the source session, or **Diff guide** at the top right to open the full-screen viewer. These buttons work in local and remote mode, including mobile browsers. Incomplete or failed generation can be retried in the same fork. For an empty diff, read the explanation in the conversation. Embedded comments support export; persistent browser storage may be unavailable in the isolated viewer.

Artifacts live on the CLI machine under the active `$CODEX_HOME/codex-deck/diff/sessions/<forkSessionId>/`: `snapshot.json`, `guide.json`, and `diff-tour.html`. Each invocation creates a separate fork marked with a diff guide icon in the session list. Archiving preserves these files. When deleting the fork, choose **Delete session only** to retain the saved guide files, or **Delete session + diff guide** to remove them too. Retained HTML can be opened directly from its artifact directory. The default comparison is HEAD against current staged, unstaged, and non-ignored untracked code. A requested commit, branch, or tag is compared directly against current code.

## AI Terminal usage

You can chat with Codex at any time while working in the terminal.

<img title="" src="docs/img/ai-terminal.png" alt="Codex Deck Flow preview" width="641">

To use AI Terminal:

1. Click `Terminal` in the left pane.
2. Click `New` and pick a project, or type its path.
3. Alternate between typing shell commands and chatting with the Codex session.

You can also:

- Click `Chat in session` to see the detailed steps in the Codex session.
- Click `Continue` to let the Codex session continue.
- Drag the bar between the chat cards and the terminal to make the terminal taller or shorter; the height is remembered in this browser.
- Click the full-page button in the terminal's toolbar to hide the side panes, header and message box; click it again to bring them back.

## Workflow usage

Workflow is off by default. Enable it in **Plugins** for the current Codex home.

<img title="" src="docs/img/codex-deck-flow.png" alt="Codex Deck Flow preview" width="641">

To create a new workflow:

1. Click `Workflow` in the left pane.
2. Click `New`, enter a workflow ID and pick a project, or type its path.
3. Describe what you want in the chat.

Example chat requests (user side only):

- **Ask questions**: "How do I use the codex-deck-flow workflow system?"
- **Create tasks**: "Create a workflow to add GitHub OAuth login with backend API updates, frontend UI changes, and tests."
- **Create tasks**: "Create 10 tasks. Each task should dive into the project, find a frontend UI bug, and fix the code until all unit tests pass."
- **Add tasks**: "Add a task to make a better improvement based on the previous task."
- **Merge git worklist**: "Merge the tasks."
- **Show task status**: "Summarize task running status."
- **Add memory to agents**: "Fix the code until all unit tests pass for all tasks in all workflows."
- **Diagnose workflow**: "Workflow fails to run. Please fix it."

> **Notes:** `sandbox_mode = "danger-full-access"` is enabled for workflow agents.

Requirements:

- Run inside a Git repository.
- Skill codex-deck-flow is installed.

## Development

```bash
git clone https://github.com/asfsdsf/codex-deck.git
cd codex-deck
pnpm install
pnpm build
pnpm dev
```

Use the pnpm version declared in the root `package.json` (`pnpm@10.32.1`), which
matches the workspace packages. The root `pnpm-lock.yaml` is committed and covers
all workspace packages. When changing dependencies in any `package.json`, run
`pnpm install` and commit the updated lockfile with the manifest changes. Verify
reproducible installs with `pnpm install --frozen-lockfile`, which is also used by
source updates. When merging dependency changes, resolve manifest conflicts
first, then run `pnpm install` and commit the reconciled lockfile.

After pulling changes, refresh dependencies and rebuild before starting:

```bash
git pull
pnpm install --frozen-lockfile
pnpm build
```

The [Dependency checks](.github/workflows/dependencies.yml) workflow verifies a
frozen install, the native terminal module, and the local app build on Linux,
macOS and Windows. The Windows job also builds the tray launcher, runs the
unit suite, tests tray startup and shutdown, and exercises the terminal in
Edge. Maintainers should require these checks in
the target branch's protection rules before merging. If a frozen install reports
an outdated lockfile, the dependency change needs a matching lockfile update.

`pnpm dev` starts:

- frontend at `http://localhost:12000`
- backend at `http://localhost:12001`

## Build portable packages

```bash
pnpm build:packages
```

This builds portable archives in `./build/` for:

- `macos-arm64`
- `macos-x64`
- `linux-x64`
- `windows-arm64`
- `windows-x64`

On non-Linux hosts, `linux-x64` packaging requires Docker because `node-pty` must be installed on Linux.

Limit targets with:

```bash
./scripts/build-packages.sh --targets macos-arm64,macos-x64
./scripts/build-packages.sh --node-version 24.24.0 --targets windows-arm64,windows-x64
```

Run the packaging script in Bash on macOS or Linux. Windows targets require the
.NET SDK on the build host to compile the tray app in `native/windows-launcher`
and the computer-use helper in `native/windows-computer-use`.
Both Windows architectures use the same .NET Framework 4.8 executable and
CPU-specific Node.js and terminal binaries. Windows users do not need the SDK.

## Acknowledgements

- Server design inspiration: [slopus/happy](https://github.com/slopus/happy)
- Web theme inspiration: [kamranahmedse/claude-run](https://github.com/kamranahmedse/claude-run)

## License

MIT © zzami
