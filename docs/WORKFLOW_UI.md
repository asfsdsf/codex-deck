# Workflow UI Command Mapping

The **Workflow** built-in plugin contributes the left pane's Workflow entry and
the workflow board, and serves the workflow API under
`/api/plugins/codex-deck.workflow/routes/workflows` (formerly `/api/workflows`).
Workflow is off by default. Enable it for the current Codex home in
**Plugins**. Disabling it hides the board, stops its browser subscriptions
and removes those routes (they answer 503). Running workflows continue on
the daemon.

While enabled it also provides the read-only `workflow` service (`list`, `get`)
and publishes `workflow/changed` when a workflow's files change. Browsers may
call the service in local mode; in remote mode it is for plugins only, like the
direct workflow routes.

This document records the current button-to-command mapping for the Workflow pane in the codex-deck web UI.

## Windows workflow commands

On Windows the Workflow pane invokes the bundled `skills/codex-deck-flow/scripts/run.py` with Python 3 in UTF-8 mode. Install Git for Windows and Python 3.10+ on the machine running Deck. Set `PYTHON_BIN` to the full path of the interpreter if needed. The buttons and command arguments below are the same on every platform.

For example, from the source checkout, check the workflow daemon without starting it in PowerShell.

```powershell
python -X utf8 .\skills\codex-deck-flow\scripts\run.py daemon-status
```

The workflow daemon is separate from the Unix service installer. On Windows it runs in the background and uses the same workflow registry and explicit start, stop and merge actions. On Unix, Deck uses the project's installed `run.sh` when available and falls back to the packaged Python entry point.

## Notes

- Hover over the Workflow sidebar or the board header to reveal **Ask AI**. The board assistant uses the selected workflow's project directory. Choose a Codex home, agent home or chat provider in the title bar. The server remembers the selection for this button. The first message starts a separate conversation. **Open session** opens that conversation, and **Unbind** keeps its history. This assistant does not start a workflow or send a turn to a task.

- MCP inventory, OAuth, widget operations, and elicitation retain their registration environment. Servers that share a name are shown separately.

- Managed human-command checkpoints appear in Pending approvals even without a tool block. They require a one-time human decision, and resolution updates all browsers.

- The Codex, Terminal, and Workflow panes share `web/components/message-composer.tsx`. The main app supplies each pane's send, queue, interrupt, and initialization callbacks; draft, attachments, translation, and picker state stay inside the composer.

- The Workflow viewport loads its component when first opened, with a loading indicator inside the viewport while its code downloads. The surrounding sidebar and composer remain available.

- Workflow chat composers offer service-tier choices from the selected model catalog. Choices honor upstream feature and policy gates, reset when the model or Codex home changes, and apply to workflow chat sends and bootstrap messages.

- The Workflow pane uses the same browser-side local/remote transport abstraction as the rest of the app, so browsing workflows, opening logs, and invoking actions work in both local and remote mode.
- Workflow list, daemon status, and selected workflow detail all auto-refresh through the shared local/remote transport subscriptions.
- Workflow follow-up refreshes are targeted: workflow mutations and daemon-side workflow summary changes wake the existing workflow list and selected-detail subscriptions immediately, so new scheduler/session/thread state shows up in the selected workflow viewport without waiting for a manual reselect.
- The left Workflow pane lists workflows the way the Codex pane lists sessions: a search box, a view-options button and a `New` button on one row, and rows grouped by project (or by date, or not at all), sorted by last update or creation time, with pins, collapsible groups and a hover card. View options, collapsed groups and pins are stored apart from the Codex list's, per Codex home for pins.
- Each row shows the workflow title, its state (a spinner while running, a red dot when failed, a ring while still a draft; completed and cancelled workflows show none), `done/total` tasks once it has tasks, and its time. The hover card adds the status, task counts, workflow ID and target branch.
- The view options' `Show` filter narrows the list to running, draft or failed workflows, and its `Project` choice to one project. An active filter shows as a chip under the search row that clears it.
- A row's `…` button or right-click menu pins it, copies its workflow key or project path, shows only its project, or deletes it. A project group's `+` opens `New` for that project.
- `New` opens a small form with a `Workflow ID` field, a `Project path` field and the most recently used projects (workflow projects and Codex session projects). Choosing a project or pressing `Create workflow` creates the workflow there; an empty path uses the selected workflow's project. The collapsed rail's `+` opens the same form.
- The form validates workflow IDs before submit and creates an empty workflow draft (`tasks: []`) from that ID through the backend's native workflow-file writer; it does not require the `codex-deck-flow` skill to be installed. Creating a workflow in another project clears a project filter that would hide it.
- In the main Workflow viewport header, `Chat in session` and `Stop All` are exposed; merge actions are not exposed there.
- The main Workflow viewport header no longer exposes `Validate` or `Trigger`; those commands are still available through workflow control flows outside that header.
- In the shared main-content header, the workflow subtitle project name is now clickable and copies the full workflow `projectRoot` to the clipboard; the equivalent project-name labels in the Terminal and Codex headers behave the same way.
- In the main Workflow viewport, a `Latest session message` box now appears directly above the `Overview`, `Tasks`, `History`, `Logs`, `Control`, and `Raw JSON` buttons and reuses the same `MessageBlock` rendering path and important-message selection rules as chat-mode workflow creation.
- The main Workflow viewport now has the same bottom composer shell as the Codex pane, including the `Plan` toggle, model/effort controls, context indicator, attachment button, and message input.
- Plan proposals in the Codex conversation can be implemented in place or in a new conversation. The new-conversation action hands the original plan to Codex and opens the implementation thread in the same working directory once its first turn starts. If handoff fails, the proposal remains available to retry.
- The shared bottom composer (Codex, Terminal, and Workflow tabs) has a translate button next to the attachment button: it translates the draft from the user language (Chinese) to the LLM language (English) via `POST /api/translate`, shows translated text incrementally as the backend produces output, and toggles back to the original draft on a second click; editing the draft or sending it clears the translation state. A translation failure restores the original draft.
- In the main Workflow viewport bottom composer, `Send` sends the drafted message to `workflow.boundSession` without leaving the Workflow pane.
- When the workflow already has `workflow.boundSession`, the main Workflow viewport bottom composer now exposes the full session slash-command set instead of the old `/model`, `/plan`, `/collab` subset.
- In the bound Workflow composer, slash commands keep the same behavior as the Codex session composer, including commands that switch to Codex view or open the right pane.
- When a workflow has no `workflow.boundSession`, the bottom composer primary action changes from `Send` to `Init`; `Init` creates or reuses the workflow chat session, binds it, and stays on the Workflow pane instead of navigating into the session.
- When a workflow has no `workflow.boundSession`, both `Chat in session` and `Init` first inspect workflow-project skills for `codex-deck-flow`; if it is missing from both project-local and global scopes, a floating modal (like the other workflow dialogs, a replaceable part of the Dialogs built-in in `builtin-plugins/dialogs/`) asks whether to install it locally, install it globally, or cancel initialization.
- When `Init` is triggered from the Workflow bottom composer with draft content, the first bootstrap message now includes a handoff hint and embeds the draft as the user's first request, so a second manual `Send` is not required.
- When a workflow has no `workflow.boundSession`, slash-command suggestions are hidden and `/...` input is treated as ordinary draft text until the workflow is initialized.
- In the Codex message viewport, when the selected session matches `workflow.boundSession`, a `Workflow` button appears under the header at the top-left and jumps to the first matching workflow.
- In the left Codex session list, workflow-linked sessions show a role label: `scheduler`, `flow task`, or `flow chat`. Compact rows place it before the title, comfortable rows on the detail line, and the row's hover card repeats it.
- The left Workflow list shares the session list's rows: a one-line title in compact density (the hover card shows the full title, path and times), the time on the right, and **Delete workflow** in the row's `…` menu or right-click menu. Grouping, pins and view options apply to the Codex session list only.
- In the main Workflow viewport header, the right-pane toggle is UI-only and does not invoke `codex-deck-flow`.
- In Workflow view, the right pane now reads diff/file-tree/file-content/skills from the selected workflow's `projectRoot` even when no workflow session is bound.
- File links in the latest bound session message, scheduler text, and task summaries open in Files. Absolute links inside `projectRoot` use the normal workspace preview. An outside link opens only that file in read-only mode and leaves the tree rooted at `projectRoot`.
- In the Workflow `History` tab, entries render as structured cards with status badges, task/session jump buttons, and syntax-highlighted JSON blocks for payloads and remaining details instead of a single raw event dump.
- In the Workflow `Tasks` tab, long text blocks inside Scheduler and Task cards (for example scheduler reason/prompt and task summary/failure) now render as markdown (matching the Codex message style), use a capped max height, and become internally scrollable to avoid oversized cards on desktop/mobile.
- Browser console tracing now logs only daemon-owned Codex runtime commands (`codex exec` and resume-helper turns) as workflow history updates arrive. The global toggle is `window.__CODEX_DECK_DAEMON_COMMAND_LOG_ENABLED__` and defaults to `true`; set it to `false` to silence these console entries.
- In the Workflow `Raw JSON` tab, the workflow document is shown as syntax-highlighted exact JSON with visual line wrapping and fallback scrolling so long documents stay readable on desktop and mobile.
- Some buttons map to codex-deck-flow script commands.
- Some buttons are UI-only navigation or read-only backend fetches and do not invoke `codex-deck-flow` scripts.

