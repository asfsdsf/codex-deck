# Agents over ACP

The Agents built-in (`codex-deck.agents`, `builtin-plugins/agents/`) runs
coding agents other than Codex (Claude Code, Gemini CLI, Antigravity CLI,
OpenCode, Kimi Code and others) through the
[Agent Client Protocol](https://agentclientprotocol.com). Codex is not one of
them: Codex homes keep using Codex Deck's own app-server integration. For the
user the two look the same; only what answers underneath differs.

It is an optional built-in: turning it off (Plugins) removes every agent home
from the home picker and the settings.

## Agent homes

Nothing is listed until the user adds an agent home, as a Codex home is
added: Settings › Codex homes › Agent homes › Add agent home
(`agent-settings.tsx`), or "Add agent home" in the home picker. An agent home
has an ID, a label, a type and, where the type allows, a directory:

- **Built-in types** come from `catalog.ts`, the launch table (as in
  AionUi): the command that starts each agent as an ACP server on stdio, for
  example `opencode acp`, `gemini --acp`, `agy acp`, `kimi acp`, `dsh --profile acp`, and Claude
  Code through `npx -y @agentclientprotocol/claude-agent-acp`. Codex is not
  one of them.
- **Custom** takes any command that speaks ACP, its arguments, and
  optionally the variable that selects its home.

Every agent home may set how long its process may sit unused before Codex
Deck stops it: Settings › Current agent home › General, while that home is
selected (`AgentIdleSettings`). It is saved as `idleMinutes` (whole minutes,
0 to 10080); 0 keeps the process running, and a home without it uses ten
minutes.

Every agent home chooses its proxy: Settings › Current agent home › Proxy
(`AgentProxySettings`). **Main settings** (the default, saved as no
`proxyMode`) starts the agent with Main settings' `HTTP_PROXY`, `HTTPS_PROXY`
and `NO_PROXY` values, read when the agent starts (none when they are empty,
leaving Codex Deck's own environment; Main's "No proxy for the main home"
does not apply). **Custom** (`proxyMode: "custom"`, `proxyUrl`) sets
`HTTP_PROXY` and `HTTPS_PROXY` to its URL; **No proxy** (`proxyMode: "off"`)
removes `HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY`. The proxy variables are
part of the launch fingerprint (`agentProxyEnvironment` in
`builtin-plugins/agents/runtime.ts`), so a change restarts the agent once no
turn runs: saving the home calls `settingsChanged()`, and so does saving a
change to Main settings' proxy (create-server notifies the built-in through
`mainProxy.subscribe`); a hand edit applies at the next start.

Every agent home may add environment variables: Settings › Current agent
home › Environment, while that home is selected (`AgentEnvironmentSettings`).
A proxy variable set there, in either case, wins over the Proxy choice.
Commands are looked up on
PATH plus the usual install folders (`~/.local/bin`, `/opt/homebrew/bin`,
...).

Each agent home is saved in `<main home>/codex-deck/agents/<id>/agent.json`
(mode 0600, with its `position` in the list), written under
`codex-deck/agents.lock` (`builtin-plugins/agents/home-store.ts`). Earlier
versions kept the list in the Agents built-in's storage key `settings`; it
moves to these files on first start.

The directory is where the agent keeps its settings, sign-ins and sessions.
A type has one only when the agent has its own variable for it:

| Type             | Home variable       | Default home      |
| ---------------- | ------------------- | ----------------- |
| Claude Code      | `CLAUDE_CONFIG_DIR` | `~/.claude`       |
| Gemini CLI       | `GEMINI_CLI_HOME`   | `~` (`~/.gemini`) |
| Antigravity      | `GEMINI_HOME`       | `~/.gemini`       |
| Kimi Code        | `KIMI_CODE_HOME`    | `~/.kimi-code`    |
| DeepSeek harness | `DSH_HOME`          | `~/.dsh`          |

An explicit directory takes precedence over the home variable in
**Current agent home › Environment**, then the variable inherited by the
Deck process, then the catalog default. The folder picker expands a leading
`~/`. Use absolute paths in environment variables since Deck passes those
values to the command verbatim. Agents without a directory field may still
read agent-specific variables. Deck rejects attempts to set `HOME`,
`USERPROFILE`, `HOMEDRIVE` or `HOMEPATH` for an agent.

