# SpriteCubby

SpriteCubby (a separate project) is a pixel-art office for coding
agents: each agent is a character at a desk, rooms are project folders, and
agents walk over to each other to talk. The **SpriteCubby** built-in
(`codex-deck.spritecubby`) runs an office from SpriteCubby's own code and shows
it in Codex Deck, next to Terminal, Codex and Workflow in the left pane.

The office's Codex agents share their sessions with the Codex pane: either
side can send, steer or stop, and you can jump from an agent to its
conversation and back. Other agents (DeepSeek harness, Antigravity, …) open
in the [agent home](ACP_AGENTS.md) that keeps their sessions, when Codex
Deck has one.

SpriteCubby is a [global](DECK_PLUGINS.md#global-plugins) built-in: one office,
with one set of settings, for every Codex home. Every home shows the same
office; a home can disable SpriteCubby for itself in the Plugins window.

- [Set it up](#set-it-up)
- [Using it](#using-it)
- [How the Codex sessions are shared](#how-the-codex-sessions-are-shared)
- [Updates](#updates)
- [Settings](#settings)
- [How it fits together](#how-it-fits-together)
- [Limits](#limits)

## Set it up

1. Choose **SpriteCubby** in the left pane.
2. Say where SpriteCubby's code is:
   - **Folder on this machine**: an existing checkout. Codex Deck runs it as
     it is and never changes its files. A checkout without `dist/` is built
     (`npm install`, `npm run build`) only when you choose **Build and
     start**, since another office may be running from that same `dist/`.
   - **Git repository**: a URL and, optionally, a branch, tag or commit.
     Codex Deck clones it into its own folder
     (`<main home>/codex-deck/global/plugin-data/codex-deck.spritecubby/files/sources/`),
     checks out the ref and builds it, again whenever the commit changes.
     [**Update**](#updates) fetches the branch again.
3. Choose **Start office**. The view shows each step and the build output
   until the office is up.

The office needs SpriteCubby with `--base-path`, `--embed-key`, and the
`embed` and `providers.override` plugin features. An older running office
shows an update-and-restart notice until it supports the browser prefix.

## Using it

- **The office** fills the center. Its own left pane starts folded inside
  Codex Deck; everything else works as it does on its own.
- **The left pane** lists the office's agents the way the Codex pane lists
  sessions, grouped by town instead of project. Each row shows the agent's
  status, provider, room and what it is doing (the question it waits on, its
  activity or its last message), with marks for queued messages, a worktree
  and a pin. An agent's labels (on an office with labels) show as coloured
  chips under it in comfortable rows, up to three; hovering shows a card with
  its folder, model, times, last message and every label. The search box
  matches labels too. **View options** group by town, room or status (or not
  at all), sort by last activity, creation, name or status, show only
  working, waiting or failed agents, one town or one label, and switch
  between compact and comfortable rows; this browser remembers them, the pins and the collapsed
  groups. Choosing an agent shows it in the office (switching towns when
  needed); its message button (and **Open session** in its menu) opens its
  session where Codex Deck has it, and its menu (… or right-click) also pins
  it and copies its session ID or folder. A town's menu shows the town in
  the office or filters to it.
- **In the office**, a selected agent whose session Codex Deck has gets a
  **Codex Deck** button above its name tag, and its settings window says so.
  Both open the session in Codex Deck.
- **In the Codex pane**, a conversation that belongs to an office agent shows
  a bar with the agent's name, town and activity, and **Show in office**.
- **From another Codex home**, the office and its agents look the same. An
  agent's session belongs to the main home (the office runs there) unless the
  agent has a Codex home of its own: opening one switches the page to the
  home its session is in.
- **A Codex home per agent.** SpriteCubby's built-in Codex home plugin adds a
  **Codex home** field for Codex agents to the template editor and the Create
  agent window. It lists Codex Deck's Codex homes (the main home is the
  office's default), or takes any folder. An agent in one of Codex Deck's
  homes runs through that home and opens there; an agent in a folder that is
  not one of Codex Deck's homes runs with the office's own `codex exec`, and
  Codex Deck cannot open its session: the office shows no **Codex Deck**
  button or shared card for it, and the left pane no message button.
- **Other agents' sessions.** The office runs other agents with their own
  CLIs, which keep their sessions in the agent's home folder under the
  agent's own session IDs. An agent home of the same agent type on the same
  folder lists those sessions under the same IDs, so an office agent of that
  provider opens there (the page switches to that agent home and opens the
  session):

  | Office provider | Agent home type  | Folder variable     |
  | --------------- | ---------------- | ------------------- |
  | `claude`        | Claude Code      | `CLAUDE_CONFIG_DIR` |
  | `antigravity`   | Antigravity CLI  | `GEMINI_HOME`       |
  | `dsh`           | DeepSeek harness | `DSH_HOME`          |
  | `kimi`          | Kimi Code        | `KIMI_CODE_HOME`    |
  | `gemini`        | Gemini CLI       | `GEMINI_CLI_HOME`   |
  | `opencode`      | OpenCode         |                     |
  | `copilot`       | GitHub Copilot   |                     |
  | `codebuddy`     | CodeBuddy        |                     |

  The office runs with Codex Deck's environment, so its agents use the
  folder that variable has there, else the agent's default; an agent home
  matches when its own folder (chosen, set in its environment, or the same
  default) is that one, symlinks resolved. A home of the provider's own type
  comes first; a custom home matches only through the same folder variable
  on the same folder. Homes whose command is missing, and agents of other
  providers (Hermes, Super Agents' DSH, Reclaude CLI, …), get no button.
  These agents keep running with the office's own providers: opening one's
  session in Codex Deck loads it in that agent home's process too, and some
  agents (DeepSeek harness, Antigravity) let one process hold a session at a
  time, so the office's next turn may wait until Codex Deck lets it go (the
  agent home stops when idle).

- `/spritecubby` opens the office.

The office keeps running while Codex Deck restarts (a daemon update, a dev
server reload): the next Codex Deck finds it and attaches again, and its
agents keep working in between. **Stop** ends it.

## How the Codex sessions are shared

Codex lets one process write a thread at a time. Codex Deck's app-server holds
that lock for every session the Codex pane has opened, so an office running
`codex exec resume` on its own would be refused there (`thread … already has
an active writer`).

With **Share Codex sessions with the Codex pane** on (the default), Codex Deck
installs the office plugin `codex-deck-bridge` (UUID
`5d7a2c4e-8f1b-4e63-9a0d-2b6c8e4f1a37`, which office plugins can name as a
dependency) into the office's data folder.
It replaces the office's Codex provider while it runs
(`ctx.providers.override("codex", …)`), so the office's Codex turns go to
Codex Deck's own app-server:

- A message an office agent receives (from you, another agent, a robot)
  starts a turn through Codex Deck. The turn appears live in the Codex pane,
  with the agent's template prompt attached as session context.
- A turn started in the Codex pane appears in the office through its
  transcript monitor; the office waits for it before it sends its own.
- Steering a running turn and stopping it work from either side. An approval
  the turn waits for is answered in the Codex pane; the office shows the
  agent as waiting.
- New office agents get a session Codex Deck starts for them, with no
  approvals and full access, as the office's own Codex runs have.
- An agent whose Codex home is another of Codex Deck's homes (the
  `CODEX_HOME` its session environment sets matches that home's folder,
  symlinks resolved) runs through that home: the bridge adds
  `?codexHome=<id>` to its requests, which Codex Deck forwards to that home's
  process, and follows that process's own events. The bridge's `hello` lists
  the homes (`homes`), and the bridge offers them to the office's Codex home
  field through the `office-codex-home/homes` service. A home's process
  starts on its first request, so the bridge waits up to 30 seconds for one
  that is still starting (Codex Deck answers 503 while SpriteCubby loads
  there), but not for one with SpriteCubby disabled.
- A session the agent's home does not know, an agent in a folder that is not
  one of Codex Deck's homes, a home with SpriteCubby disabled, or any turn
  while Codex Deck cannot be reached, runs through the office's own
  `codex exec` as before.

Turn it off to have the office run `codex exec` itself.

## Updates

**Settings → SpriteCubby → Updates** keeps the office's code current, as
**Settings → Updates** does for Codex Deck itself. It shows the version and
commit the office runs beside what an update would run, and the commits in
between.

- **Check for updates** compares without changing anything the office uses.
  - A **folder** is only read: its commit (and whether it has uncommitted
    changes, which a build includes) against the one the office runs. The
    page checks a folder by itself whenever it opens and whenever the office
    starts on other code.
  - A **Git repository** is asked for the tip of the branch or tag (the
    default branch when none is set). Codex Deck fetches that tip into a ref
    of its own in its clone (`refs/codex-deck/update-check`), never into
    `origin/*`, so **Restart** keeps running the commit it has. A source set
    to a commit is pinned: Update keeps it. This needs the network, so it
    runs when you choose it.
- **Update and restart** (a Git repository) fetches, checks out and builds
  the new commit; **Rebuild** builds the commit the office has again.
  **Build and restart** (a folder) runs `npm install` and `npm run build` in
  it. Codex Deck never pulls commits into your folder: update the checkout
  yourself, then build.
- **A running office keeps running while the new code builds**, and restarts
  only once the build is done, so its agents keep working meanwhile. An update
  that finds nothing new does not restart it. A build that fails, or that you
  **Cancel**, leaves the office running the code it had. A stopped office is
  built and started instead.
- The page shows the steps and build output while it runs, and how the last
  update ended (from and to which commit, or why it failed). Every page and
  Codex home sees the same check and progress, and the office view says when
  an update is building.

## Settings

**Settings → SpriteCubby**:

| Setting                                  | Meaning                                                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SpriteCubby code                         | A folder, or a Git repository with a branch, tag or commit.                                                                                                                                |
| Data folder                              | Where the office keeps its towns and agents. Empty: a folder of this plugin (`<main home>/codex-deck/global/plugin-data/codex-deck.spritecubby/files/office`). One office runs per folder. |
| Port                                     | Empty: 41790, or the next free port.                                                                                                                                                       |
| Direct office access                     | Controls the separate office port: network devices or this machine only. The embedded view is always available through Deck. Direct access requires the office token.                      |
| Start the office with Codex Deck         | Start (or attach to) the office when Codex Deck starts.                                                                                                                                    |
| Share Codex sessions with the Codex pane | See [above](#how-the-codex-sessions-are-shared).                                                                                                                                           |

The page also starts, stops and restarts the office, [updates](#updates) it,
and shows its log.

## How it fits together

```text
browser ─ Codex Deck page ──────────────── <iframe> office page (Deck’s /spritecubby/ path)
             │  SpriteCubby view                 │ postMessage "spritecubby.embed"
             │  (hello + embed key, focus,       │ (ready, selection, open-session)
             │   commands)                       │
Codex Deck server                           SpriteCubby server (child process)
  codex-deck.spritecubby                      office plugin codex-deck-bridge
   runner: prepare, build, start, watch ◄──── /api/plugins/codex-deck.spritecubby/routes/bridge/*
   bridge routes ──► Codex app-server          (token in connection.json)
```

- **Process.** Only the global runner (the `globalLease` holder, a process of
  the main home) prepares, starts and stops the office, so no two Codex Deck
  processes, of any home, start two offices. Every process of every home
  answers the browser from the shared plugin storage (`settings`, `status`,
  `updateCheck`), and the browser's Start, Stop, Restart, Build, Update and
  Cancel requests reach the runner through storage within two seconds; the
  runner publishes an update's progress as `status.update`. **Check for
  updates** is answered by whichever process the browser reaches, since it
  changes nothing the runner uses. The office is started detached
  with `CODEX_HOME` set to the main home, `--token` and `--embed-key` (both
  kept in the plugin's secrets), and `--allowed-host *` when it listens beyond
  this machine (the token still guards every route). Its `status` names that
  home (`homeId`), where the agents' sessions open.
- **Embedding.** The iframe uses `/spritecubby/` on Deck's own origin. Deck
  forwards HTTP and WebSocket requests to the active office on loopback and
  supplies its token internally; the browser receives only the embed handshake
  key. SpriteCubby starts with `--base-path /spritecubby/`; assets, API calls,
  plugin modules, downloads and live updates use this prefix. Existing root
  routes remain available to local clients and the Codex bridge. Older offices
  show an update-and-restart message until they support the prefix.
- **Bridge.** `office-plugin/host.js` calls `/bridge/hello`, `/threads`,
  `/threads/:id`, `/threads/:id/turns` (`steer: true` steers),
  `/threads/:id/interrupt` and the long-poll `/bridge/events`, all with the
  bridge token. The events are the app-server's turn, item, status and
  interaction events, reduced to what an office shows. A failure that cannot
  have reached Codex answers 4xx (the office keeps the message); one that may
  have (5xx, or no answer) is never resent. The `hello` also names the agent
  home that keeps each other provider's sessions (`agentHomes`, from the
  Agents built-in's server-only `homes()`), which the page half asks about
  through the plugin's `shared` RPC before it shows its button.
- **Opening a session.** Each listed agent carries `homeId`, the home that
  has its session (a Codex home's id, or `agent:<id>`). The page opens it with
  `ctx.navigate.session`: a Codex thread by its id, an agent session by its
  key (`<agent home>/<session>`) with the agent's folder (`cwd`), which the
  agent home's workspace opens in place of its newest session.
- **Generic pieces.** The center view uses the plugin API's left-pane
  `main` view ([plugin guide](DECK_PLUGINS.md#registrations)), and
  `createThread` accepts `approvalPolicy`, `sandbox` and
  `developerInstructions`.

## Reverse proxies and HTTPS

Forward Deck's port, including `/spritecubby/*`, and enable WebSocket upgrades.
The browser uses HTTPS/WSS at the proxy; Deck connects to SpriteCubby over local
HTTP/WS. No second publicly accessible port or hostname is needed. Keep the
external `Host` header so browser Origin checks work, and apply the same access
controls to `/spritecubby/` as to Deck. The embedded office and its plugins share
Deck's browser origin and should be trusted as part of the app.

For Nginx, the existing Deck location can include:

```nginx
proxy_pass http://127.0.0.1:12001;
proxy_http_version 1.1;
proxy_set_header Host $http_host;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_read_timeout 3600s;
```

After upgrading Deck, build the SpriteCubby checkout and restart the office
from its settings to enable the new prefix. The development Vite server also
forwards `/spritecubby/` and its WebSocket to Deck's API server.

## Limits

- **Remote mode.** The remote server relays only Codex Deck's own API, so an
  office cannot be shown through it. Open Codex Deck directly to see it.
- **Disabling the plugin** leaves a running office running. Stop it first.
- **Several Codex Deck processes on one home** each run their own Codex
  app-server; the office routes its turns through the runner's.
- **Disabling SpriteCubby in the main home** stops the office from being
  managed (only main-home processes run it), even for the other homes.