## Buttons that map to codex-deck-flow commands

### Launch task

- UI button: `Launch task`
- Behavior note: if the selected task reuses a branch from a finished dependency predecessor in the same workflow, codex-deck-flow now removes the predecessor worktree first and then reattaches that branch to the new task worktree. Unordered shared-branch task layouts remain invalid and fail validation.
- Skill script command:
  ```bash
  .claude/skills/codex-deck-flow/scripts/run.sh launch-task --workflow <workflow-path> --task-id <task-id>
  ```
- Underlying shell / Python target:
  ```bash
  python3 .claude/skills/codex-deck-flow/scripts/workflow.py launch-task --workflow <workflow-path> --task-id <task-id>
  ```

### Start daemon

- UI button: `Start daemon`
- Skill script command:
  ```bash
  .claude/skills/codex-deck-flow/scripts/run.sh daemon-start
  ```
- Underlying shell / Python target:
  ```bash
  python3 .claude/skills/codex-deck-flow/scripts/daemon.py start --project-root <project-root>
  ```

### Stop daemon

- UI button: `Stop daemon`
- Skill script command:
  ```bash
  .claude/skills/codex-deck-flow/scripts/run.sh daemon-stop
  ```
- Underlying shell / Python target:
  ```bash
  python3 .claude/skills/codex-deck-flow/scripts/daemon.py stop --project-root <project-root>
  ```

### Send control message

- UI button: `Send control message`
- Skill script command:
  ```bash
  .claude/skills/codex-deck-flow/scripts/run.sh daemon-send --workflow <workflow-path> --type <message-type> --reason <reason> --payload-json <json>
  ```
- Underlying shell / Python target:
  ```bash
  python3 .claude/skills/codex-deck-flow/scripts/daemon_send.py --project-root <project-root> --workflow <workflow-path> --type <message-type> --reason <reason> --payload-json <json>
  ```

### Stop All

- UI button: `Stop All`
- Behavior:
  - Stops daemon-started processes for the selected workflow only.
  - Covers active scheduler command execution and running task-runner processes for that workflow.
  - Applies dangling-turn repair to any known session IDs associated with the stopped processes.
  - The header shows a hint with the stopped process count after the action completes.
- Skill script command:
  ```bash
  .claude/skills/codex-deck-flow/scripts/run.sh stop-workflow-processes --workflow [absolute path to workflow JSON file]
  ```
- Underlying shell / Python target:
  ```bash
  python3 .claude/skills/codex-deck-flow/scripts/daemon_send.py --project-root [absolute project root path] --workflow [absolute path to workflow JSON file] --type stop-workflow-processes
  ```

## Buttons that do not map to codex-deck-flow commands

### Open session

- UI button: `Open session`
- Behavior: switch the app to Codex mode and open the related session
- No `codex-deck-flow` script command is invoked