## Preview and edit agent defaults

The [Agent config built-in](../builtin-plugins/agent-config/README.md)
(`codex-deck.agent-config`) ships enabled with Deck. Open **New session** in an agent home to
see the model and reasoning effort available before `session/new`. The
pickers use the normal composer toolbar below the message input. Each native
adapter resolves its own config structure and effort settings. DeepSeek's
ACP launch selection takes precedence over its interactive default model. The
preview reads the selected home’s native settings and recognized launch
variables. A running process can also supply choices from its last new
session. The agent chooses any unknown defaults. A project, policy or
cached process can change the values it actually starts with.

Pick an override for this draft or leave both fields alone. Deck checks
explicit choices against the new session before sending the first prompt.
If the agent rejects a choice, the composer retains the message for retry
in that session.

**Edit defaults** opens **Settings › Current agent home › Agent config**.
Check the absolute path before saving. Only the selected native file is
edited. Any other process using the same file may see the change, and some
agents only read it on restart. A changed home or file requires reloading
the editor. See [file selection and custom mappings](../builtin-plugins/agent-config/CONFIG.md).

## Where agent homes appear

- **Home picker.** Each agent home is an entry next to Codex homes and chat
  providers (`agent:<id>`, badge "Agent"). The server adds them to
  `GET /api/codex-homes` while the built-in runs in the main home
  (`agents: true` in the response).
- **Workspace.** Choosing one shows `AgentWorkspace`
  (`builtin-plugins/agents/workspace.tsx`), the Codex session UI with an
  agent behind it: the Codex session list with its New popover, the same
  main-pane header, error and notice bars, the conversation (`SessionView`
  with `suppliedMessages` and `suppliedApprovalRequests`, so approval cards
  and queued messages show where Codex shows them), the running line while
  a turn runs (`turnActive`: the running step, or "Working" under an
  important message), and the composer with its message history
  (Up/Down) and Codex's toolbar (`composer-toolbar.tsx`: Plan, model,
  reasoning effort, the agent's modes in the permissions slot, context meter,
  compact "Show controls" layout on narrow screens). Hover settings come from `/api/codex-deck/hover-settings/stream`.
  The tab title, the settle chime and Escape on dialogs work as in Codex.
- **Main home services.** A chat provider or an agent has no Codex home of
  its own, so the page's API calls from such an origin carry no
  `codexHome` (`addCodexHomeToApiUrl`): translation, plugins and the
  session routes are the main home's.