### New workflow

- UI button: `New` in the left Workflow pane (also a project group's `+` and the collapsed rail's `+`)
- Form fields: `Workflow ID` and `Project path`, with recent projects to pick from
- Form behavior:
  - Validates the entered ID locally and shows the problem under the field. Allowed characters are letters, numbers, `-`, `_`; spaces and other special characters are rejected.
  - On submit, creates an empty workflow draft by calling the workflow create API with:
    - `workflowId = [entered id]`
    - `title = [entered id]`
    - `request = "Empty workflow scaffold"`
    - `tasksJson = []`
  - Uses the chosen project, or the typed `Project path`, as `projectRoot`.
  - The backend writes the workflow JSON, lock file, and registry entry directly; no `codex-deck-flow` skill command is invoked.

### Chat in session

- UI button: `Chat in session`
- Behavior when the workflow already has `workflow.boundSession`: switch the app to Codex mode and open that bound session without changing the current Codex project filter selection
- Behavior when the workflow is not yet bound:
  1. Inspect workflow-project skills for `codex-deck-flow`
  2. If `codex-deck-flow` is missing from both project-local and global scopes, show a floating prompt with `Install locally`, `Install globally`, and `Cancel init`
  3. If the user cancels, stop without creating or binding a session
  4. Create a new Codex session in the workflow project root
  5. Prefix the bootstrap message with the chosen `$skill-installer` install request when the prompt was used
  6. Send this bootstrap message to the new session:
     ```text
     (Use skill codex-deck-flow) The workflow ID is [workflow ID] and the project path is [workflow project path]. Please read the information of the workflow and do not do other things.
     ```
  7. Persist the new session ID to `workflow.boundSession` in the workflow JSON
  8. Switch the app to Codex mode and open the new bound session without changing the current Codex project filter selection
- Install prefix when `Install locally` is chosen:
  ```text
  $skill-installer install the codex-deck-flow skill from GitHub repo asfsdsf/codex-deck, branch main, path skills/codex-deck-flow, into the appropriate project-local skills destination that you infer automatically from the local context. Do not install globally. Then do following:
  ```
- Install prefix when `Install globally` is chosen:
  ```text
  $skill-installer install the codex-deck-flow skill globally from GitHub repo asfsdsf/codex-deck, branch main, path skills/codex-deck-flow, using the default global Codex skills directory. Then do following:
  ```
- No `codex-deck-flow` script command is invoked directly by the UI button; it instructs the created Codex session to use the skill in the bootstrap prompt

### Diff guide command

- `/codex-deck-diff` and its alias `/ai-diff` both appear in the slash-command list and accept an optional multiline request in session, bound Workflow, and bound Terminal composers. Selecting either command leaves room to enter the request. Enter and the primary Run button dispatch the command; an unbound composer treats slash text as its normal initial request.
- Before forking, the CLI checks the source project, Git/Python tooling, and skill availability. A missing skill offers **Install locally / Install globally / Cancel**. Cancel preserves the draft and creates no fork. Disabled skills require enabling in Skills settings.
- The command forks the active bound session with its conversation history, opens the persistent fork, and sends the diff-skill bootstrap in default execution mode. When Codex stores inherited history as parent references, conversation loading follows those references up to the captured fork point, including nested forks. Inherited messages are read-only; later parent messages are excluded. Pagination and live updates continue from the inherited history in both local and remote mode. The parent mode and active turn remain intact; the fork receives no workflow or terminal binding.
- Artifacts are owned by the fork under the active CLI's `$CODEX_HOME/codex-deck/diff/sessions/<forkSessionId>/`. Persisted metadata records the parent session; the bootstrap supplies explicit paths for `snapshot.json`, `guide.json`, and `diff-tour.html`, and requires capture with `--omit-source`. This applies to both slash-command aliases and retries. The HTML is published after a successful snapshot-based build.
- Readiness requires valid guide/snapshot JSON with matching comparison metadata and complete HTML. Source-free snapshots retain Git identities, diff hunks, newline flags, and hidden-range descriptors, with no compressed source blobs or hidden unchanged text. Artifact size alone does not make a guide unavailable. Only the guide summary and HTML travel to the browser.
- Diff sessions show a **diff guide** text badge using the same session-list style as Terminal and Workflow roles. The conversation has a sticky **Origin session** button at the top left that opens the source/parent session, and a **Diff guide** button at the top right that opens a responsive full-screen viewer with Close, Refresh, and generation/error states. Both buttons remain visible when scrolling, truncate long labels on narrow screens, and follow the app theme. Origin navigation uses the normal session selection checks, including sessions outside the current list; a missing source shows the existing unavailable-session message. The saved parent relation survives reloads and works in local and remote mode. Explicit generation retries reuse the fork. An empty diff produces an explanation in the conversation.
- Embedded source operations load through the active CLI's origin repository. Baseline source comes from the recorded commit; current-side source is reconstructed by applying the captured diff, so later working-tree edits and moved branch/tag names do not affect it. Full-file views, hidden context, definition previews, references, transition citations, and review-comment validation/export use the scoped, paginated source API in both local and remote mode. Missing commits and invalid reconstruction show retryable errors without falling back to another revision or embedded source. Source responses are bound to the sandboxed frame and discarded after navigation, refresh, or close. Standalone source-free HTML displays the captured diff and authored excerpts; complete-source actions report that a provider is required. Existing earlier snapshot formats require regeneration.
- The embedded viewer adds translation icons to each left-pane step title, the selected step's middle-pane heading and main description, and each code-change note's title and description. Icons sit at the top right inside their blocks, leaving note bodies and subsequent title lines the full available width. Translation controls remain separate buttons so their clicks do not activate the surrounding navigation or note. Each icon independently toggles English → Chinese and back, reuses the message translation cache, and retains its state while navigating steps. The **Auto translate** toggle beside Refresh starts off. Enabling it translates all sidebar step titles and the current step's heading, main description, and notes; entering another step automatically translates its descriptions, including when revisiting a step. Individual icons can still show originals: description overrides last until leaving the step, and sidebar overrides remain during navigation. Disabling auto translation restores all originals, clears queued requests, and prevents delayed results from changing the displayed text. Bulk requests are limited to four groups at a time, prioritizing the selected step. Partial translations appear immediately in each field while individual controls remain disabled and show loading. Failures restore the original text and allow retry; only successful complete translations enter the cache. Translation clicks preserve step selection and highlighted lines. On mobile, the selected step's title toggle sits inside the step selector frame, before its dropdown arrow, and all translation controls retain 44-pixel touch targets. This app-only enhancement streams accumulated output over local SSE and encrypted polling in remote mode. At most four translation requests run across the page at once; the skill, saved guide JSON/HTML, source code, paths, and line numbers stay unchanged. Refreshing keeps the auto-translate setting; reopening the viewer starts with auto translation off and original text. Cached translations remain available until page reload.
- Deleting a diff session offers **Cancel**, **Delete session only**, and **Delete session + diff guide**. Deleting only the session retains its saved guide files in the original artifact directory, including the standalone HTML; choosing both removes that directory. The source/parent session is preserved. The dialog wraps its actions on narrow screens and disables them while deletion is running.
- Guide HTML travels through the app's JSON transport in both local and encrypted remote mode and runs inside an isolated iframe. Comment export remains available when embedded browser storage is unavailable. Persistent roles and readiness recover after reload/reconnect/tab wake and update across clients. Archiving preserves artifacts. Session deletion defaults to artifact cleanup for existing API callers; `deleteDiffGuide=false` explicitly retains the files in both local and remote mode.