- **Session list.** Rows use the agent's own session ID (what "Copy session
  ID" copies and the agent's CLI resumes). The page long-polls
  `watchSessions`, so sessions running, waiting for approval ("Approval"
  badge) or started in another page update live; a turn that ends while
  another session is shown leaves Codex's unread dot (kept in the
  browser's storage; "Mark as read/unread" sets it). Pins, the project
  filter and the copy actions work as in Codex; the copy helper
  (`web/clipboard.ts`) falls back to a hidden textarea where the Clipboard
  API is missing or refuses. Rename, archive and delete are not offered:
  ACP has no such calls. A full `session/list` runs again when the page returns after a
  while away. The list loads every page of `session/list` on its own (up
  to 20), as Codex lists every session; agents that give no times keep
  their own order (`listOrder`). An [addition](#agent-additions) may give
  the titles and times an agent's list leaves out (`describeSessions`; the
  DeepSeek harness addition reads them from dsh's cache). A session still
  untitled is named by its first message once it is open, as Codex names a
  thread (kept in memory; an agent that cannot replay a session leaves it
  untitled until a message is sent, unless an addition reads its history).
- **Plugins.** Agent homes use the main Codex home's plugins that serve
  agent homes (manifest `homes` includes `agent`, and the user did not turn
  it off in the Plugins window's "Works in" card). Their panes, commands and
  slots get `DeckContext.homeKind: "agent"`, `origin: "agent:<id>"` and the
  session key as `threadId`; the core [`bridge`](DECK_PLUGINS.md#bridge)
  reads the open session's messages and turns, and Agents publishes each turn
  end (`codex-deck.agents/turn-ended`, relayed as `bridge/turn-ended`).
  Session rows show the plugin's switches, and the open session shows
  status tips and actions. Any plugin can open an agent session from any home:
  `ctx.navigate.session("<agent home>/<session>", { homeId: "agent:<id>", cwd })`
  switches to that agent home, whose workspace opens the session in place of
  its newest one (SpriteCubby does this for office agents whose sessions an
  agent home keeps; it reads the homes' types and folders through the
  server-only `homes()`).
- **Auto recovery.** Version 2.5.0 adds agent homes. In the main Codex home,
  check that **Plugins › Auto recovery › Works in › Agent homes** is on.
  Agent homes share the judge and retry schedule in **Settings › Auto recovery**.
  In the agent home, turn on **Auto recovery** in the session row's **…** menu.
  Each switch applies only to that session in that home. **Cancel retry**
  stops the current retry sequence and leaves the switch on for future failures.
  The main runner uses [guarded submissions](DECK_PLUGINS.md#guarded-submissions)
  to continue a confirmed failed prompt in the same open agent session.
  Replayed errors cannot trigger recovery. A judge's `/compact` decision stops
  recovery because agent sessions do not support guarded compaction.
- **Left pane.** Plugin views that serve agent homes (Screen, SpriteCubby)
  join the list switcher; Terminal and Workflow belong to a Codex home.
- **Right pane.** The Files, Git and Changes panes serve the open session,
  with other plugins that serve agent homes (Outline). The shell targets them at the session key
  (`<home>/<session>`), and the server resolves it through
  `addSessionProjectResolver` (`api/server/route-helpers.ts`) to the folder
  the Agents runtime knows (`sessionCwd`), so the session file, diff, file
  search and Git routes work unchanged; file links in the conversation open
  in Files. Git's Session tab shows the last turn's edits from the agent's
  transcript (`addSessionConversationResolver`, `sessionMessages`). Changes
  lists each turn's patches from the bridge's tool calls (agents report
  edits as diffs, shown as `apply_patch`). Hooks, Skills, Process and Tasks
  read Codex's own threads or settings and stay Codex-only.
- **Composer.** `@` mentions search the session's folder (or the chosen
  project folder on the blank new-session canvas); Codex's `$skill`
  picker is left out (`skillSelector={false}`, agents list skills as
  commands) and images are offered only to agents that take them
  (`imageInput`). Clicking **New**, the collapsed rail `+`, **New session
  here**, or `/new` opens the blank new-session canvas (`NewSessionCanvas`)
  to pick a project, local branch, or Git worktree. The checkout and ACP
  session are created on first send. Plugins can contribute controls to
  the [`agent.draft` slot](DECK_PLUGINS.md) until `session/new` returns
  the agent's own controls. Managed worktrees
  live per agent home under `<main home>/codex-deck/agents/<id>/worktrees`
  with `agent-session.json` owner records. The slash palette lists the
  agent's commands and skills (`available_commands_update`, given a leading
  "/" so typing filters them), then Codex's page commands the agent has no
  command for: `/model`, `/plan [prompt]`, `/collab`, `/status`,
  `/worktree` (Start new conversation and Browse worktrees; ACP has no
  `session/fork`), `/new`, `/pwd` and `/copy`, and the plugin command
  `/diff` (opens Git).
  Agent pickers list only the agent's choices (`choicesOnly`).

## Parity with a Codex home

What a Codex home offers and how an agent home matches it. "Same" means
Codex's own component or code path; "Not offered" lists what needs Codex
itself (an app-server thread, Codex settings) or a call ACP does not have.

| Area                                               | Codex home                                                                                                                                                | Agent home                                                                                                                                                                                                                 |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session list                                       | Search, view options (group, sort, filters, density), project groups, pins, project filter, New popover, rail New button, hover card                      | Same                                                                                                                                                                                                                       |
| Row state                                          | Running, waiting for approval, unread                                                                                                                     | Same (`watchSessions`; unread kept in the browser)                                                                                                                                                                         |
| Session menu                                       | Pin, rename, mark read/unread, copy session ID, copy project path, archive, delete                                                                        | Same except rename, archive and delete (no ACP calls)                                                                                                                                                                      |
| Project menu                                       | New session here, copy project path, show only this project                                                                                               | Same                                                                                                                                                                                                                       |
| Deep search of message text                        | Yes                                                                                                                                                       | Not offered (agents have no search call)                                                                                                                                                                                   |
| Left-pane views (Terminal, Workflow, plugin views) | Yes                                                                                                                                                       | Plugin views that serve agent homes (Screen, SpriteCubby), as for chat providers; Terminal and Workflow belong to a Codex home                                                                                             |
| Header                                             | Title, project chip (copy path), time, Text Mode, search, theme, Copy ID, right pane                                                                      | Same                                                                                                                                                                                                                       |
| Conversation                                       | Message blocks, tool cards, plans, approvals in place, queued and steered messages, translate, copy, hover details, navigator, pager, file links to Files | Same                                                                                                                                                                                                                       |
| Running line, tab title, settle chime              | Yes                                                                                                                                                       | Same                                                                                                                                                                                                                       |
| Composer                                           | History (Up/Down), slash palette, `@` files, images, translate, Steer / Queue / Interrupt & send, Stop                                                    | Same; images only for agents that take them; `$skill` picker left out (agents list skills as commands); voice input not offered (Codex audio)                                                                              |
| Toolbar                                            | Plan, model, reasoning effort, permissions (custom values allowed), context meter, compact layout                                                         | Same, with the agent's permission option or modes (plus Full Access approved by Codex Deck when it has none) in the permissions slot, choices only; meter once the agent reports usage                                     |
| Page slash commands                                | `/model`, `/plan`, `/collab`, `/status`, `/worktree`, `/new`, `/pwd`, `/copy`, `/diff` and Codex-only ones                                                | The listed ones (with `/worktree` offering new + browse, no fork), unless the agent has a command of that name                                                                                                             |
| Right pane                                         | Files, Git (with Session tab), Hooks, Skills, Process, Tasks, Changes                                                                                     | Files, Git (with Session tab), Changes and plugins that serve agent homes (Outline); the others read Codex's threads or settings                                                                                           |
| Settings                                           | Main settings and Current home settings                                                                                                                   | Main settings (agent homes: type, folder) and Current agent home (idle stop, environment)                                                                                                                                  |
| Remote mode                                        | Yes                                                                                                                                                       | Same: tried with the standalone remote server (PGlite) and a CLI connected to it (sessions, Steer, Git pane, translation, idle long polls); plugin service calls name their wait (`waitMs`) so the relay allows long polls |

## Sessions and history

The built-in stores no session history. Settings are the only thing it
writes (`<main home>/codex-deck/global/plugin-data/codex-deck.agents/`).

- The session list is the agent's `session/list`, paged with its cursor. An
  agent without it lists only the sessions open in this process, and the
  list offers opening a session by its ID.
- Opening a session calls `session/load`, which replays its history as
  `session/update`s, or `session/resume` (no replay). After a resume, an
  [agent addition](#agent-additions) for the home's type may read the
  history from the agent's own files; without one (or when it fails) the
  conversation says earlier messages are missing, with the addition's
  reason. ACP replays carry no original times, so replayed messages show
  when they were replayed; an addition's history keeps the times it gives.
- `transcript.ts` turns updates into Codex messages: text and thoughts
  stream into one message each; a tool call is one message holding its
  `tool_use` and `tool_result`, named for Codex's renderers (`bash`, `read`,
  `grep`, `apply_patch` from ACP diffs, `update_plan` from plans). Messages
  carry `sequence`, `messageNumber` and `revision`, so browsers fetch only
  what changed.
- A page loads a session as it loads a Codex session: opening it (or any
  view that starts over) sends only the newest messages, from the start of
  the last conversation page and at most 128 KB, with `historyStart` (the
  first one's `sequence`) and `totalMessages` for the pager. The page then
  asks `history` for earlier windows (at most 500 messages or 512 KB each)
  in the background until it reaches the first message. The agent itself
  still replays the whole session to Codex Deck on `session/load`; ACP has
  no partial load.

## Agent additions

Agents 1.1.0 provides a server-only `withConfigHome(agentId, work)` method
for plugins that read or edit native settings. Use the bare home ID for
`agentId`. The callback receives an async `read()` function under the same
`agents.lock` used by home moves and removals. Each call returns fresh
launch metadata (`AgentConfigHome` in `builtin-plugins/agents/types.ts`),
including `homePath`, `homeEnv`, `env(name)`, `userHome`, `revision` and
the last new session’s initial model and effort choices in a matching
live process. Reading never starts ACP. A null `homePath` means there is no
verified absolute home variable or catalog default. Check the relevant
agent’s path rules and re-read before writing. Keep the callback short,
keep environment data on the server, and request confirmation outside
the lock. Clients can refresh on `codex-deck.agents/settings-changed`.

ACP leaves gaps some agents never fill, and the plugins that know such an
agent fill them. The Agents built-in is the base; an **addition** is what
another plugin adds for some agent types (`builtin-plugins/agents/extensions.ts`).
A plugin injects `codex-deck.agents` and calls its server-only `extend`:

```ts
// definition: { inject: ["codex-deck.agents"], apply(ctx) { ... } }
ctx.use("codex-deck.agents").extend(
  {
    name: "My agent addition",
    agentTypes: ["dsh"], // catalog ids, or "custom"
    async loadHistory(request, { signal }) {
      // request: agentId, agentType, sessionId, cwd, homePath, homeEnv
      return {
        entries: [
          { update, at },
          { turnEnd: "cancelled", at },
        ],
        note: null,
      };
    },
    async describeSessions(request, { signal }) {
      // request: agentId, agentType, homePath, homeEnv, sessions (a list page)
      return { [sessionId]: { title, updatedAt } };
    },
    async describeSession(request, { signal }) {
      // request: agentId, agentType, sessionId, cwd, homePath, homeEnv
      return { configOptions: [...], autoApprove: true };
    },
    labelChoices(option, context) {
      // option: a select option as the agent sent it, groups kept
      // context: agentId, agentType, sessionId, cwd
      return { [value]: { name: "New name", description: "Shown below" } };
    },
  },
  { signal: ctx.signal }, // removed when the plugin stops
);
```

- `extend` returns a function that removes the addition; passing the
  plugin's `ctx.signal` removes it when the plugin stops. The service is
  bound to its caller, so logs name the plugin. When Agents restarts, the
  host restarts the plugins that inject it, and they register again.
- A built-in addition names `codex-deck.agents` in `dependsOn`; a package
  names the Agents UUID (`71b7a99a-117e-4446-9a2a-6454eb4b6826`) in
  `plugin.json` `dependencies` and injects the service the same way. Make
  it global (`scope`) so it registers in every home's host, as Agents runs
  in each.
- **`loadHistory`** is asked when a session of its type is opened from an
  agent that offers `session/resume` and no `session/load`, once the agent
  has resumed it (so its files are current) and before the session is shown.
  It answers entries in order: an ACP `session/update` (what `session/load`
  would replay, rendered by `transcript.ts` as live ones are), a turn end
  (`turnEnd`, an ACP stop reason: `cancelled` leaves "The turn was
  stopped."), or a red card (`notice`). Each may carry `at` (epoch ms or ISO
  text), the time the message shows. `note` appears above the conversation.
  Null means it has nothing for that session; a throw or a run longer than
  the open timeout leaves the reason in the note and the session opens
  without history. The first addition for the type with the hook is used.
- `homePath` is the agent's home folder: the home's directory, else its
  variable as the agent starts with it (Environment included), else the
  type's default home.
- **`describeSessions`** gives the titles and times a page of the agent's
  `session/list` leaves out, by session id (`updatedAt` as epoch ms or ISO
  text). It is asked for every page, with the page's sessions as the agent
  listed them, before the page is shown, so it must be quick: read what the
  agent already keeps and never open sessions. What the agent sent wins; a
  live session's title wins over both. A throw or a run longer than 3 s is
  logged and the page is shown as the agent listed it. Null passes the page
  to the next addition. A session opened from the list keeps the title it
  gave.
- **`describeSession`** gives per-session details the agent omits from
  `session/new` and `session/resume` (`configOptions` and/or initial
  `autoApprove`), asked right after the session is created or resumed and
  before it is shown. Supplement `configOptions` are display-only, survive
  later `config_option_update` notifications from the agent, and yield if
  the agent itself advertises the same option id (or, for a `permissions`
  option, any permission option or mode). A throw or a run longer than 3 s
  is logged and passed to the next addition. Null passes the session to the
  next addition.
- **`labelChoices`** names the choices of a session's select options (model,
  mode, reasoning effort, ...) where the agent's own names do not tell them
  apart: Codex Deck's pickers list an option's choices without the groups
  ACP lets an agent sort them into. It is asked at once (a promise is
  refused) with a copy of each select option the agent sends, groups kept,
  and answers names by choice value: `name`, and `description` (null removes
  the agent's). Choices it leaves out keep the agent's names, and the values
  Codex Deck sends back never change. Null, or a throw (logged), passes the
  option to the next addition for the type. The answer is kept until the
  agent sends the option again or an addition comes or goes, not asked for
  every view.

### DeepSeek harness addition

`codex-deck.dsh-addition` (`builtin-plugins/dsh-addition/`, global, on by
default, needs Agents) gives DeepSeek harness homes their history; dsh's
ACP profile resumes sessions without sending it. `history.ts` reads dsh's
own log, `<home>/sessions/<project key>/<session id>/session.v4.jsonl.zstd`
(the folder names as dsh's `projectKey` and `encodeSegment` make them,
else found under any project's folder; plain `.jsonl` when dsh compresses
nothing), streaming it through Node's zstd (Node 22.15 or later, else the
`zstd` command) without the session's lock, as dsh's own readers do. It
turns events into what dsh's ACP bridge sends live (`@deepseek-ai/dsh-acp`,
`updates.ts`), with the times dsh logged:

- `user/message` whose source is the user (not the context dsh injects as
  user messages: instructions, times, skills, goals, compaction
  checkpoints), with images from `<home>/attachments/v1/objects/` (up to
  8 MB each) and files by name;
- `assistant/message`: thinking and text; `tool/call` and its first
  `tool/result` (a call a turn never answered fails with it);
- `turn/end`: aborted or interrupted turns leave "The turn was stopped.",
  failed ones an Error card, `max-tokens` its notice; `session/title`
  names the session.

Events whose `surfaceOp` replaces earlier ones (compaction and pruning
restating them for the model) are skipped. Forked sessions show their
inherited history, which dsh copies into the child's file; subagents keep
their own files. A last frame still being written is left out, with a
note. A session dsh keeps only in an older format (v0 or v3, upgraded the
next time dsh writes to it) opens without history and says so.

`sessions.ts` gives dsh's session list its titles and times. dsh's
`session/list` sends only ids and folders; dsh's own list
(`@deepseek-ai/dsh-api-session-controller`, `list.ts`) reads a session that
is not open from its projection cache instead of its log, and so does this:
`<home>/storages/session_projcache/sessions/<id>.json`
(`@deepseek-ai/dsh-session-projection-cache`, record versions 3 to 7),
rewritten at each turn's end. Its `title` row is the title and its
`sessionListMetadata.lastPromptAt` the user's last message; the time is the
later of that and the record's `createdAt`, as dsh lists it. As dsh does, a
record written for another folder is another session's and is not used;
then, and without a record, the time is the log file's last change and the
session stays untitled (as it does for sessions with no prompt yet).
Records are kept parsed in memory by file and read again only when they
change, so a list page costs a `stat` per session (about 40 ms the first
time for 181 sessions, 2 ms after).

`models.ts` names dsh's models. dsh's ACP bridge offers every provider of
its profile in one Model option, a group per provider (named with its
display name) and each value the JSON of `[provider, model]`
(`model-control.ts`). Without the groups, a model several providers serve
(`deepseek-v4.1-flash` from pxy, zky and jimizhou) would read the same in
the picker, so those choices are named with their provider after the name,
`deepseek-v4.1-flash (pxy)`, in the list and in the closed picker. A name
only one provider uses stays as dsh sends it; the provider still matches a
search, as it is part of the value.

`permissions.ts` surfaces each dsh session's effective permission preset.
dsh's ACP bridge omits modes and permissions from `session/new` and
`session/resume`, even though `@deepseek-ai/dsh-permission-presets` writes
`permission/preset`, `sandbox/mode`, and `approval/policy` into the session
log before `session/new` returns and checkpoints them into
`session_projcache`. `describeSession` reads fresh `session_projcache`,
else the session log (`session.v4.jsonl(.zstd)`), else
`<home>/profiles/acp/cordis.patch.yml`. When the session runs with
`approval: "never"` (for example `danger-full-access`), it exposes a
display-only `permissions` option ("Full Access", "Workspace Write", or
"Read Only") and sets `autoApprove: true` for `danger-full-access`; when
the session uses `approval: "ask"`, it leaves Codex Deck's interactive
"Ask for approval" / "Full Access" toggle in place.

## Runtime

`runtime.ts` runs one agent process per agent home in the main home's
Codex Deck process, whatever Codex home a page shows; browsers call the
service on the main home (`codexHome=main`). The process starts on first use
(`initialize`; Codex Deck offers no file-system or terminal methods, so
agents use their own tools), serves every session of that home, and stops
when it has been idle for its home's `idleMinutes` (ten unless set; never at
0), never during a running turn. Any use counts, including a page's `watch`
long poll on one of its sessions. The reaper reads the setting again each
minute, so a change made in any Codex Deck process applies to a running
agent without restarting it. Settings that change how it starts restart it
once no turn runs.

- **Home activity.** The button beside the house and the dots in the picker
  show activity across homes. Gray means no sessions are open, green means
  sessions are open and idle, and a cyan spinner indicates a running turn.
  A pulsing amber dot takes priority when a permission request needs an
  answer. An amber spinner indicates startup or a session opening. Red
  indicates an unavailable home, a failed start or a failed session open.
  Click the button to see counts and errors, filter the list by activity,
  or start a stopped agent (`connect`). **Stop idle sessions** calls
  `stopIdleSessions` for that agent home after confirmation. Running turns,
  pending permissions, queued work and sessions opening stay untouched.
- **Running sessions.** Choose **Running** on the left or **Running sessions**
  on the right to see active turns across all Codex homes, agent homes and
  chat providers. Choose **All open** to include idle sessions and pending
  permissions. Use **View options** to show only **Waiting for you** or
  **Idle**, or narrow the search by source, home and project. Each pane
  keeps its own filters. Select a row to open the conversation and composer.
- **Activity updates.** `web/hooks/use-home-activity.ts` reads one snapshot
  for all homes from `GET /api/codex-homes/activity`. This reads the live
  agent sessions and `runStatus` without starting an agent or extending
  its idle timer. Local pages refresh on a shared SSE event. Remote pages
  poll every three seconds, more often during startup or a session open.
  Hidden pages pause updates and refresh when visible again.