### Review and side sessions

- `/review` opens the review target dialog and calls native `review/start` with `delivery: "inline"`, matching Codex CLI. The review runs as a turn in the composer's bound conversation for both legacy and paginated threads. Deck tracks that conversation's running turn and uses Codex's native review output; Codex owns reviewer behavior and the `review_model` configuration. Deck does not create or fork a separate session for review. Shared app-server connections subscribe to the current thread before starting the review and re-subscribe after reconnecting. A thread-not-loaded response triggers a resume and one retry on the same thread; other RPC and connection failures remain visible.
- Sessions with a native review origin and `/side` sessions show **review** and **side** badges using the same session-list style as **diff guide**. Both reuse the sticky **Origin session** button in the conversation, with the same theme, narrow-screen layout, and session-availability checks. The side-session Return button and Side badge no longer appear in the top bar.
- Review badges and origin links are recognized only from Codex's native `session_meta.source` (`subagent: review`) and `parent_thread_id`. Starting an inline review does not label the current conversation as a separate review session or create Deck-specific markers or saved origin metadata. Native review child sessions use the same read-only detection whether created by Deck or Codex CLI, including SQLite-backed and compressed session listings through bounded metadata reads.
- On supported local paginated storage, `/side` saves an attached Codex side chat. The conversation shows tabs for the main conversation and its side chats. Use the close button to hide a tab and **Reopen side chat** to restore it. Attached chats show their own transcript and appear in session search when **Include attached side chats** is checked. Delete the attached chats before deleting their main conversation. On older servers or unsupported storage, `/side` creates a regular fork with the existing side-conversation boundary. Deck derives origins from Codex metadata and the boundary and refreshes the tabs across browsers.
- Review feedback wrapped in `<user_action>` and structured final review JSON render as review cards in conversations and latest-session previews. Cards show the summary, verdict when provided, finding count, priority labels, Markdown explanations, and file/line links that use the normal file viewer. **Original review** exposes the complete source payload; existing message copy, translation, and editing remain available. Cards follow the app theme and wrap on mobile. Incomplete, malformed, and unrelated messages retain their normal rendering.

### Native workflow commands

- `/mcp` opens MCP administration for the composer’s bound session (or global inventory without a session). It lists servers, tools and schemas, authentication, resources, and retained startup/OAuth status. OAuth returns an explicit authorization link; **Reload configuration** reloads the shared registry. Snapshots reconcile across tabs and encrypted remote polling.

- `/usage` opens account limits and reset times, credit balance, daily activity, and conversation credit/USD estimates when supplied by Codex. Missing capabilities show explicit availability messages. Reset redemption requires an in-dialog confirmation and retains its attempt ID across retries; account notifications and visible-page polling refresh every client.

- `/recap` generates a bounded catch-up in an ephemeral thread using the conversation model/provider, inherited permission restrictions, and disabled tools. The dialog shows preparation/generation, summary, next action, and failures. Concurrent requests for the same session share one job; results and progress reconcile across clients. Jobs time out, detach temporary threads, and remain available for the lifetime of the Deck process.

- `/export [file name]` opens a Markdown preview of the bound conversation’s complete available transcript. **Download Markdown** saves it through the browser, preserving message order, role/time/model details, summaries, tool calls/results, and image references. Refresh captures newer activity; the same conversation reader serves local and remote mode.

- `/experimental` discovers the host’s paginated feature catalog for the bound thread. Beta features are shown first, with an option to inspect other stages. Saving writes only changed feature keys through native config APIs and reads back effective settings; managed overrides remain visible. Running tasks retain their settings, and other clients refresh after saves. Removed/deprecated entries cannot be toggled.