- **Error details.** An agent's error is shown with its `data.details` when
  it has them ("Internal error: <the failed program's output>").

- **Live updates** are long polls (`watch`, at most 20 s, coalesced to one
  answer per 60 ms of streaming), the same locally and through the remote
  relay. An answer holds at most 128 KB of changed messages; its `revision`
  is the last change sent, and a page still behind gets the rest at once.
  An action's answer (a mode, a model) also starts over with the newest
  messages; pages merge it and keep their place. A session that is no
  longer open answers `{ missing: true }` and the page opens it again,
  unless it was stopped (`closeSession`): then it answers
  `{ missing: true, stopped: true }` and the page leaves it closed, with a
  note, until a message is sent to it or it is started again.
- **Session marks.** With the Session process built-in enabled, a mark left
  of each row in the list tells whether Codex Deck has the session open:
  grey no, green yes, the spinner while its turn runs (`open` from
  `listSessions` and `watchSessions`, which list only open sessions). Its
  menu starts the session (`openSession`) or stops it (`closeSession`, which
  ends a running turn and sends `session/close` when the agent has it).
  Showing a session opens it, as the agent sends its history only then.
- **Permissions** (`session/request_permission`) show as Codex approval
  cards, one button per offered option; the first answer from any page
  wins. Stopping a turn (`session/cancel`) answers open requests with
  `cancelled`.
- **Sign-in.** An agent that asks for one (`auth_required`, when listing,
  starting or opening a session) gets its own sign-in methods as buttons
  (`authenticate`); some open a browser on the computer running Codex
  Deck. The method that worked is kept with the agent home (`authMethod`,
  never a credential) and applied again each time its process starts.
- **Sending during a turn** works as in Codex. Enter steers (`steer`):
  the message goes to the agent at once, as a second `session/prompt`
  while the first runs, which the ACP v2 prompt RFD allows ("insert it
  right away or hold it"). Until the agent shows it took the message, the
  conversation shows it with Codex's "Steering" caption. The agent took it
  when another of the session's prompts ends meanwhile, or when it has not
  refused within 1.5 s; then the message enters the conversation. Agents
  differ: OpenCode adds it to the work in progress, Copilot and
  Antigravity end the current work and go on with it, and Kimi Code
  refuses ("another turn is already in progress"). A refused steer is held
  at the front of the queue and runs when the turn ends, as Codex keeps a
  message a turn cannot take. Tab and the Queue action queue the message
  (`prompt`); "Interrupt & send" queues it and sends it now. The queue
  lives in the session in the runtime (`view.queue`, with `steered` for
  steers on their way), so every page sees it; queued messages can be
  edited, moved, cancelled or sent now (`sendQueuedNow` stops the running
  turn and runs it next).
- **Modes, models and options** come from `session/new`/`session/load`
  (`modes`, the older `models`, `configOptions` with their ACP `category`).
  The toolbar maps them to Codex's controls. The `model` option (or
  `models`) uses Codex's model picker and a `thought_level` option the
  reasoning-effort picker. Choice names lose their option's name in front
  (Kimi's "Thinking Max" reads "Max"), and a closed picker shows a
  "provider default" choice with no value (DeepSeek's) as "Auto".
- **Permissions.** Where a Codex home has its permissions picker, an agent
  session has, in this order of preference: the agent's own option of the
  `permissions` category (Copilot's Manual / Assisted / Allow All, with its
  modes as a plain picker after it); else its modes, where a mode named
  "Default" reads "Ask for approval"; else (DeepSeek harness, which reports
  no modes) "Ask for approval". Unless one of its modes or permission
  choices already runs without asking (YOLO, Bypass, Allow All and the
  like), the picker also offers Full Access ("Turbo" for Antigravity, whose
  always-proceed mode ACP does not offer): after a confirmation, Codex Deck
  answers every `session/request_permission` of the session itself with the
  allow-once choice (never allow-always, so nothing becomes one of the
  agent's saved rules), and approves any request already waiting. It
  approves nothing while the agent is in plan mode. The setting lives with
  the running session (`setAutoApprove`), so every page sees it.
- **Plan mode.** The Plan pill and `/plan [prompt]` switch to the agent's
  plan mode (a mode named "plan"); leaving it goes back to the mode the
  session was in before (Auto, Accept edits, Turbo...), or the agent's
  default mode when that is unknown. `/collab` opens the permissions picker;
  both commands apply only when the agent has no command of that name. The
  other options become extra pickers after the permissions picker. These
  pickers offer only the agent's own values: an agent answers
  `session/set_mode` and `session/set_config_option` only for the ids it
  listed. A mode change the agent announces with either
  `current_mode_update` or `config_option_update` updates both places it
  may report modes.
- **Context meter.** The agent's `usage_update` (tokens used of the
  window) feeds Codex's context meter; it is hidden until an agent reports
  usage.

`acp-connection.ts` speaks newline-delimited JSON-RPC 2.0 itself (protocol
version 1, `acp-types.ts`). `tests/helpers/mock-acp-agent.mjs` is a scripted
agent for tests and manual QA; add it as a custom agent (command: node,
argument: the script, home variable `MOCK_ACP_HOME`).