- `/warnings` opens retained host and conversation warnings, configuration warnings, and deprecation notices. Up to 256 warnings are retained separately from tool progress for this Deck process. New warnings refresh every connected browser; reconnecting clients read the current snapshot. Details include category, timestamp, scope, and a redacted payload.
- `/debug-config` reads native effective configuration for the conversation working directory, the reported configuration-layer stack (including disabled reasons), value origins, and managed requirements. It preserves partial results on unsupported APIs and explicitly reports when requirement sources are not exposed by the connected server. Config credentials, environment/header values, and URL authentication are redacted before reaching the browser. Conversation turn overrides are separate from this host configuration view. Both views use the same local and remote browser transport, support manual refresh, and refresh on relevant shared changes and reconnects.
- Live steering: while a turn runs and the session composer has a draft, the primary button reads **Steer** and Enter delivers the draft into the running turn with `turn/steer`, using the turn the browser saw as the `expectedTurnId` precondition (a stale id is retried once with the server-reported turn; a turn that already finished starts a new turn instead). A hint row above the textarea offers **Queue** (also Tab) to hold the message for after the turn and **Interrupt & send** to stop the turn and send the draft as a new turn. Review and compact turns reject steering, so those messages are queued. Steered messages show “Steering — submitted after the next tool call” until Codex records them.
- Shared message queue: queued messages are stored by the app-server (`thread/queue/*`), so every tab, device, and reconnecting client sees the same queue. Queued items appear at the end of the conversation with **Send now**, **Edit**, up/down reorder, and **Cancel**. The app-server starts the next item itself when a turn completes, so browsers never auto-start queued items and several connected clients cannot double-send. Interrupting a turn pauses the queue until a later turn completes; **Send now** interrupts a running turn and starts that item immediately. `thread/queue/changed` notifications, reconnect snapshots, and page visibility refetch the queue in local and remote mode. App-servers without the queue API fall back to the browser-local queue (send now and cancel only).
- Structured output: `POST /api/codex/threads/:id/messages` (and the plugin `codexSessions.submit` service) accept an `outputSchema` JSON object (up to 64 KB, 400 otherwise) and send it on `turn/start`; a schema send always starts a new turn and never steers. The session composer has no schema control.
- `/ide [on|off|status]` mirrors Codex CLI IDE context. The Deck backend (which runs next to the IDE) asks the desktop/IDE-extension IPC router (`$CODEX_HOME/ipc/ipc.sock`, then the legacy temp-dir socket) for the active file, selection, and open tabs of the session's working directory; sockets not owned by the current user, or in directories other users can write to, are refused. Enabling succeeds only when the IDE answers, otherwise Codex CLI's hint is shown. While on, a cyan **IDE context** row above the composer summarizes what the next message includes (file, selected lines, tab count) with refresh and turn-off buttons; each send fetches fresh context and prepends it with the `## My request for Codex:` delimiter, warning once if it had to be skipped. Selection text never reaches the browser, and transcripts show only the request. The toggle is per browser page and off by default; Windows is not supported.
- MCP App widgets: an MCP tool call whose descriptor declared `mcpAppUi` (or the legacy `mcpAppResourceUri`) shows an **MCP App** card after the tool call, live and after reload. **Show widget** reads the `ui://` resource through `mcpServer/resource/read` (scoped to the originating call) and renders it in an opaque-origin iframe (`srcdoc`, `sandbox="allow-scripts"`, no same-origin, no popups/forms) behind the MCP Apps default CSP, widened only by validated https/wss domains the resource declares. The postMessage bridge implements `ui/initialize`, tool input/result notifications, size changes, inline/fullscreen display modes (toolbar toggle, Esc, the descriptor's preferred mode), theme changes, `ui/open-link` (user confirms each link) and `tools/call` (user approves each call or allows one tool for that widget; only the originating server's app-visible tools, one call at a time, rate-limited in browser and backend). `ui/message`, `ui/update-model-context` and `resources/read` from widgets are rejected as unsupported.
- `/daybreak` checks the OpenAI provider, account type, effective Daybreak feature gates, and advertised per-model access programs. A selection uses native thread metadata and applies only to new turns; the send bridge revalidates the actual turn model and selects an advertised Daybreak or standard program. Missing eligibility never implies access, and disabling remains available when prior eligibility disappears. Selection changes refresh all clients.
- `/presets [draft]` opens reusable prompts and slash commands stored in native config `tui.presets` slots `0`–`9`, shared with Codex CLI. **Run** submits the preset through the normal composer path (a slash-command preset dispatches that command; prompts queue while a turn runs); **New preset** (prefilled with any text after `/presets`), **Edit**, and **Delete** follow upstream validation (non-empty, no `!` shell commands, ≤ 8,000 UTF-8 bytes). Replacing or deleting a slot requires an in-dialog confirmation; presets defined outside the user config are read-only. Writes are version-checked so a stale tab cannot overwrite another window’s change, and every client refreshes after saves.
- `/login` opens **Codex account** — the Codex CLI account on the Deck host, separate from Deck’s remote-server login. It shows the signed-in identity and model provider, and offers the upstream sign-in methods allowed by `forced_login_method`: **Sign in with Device Code** (works when the browser is on another machine; shows the verification link and one-time code), **Sign in with ChatGPT** (explicit authorization link whose callback must reach the Codex machine), **Provide your own API key**, and, when the `bedrock_setup_wizard` feature is enabled, **Use Amazon Bedrock** (detected AWS profiles/environment credentials, access keys, or a Bedrock API key, followed by the GovCloud advisory check). Providers that require gateway OAuth show a gateway sign-in section with an explicit authorization link and cancel. Credentials are POSTed to the backend, forwarded to app-server, and never returned to browsers. The pending sign-in attempt and its result are shared with every client; starting another method cancels the previous attempt. `/logout` opens the same dialog with a logout confirmation.
- `/import` opens **Import setup**, mirroring the upstream migration flow. It detects importable setup from Claude Code (and Cursor) for the home directory and the bound session’s project, asks for a source when more than one has items, and lists detected items grouped as **Tools & setup**, **Current project**, and **Chat sessions** with per-item checkboxes (all selected by default). **Import selected** starts a native import; only items the server re-detects are forwarded. Progress, completion, and per-type imported/failed results (with failure messages) are shared with every client; a second import is refused while one is running. **Check again** clears a finished run and re-detects remaining items.
- `/apps` opens **Apps** (ChatGPT connectors) when the `apps` feature is enabled and Codex is signed in with ChatGPT. It lists installed and available apps from paginated `app/list` (scoped to the bound thread), with search, status (**Installed**, **Installed · Disabled**, **Can be installed**), and an explicit **Install on ChatGPT** / **Manage on ChatGPT** link for installation and app sign-in. **Disable app** / **Enable app** writes `apps.<id>.enabled` and `disabled_reason` like upstream; **I already installed it** and **Reload apps** force-refresh the catalog. `app/list/updated` and every change refresh all clients.
- `/plugins` opens **Plugins** when the `plugins` feature is enabled. Tabs show **All plugins**, **Installed**, each Codex marketplace (CLI-only `openai-bundled` hidden), and **Add marketplace**. The same floating window also lists Codex Deck plugins, each labeled by its system. Codex plugins show status, source, and policy; **Details** reads skills, apps, MCP servers, hooks, and policy links. Codex plugin **Install**, **Uninstall**, **Add marketplace**, and **Remove marketplace** require an in-dialog confirmation; **Enable**/**Disable** writes `plugins.<id>.enabled`; git marketplaces from the user config offer **Upgrade marketplace**. Install targets and uninstall identities are re-derived from the server catalog, admin-installed or admin-disabled plugins cannot be changed, and duplicate concurrent changes are refused. After installing, apps that need authentication walk through an app-setup flow with explicit ChatGPT links. Deck shows up to 50 Codex plugins per page. Filters and typed searches apply to the entire catalog, including plugin keywords, before Deck selects the page. **Search catalog** adds matches from Codex’s native search. Browsers viewing the same project share a catalog read for up to a minute. **Refresh** requests a fresh catalog from Codex. If the shared connection drops during a catalog read, Deck retries the read once. Plugin changes are never replayed. Remote entries use their catalog IDs so that same-named plugins from different publishers stay distinct. Changes refresh `/plugins` and `/apps` in every client.
- Dynamic task tools (no slash command): threads Deck starts register a `codex_deck` tool namespace — list/read/wait tasks, rename, archive/restore — mirroring upstream's dynamic transport, which omits delegation tools (create/send/fork). The backend answers every `item/tool/call` exactly once for all browsers. Unknown namespaces, unknown tools and invalid arguments return a failure result instead of leaving the turn hanging. Calls render in the conversation, live and after reload, as "List tasks", "Read task", "Wait for tasks", … blocks with readable results. Set `CODEX_DECK_DYNAMIC_TOOLS=0` to disable them. Registration is skipped when a configured MCP server is named `codex_deck`.
- `/pwd` shows `Current working directory: <path>` for the bound conversation. `/cd [path]` (default `~`) resolves `~` and relative paths on the Deck backend host against the conversation's current directory, rejects missing paths and non-directories, and requires an idle conversation without queued input. Like the Codex CLI, it continues in a history-preserving native fork started in the new directory (so project configuration and instructions reload) and selects that fork; the source conversation is kept. The new session appears in every tab through the normal session list updates.
- `/permissions` (alias `/approvals`) opens **Permissions** for the bound conversation: the effective permission profile, approval policy, approvals reviewer, sandbox, and workspace (read from the native thread), then the upstream **Update Model Permissions** choices — Ask for approval, Approve for me (only when auto-review is enabled and allowed), Full Access, Read Only, and configured profiles from `permissionProfile/list`. Choices blocked by `configRequirements/read` show "Disabled by requirements"; Full Access requires the upstream "Enable full access?" confirmation. **Advanced** combines a profile with an explicit approval policy/reviewer. `/permissions <profile-id> [--approval-policy=<policy>] [--reviewer=user|auto_review]` applies directly. Selections use `thread/settings/update`, apply to subsequent turns, and refresh open dialogs in every tab via `thread/settings/updated` (local SSE or encrypted remote polling).
- Auto-review (Guardian) activity appears below pending approvals in the conversation: "Reviewing approval request" progress with action summaries, then approved/denied/timed-out decisions for the latest turn with risk level, user authorization, and rationale, plus the upstream strict-review notice. Codex does not persist these events in rollouts, so the Deck backend retains the latest 50 per conversation for browser reloads and every tab (local SSE or encrypted remote polling); they are lost when the Deck backend restarts. Guardian warnings join the **Codex notices** bar. `/approve` opens **Auto-review Denials** (newest ten, searchable); selecting one, or **Approve one retry** on a denied card, calls `thread/approveGuardianDeniedAction` once — concurrent clients cannot approve the same denial twice — and the retry still goes through auto-review.
- **New**, **New session here**, and `/new` open a draft in the conversation canvas. Choose a recent project or enter a folder. The draft has no Codex thread ID. File and skill suggestions use the project folder, and switching projects keeps the prompt. The first send creates the thread and sends the message in the chosen directory. A failed checkout keeps the draft open. Retrying a failed turn after thread creation reuses the same thread and checkout.
  - **Local** uses the project folder. In a Git repository, selecting another local branch switches that folder on the first send. The switch affects everyone using the checkout. Deck refuses to switch a dirty folder or overwrite ignored files.
  - **Worktree** requires a Git repository with a commit. Choose a local or remote-tracking starting branch, or the current detached commit. Sending creates a detached checkout, preserving the project’s relative subdirectory. **Include uncommitted changes** is checked by default for the current branch when it has edits. Deck copies staged, unstaged and non-ignored untracked files and leaves the original checkout intact.
- `/worktree` opens the Codex CLI **Worktrees** menu. Use the arrow keys and Enter, press 1–3, or click a choice. Escape goes back. Creation requires an idle primary conversation with no queued input, active agents or background terminals. These commands create a detached checkout at `HEAD` immediately and leave local edits behind.
  - **Continue current conversation** forks the saved history into the checkout. **Start new conversation** starts fresh. On a blank draft both choices open a fresh conversation.
  - **Browse worktrees** searches the repository’s managed checkouts without creating a thread. Resume an available owner, copy the working directory, or confirm deletion. Deleting a checkout keeps thread history. Deck refuses to delete the current checkout or one containing local edits or ignored files.
  - Managed checkouts live on the Deck host under `desktop.git-worktree-root` or `$CODEX_HOME/worktrees/<4 hex>/<repository>`. Each worktree’s Git directory records its owner in `codex-thread.json`. Creation and removal refresh connected browsers. Workflow task checkouts under `.codex-deck/worktrees` remain separate.
- `/voice` starts or stops a realtime voice conversation for the bound conversation (`/voice stop`, `/voice mute`, `/voice settings`). The browser creates a WebRTC offer with its microphone and the `oai-events` data channel; Deck relays only the SDP offer/answer through `thread/realtime/start` and `thread/realtime/sdp`, so media flows directly between the browser and the realtime service in both local and encrypted remote mode. A voice panel above the composer mirrors the TUI voice strip: a mic marker (red dot while the microphone is live, hollow ring while muted, spinner while connecting), one headline state (Requesting microphone, Connecting, Listening, Hearing you, Codex is speaking, Thinking, Working on it, Muted, Ending call) with the call timer and voice, and the voice impulse: rolling `mic` (cyan) and `codex` (magenta) amplitude bars sampled every 100 ms with the TUI's calibration (peaks below 512 of 32768 are silence, 8192 is full scale; Codex counts as speaking for 500 ms after its last audible sample). Reduced motion hides the bars, as in the TUI. **Mute** (F9 like the TUI, or Alt/⌥+M) and **End** are fixed-position 40 px controls; while muted, talking shows "You're muted". Tapping the headline shows or hides the captions (remembered per browser): your speech as a bubble and Codex's replies as plain text, like the conversation; the list follows new lines only while scrolled to the bottom (**Latest** jumps back). A **Turn on sound** banner appears when mobile autoplay rules block audio. Spoken requests that Codex works on appear in the conversation as the spoken text. Only the page that started voice owns the media (one call per page, kept across conversation switches, heartbeat-monitored); other conversations on that page show a one-line strip with **Open**, mute and end, and other pages show the call's captions with **End for everyone**, matching upstream thread-level stop. Problems appear as a notice with a title and the fix, plus **Try again** when retrying can help and **Choose microphone** for missing or busy microphones: insecure origins (plain HTTP from another machine), denied or missing microphones, unsupported browsers, side conversations, parent-controlled sub-agents, and app-servers without realtime support. Ending a call yourself shows no notice; calls that fail or are ended from another device explain why. `/voice settings` lists `thread/realtime/listVoices`, saves the voice to `realtime.voice` in Codex config (overrides are reported), and remembers the microphone per browser.
- On conversations with saved voice events, a collapsed **Voice history** line (hidden while a call is live) opens the transcript in the same caption style, with time dividers and notes for speech that started or steered a turn or was saved when voice ended. **Load more** reads the next page of the same snapshot. When the Codex version cannot save voice history, it keeps the last call's captions instead. Saved events match live transcript entries by realtime session and event ID. History reads work after reopening the conversation or restarting Deck and do not acquire the microphone.
- Completed assistant messages retain Codex’s display decision, recorded start and completion times, and content token count when supplied. The hover details show the recorded times and count. Deck replaces hidden or blocked answers with a notice, including when moderation arrives after streaming. Copy, search, translation, and transcript export use the resulting display decision. Unrecognized display instructions keep the answer restricted.
- Voice button: the Codex session composer has a **voice** button (waveform icon). One click runs `/voice`, exactly like typing it: it starts a realtime voice conversation for every conversation model, as in the CLI (realtime voice uses its own realtime model), or stops the call running on this page. It spins while connecting, turns red while this conversation's call is live, and shows a red dot (labelled "End voice in the other conversation") when the page's call belongs to another conversation.
- Audio attachments: when `model/list` reports `audio` in the selected model's `inputModalities`, the composer also shows an **Attach audio** button (file-audio icon) offering **Attach audio file** (wav, mp3, m4a, webm, ogg; up to 20 MB) and **Record a clip** (MediaRecorder). Audio is sent as `{ type: "audio", url: "data:audio/…" }` user input and rendered with an inline player in the transcript. For models without audio input the button is hidden; audio already attached shows a notice that it will not be sent. Recording needs a secure context, like voice.
- Shared read receipts: when the connected Codex app-server exposes durable read state (`thread/list.readStates`, `thread/readState/update`), session-list status dots use it instead of Deck's browser-local "unreviewed" marker, so read/unread is shared with every Deck tab, device, and other Codex clients. Viewing a session while the page is visible marks the revision actually shown as read; hovering a row (always visible on touch screens) reveals **Mark as unread** / **Mark as read**. Revision conflicts accept the newer server state and are never retried automatically (a fresh selection is required). Changes broadcast through `native_state_changed` (`readState`) and refresh on session-list changes and page visibility. Older app-servers keep the browser-local marker.
- `/remote-control` opens **Codex remote control**, the upstream app-server's own device pairing (`remoteControl/*`). It is separate from Codex Deck remote access (Deck's remote server login and encrypted relay) and is labelled as such. The dialog shows connection status, server name, environment, and installation IDs; enables or disables remote control (optionally only until the app-server restarts); starts pairing and shows the manual pairing code with an expiry countdown while polling claim status (codes travel only in request bodies); and lists paired devices with last-seen times. Disabling and revoking a device each require an in-dialog confirmation. `remoteControl/status/changed`, claims, and revocations refresh every connected browser. Servers without the API show an availability message.
- `/environments` opens **Execution environments** (upstream `environment/*`). It lists the built-in `local` environment plus environments registered from Deck in this app-server process, with `environment/status` (ready/pending/disconnected/unknown and error detail) and, when ready, `environment/info` shell and default directory. **Register an environment** calls `environment/add` with an ID, `ws://`/`wss://` exec-server URL, optional bearer token (forwarded once, never stored or returned), connect timeout, and required skills. With a bound conversation, **Use in this conversation…** sets a pending selection (environment + environment-native working directory) that Deck sends as `turn/start.environments` on the next turn; upstream keeps it sticky afterwards. The dialog shows the conversation's reported environments, any pending selection (clearable), and recent `thread/environment/connected|disconnected` events. Registrations, selections, and connection events broadcast to every client. Selecting environments for brand-new threads (`thread/start.environments`) is not exposed yet; Deck's local mode and Deck remote transport are unchanged.
- `/projects` opens **Projects and sections**, Codex's own named projects (`project/list|create|import|update|move|delete`) and thread sections (`threadSection/list|create|update|delete`). With a bound conversation, **This conversation** assigns it to a project (`thread/metadata/update.projectId`) or section (`thread/section/move`). Projects can be created from absolute root paths on the Codex host (prefilled with the conversation's directory), optionally importing that directory's recent conversations (`project/import`); renamed; reordered with Up/Down; and deleted. Sections can be created, renamed, and deleted. Deletes need an in-dialog confirmation, and create retries reuse their idempotency key. Session-list rows show a "Project · Section" badge next to the directory name; Deck's directory grouping and project selector are unchanged. Projects appear in Codex’s saved order. Deck looks up assignments for visible session rows even when they fall outside the recent-thread window. `project/changed`, `thread/project/updated`, and `thread/section/changed` refresh every connected browser.
- Message history menu (fork icon in a message's hover toolbar; always visible on touch layouts) on messages with a known turn ID: **Fork from here** forks through that turn (`thread/fork` `lastTurnId`) and **Fork before this turn** (opening prompts only) forks without it (`beforeTurnId`). Deck opens the new fork on success. The menu is hidden for legacy histories without turn IDs, and forking through a running turn is disabled.
- **Rewind to here** (same menu, a turn's opening prompt only) asks for confirmation, then calls `thread/revert` before that turn: the turn and every later turn leave the conversation history and the prompt returns to the composer for editing, as in the CLI's Esc-Esc backtrack. The dialog states that workspace files are not reverted. It is disabled while a turn runs and rejected for side conversations and non-paginated histories. Rewinds from any client (including `thread/reverted` from other Codex clients) refresh the rollout index and reset every connected conversation view.
- `/attachments` opens the bound conversation's durable resource references (`thread/attachment/list|add|remove`), stored separately from history. It lists each attachment's type (pull request, worktree, or raw type), link or path, identity key, and creation time, with **Remove** (forgets only the reference). **Attach a pull request** takes a PR URL and stores the canonical identity `["host","owner","repo",number]` with `{url}`; **Custom resource reference** accepts a type, identity key, and JSON payload. Re-adding an existing identity reports it as already attached. `thread/attachment/updated` and Deck's own changes refresh every client; forks copy attachments present at fork time (upstream behavior), so a fork's dialog lists them independently.

### Deck plugins

- **plugins** in the sidebar and /plugins open the same floating window. It lists Codex marketplace plugins and Codex Deck plugins together, with a system badge on each item. **Import plugin folder** installs a Codex Deck plugin package into the selected Codex home after its files are reviewed; plugin details enable, disable, restart, show logs and source, and uninstall packages. Codex Deck plugins are trusted code that runs inside Codex Deck and in the page. [Plugin guide](DECK_PLUGINS.md)
- Install, enable, disable, replace, and uninstall changes refresh open plugin windows through the plugin event stream.

### Workflow composer send/init

- Each workflow keeps its own text draft in this browser. Switching workflows or reloading restores it. A successful send or initialization clears the submitted draft. Reattach images and audio after switching or reloading.
- Focus the composer and click the AI icon above the text cursor to revise the draft in a separate assistant conversation. **Include current text** is on by default. The assistant updates the draft only if it is unchanged, then closes automatically. Reopen it to **Undo** the edit while the generated text is intact. You choose when to **Init** or **Send**.
- Save a layout in **Settings → Workspaces** to reopen the workflow with its project, list settings and panes.
- Use **Settings → Notifications** to receive an alert when a workflow finishes or fails. Select the alert to open that workflow. The Workflow notifications built-in sends these alerts, so it needs the Notifications and Workflow built-ins turned on.
- UI location: bottom composer in the main Workflow viewport
- When the workflow already has `workflow.boundSession`:
  - Primary button: `Send`
  - Behavior: send the current composer contents to the bound session in place and keep the app in the Workflow viewport
  - Slash commands: same visible slash-command list and same command behavior as the Codex session composer
- When the workflow does not yet have `workflow.boundSession`:
  - Primary button: `Init`
  - Behavior: same skill-check / optional install-prompt / session creation / bootstrap / bind flow as `Chat in session`, but the app stays in the Workflow viewport instead of switching to Codex mode
  - Draft handoff: if the composer has text and/or image attachments, `Init` sends them in the first bootstrap turn by appending a handoff hint plus a `User first request` block (and includes attached images in that same first turn)
  - Slash commands: hidden until a bound session exists; `/...` is treated as normal draft text
- No `codex-deck-flow` script command is invoked directly by the UI button; it reuses the same Codex bootstrap prompt and workflow binding flow described above

### Workflow

- UI button: `Workflow`
- Location: Codex message viewport, under the session header at the top-left
- Behavior: if the selected session matches one or more workflows by `workflow.boundSession`, show the button and switch the app to the first matching workflow when clicked
- No `codex-deck-flow` script command is invoked

### Scheduler log

- UI button: `Scheduler log`
- Behavior: load the scheduler log through the app's active browser transport (local or remote)
- No `codex-deck-flow` script command is invoked

### Daemon log

- UI button: `Daemon log`
- Behavior: load the daemon log through the app's active browser transport (local or remote)
- No `codex-deck-flow` script command is invoked

### Right pane toggle

- UI button: right-edge toggle in the main Workflow viewport header
- Behavior: expands or collapses the shared right pane for the selected workflow project
- No `codex-deck-flow` script command is invoked

The right pane's Start view offers Files, Git, Tasks, Skills, and Hooks. Skills and
Hooks use the same compact dock styling in light and dark themes, with searchable
lists, status filters, and full-width details. Back returns to the previous search
and filter; Escape also returns from details. Skills can be enabled or disabled,
and Hooks supports enable/disable, individual trust review, and Trust all. Managed
hooks remain always on. Split panes load configuration independently and keep the
other pane's configuration available when switching tabs. Workflow project targets
use the selected project's configuration even without a bound session.

Choosing Default speed in workflow chat explicitly restores the current configured
or catalog default, including after a different tier was used for an earlier turn.

The Hooks pane offers separate Configuration and Executions views for session
targets. Executions shows recent execution status and output.
These runs are retained by the current Deck process (up to 100 per thread), shared
across browsers, and refreshed after reconnecting. Workflow project targets retain
their hook configuration view; execution belongs to each task's session.

For session targets, Terminal flow includes the upstream active background-command
list above saved terminal history. Commands can be stopped individually or all at
once. The active list refreshes while visible and after reconnects; older Codex
versions can still display saved history when the listing API is unavailable.
Workflow project targets do not mount thread runtime panels or poll thread-only
APIs. Select a task's session to inspect its running commands and hook executions.
