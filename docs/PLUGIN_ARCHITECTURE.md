# Plugin architecture

Codex Deck is a shell (transport, Codex-home routing, session synchronization,
the app layout) plus plugins. Its own features and installed packages are
plugins of the same kind: they share identity, enablement, the server context,
the client context, services and events. There is one evolving API and no
compatibility layer. The [authoring guide](DECK_PLUGINS.md) documents that API;
this document describes how it is implemented.

## Principles

- **One API for everything.** A built-in is a plugin whose code ships with Codex
  Deck. The shell knows no feature ids: it renders slots, panes, layouts,
  settings pages, commands, toggles and tips from the registered entries.
- **In-process, trusted code.** Server modules are imported into the Codex Deck
  process; client modules are imported into the page. Nothing is sandboxed, so
  there are no capability checks on plugin code.
- **Edge guards.** Safety comes from guards where plugins act on state they do
  not own: guarded submissions on user sessions, plugin-owned read-only Codex
  threads, a Codex facade without turn-driving methods, `expose` lists for
  browsers, and package namespaces for services and events.
- **Lifetimes belong to plugins.** Every registration (listener, service,
  route, timer, UI entry) is tracked by the plugin that made it and released,
  last in first out, when the plugin stops.

## Processes, homes and the runner

```text
browser ── HTTP / SSE (local) or encrypted relay (remote) ──┐
                                                             ▼
codex-deck process (main home)          forked runtime (another home)
  PluginHost(main home)                   PluginHost(that home)
    built-ins + packages                    built-ins + packages
    + global plugins                        + global plugins
    event bus, services, UI store           event bus, services, UI store
         │                                       │
   <main home>/codex-deck/                 <other home>/codex-deck/
     runner.lock, plugin-registry.json, plugins/, plugin-cache/, plugin-data/
         │                                       │
         └──────── <main home>/codex-deck/global/ ┘
                    runner.lock (main-home processes only), plugin-registry.json,
                    plugins/, plugin-cache/, plugin-data/
```

- **One host per Codex home per process.** `api/server/create-server.ts`
  creates a `PluginHost` for the home the process serves. Requests with
  `?codexHome=<id>` for another home are forwarded to that home's forked
  runtime (`api/codex-home-runtime-manager.ts`), which has its own host. A
  runtime whose home has installed packages is started in the background, so
  its plugins run without a browser.
- **Several processes may serve one home** (the daemon and a dev server, say).
  Each runs every enabled plugin; durable state is shared through files under
  `<home>/codex-deck/`, written atomically under cross-process directory locks
  (`api/plugins/fs-lock.ts`).
- **The runner lock** (`api/plugins/lock.ts`, `<home>/codex-deck/runner.lock`)
  elects one process per home. The lock file is created exclusively and holds
  `{ pid, bootId, hostname, port, startedAt }`; the holder refreshes its mtime
  every 10 s, others retry every 5 s, and a lock whose owner died on the same
  machine or that was not refreshed for 2 minutes is taken over under a
  takeover lock. A holder that stops removes the lock.
  While a host holds it, the host registers the `lease` service. Plugins (or
  children) that inject `lease` therefore run only in the runner; everything
  else runs in every process (passive plugins). Changes publish
  `runner/changed`.
- **Global plugins** are shared by every home (next section).

## Global plugins

A global plugin is installed once for every Codex home. Its files live under
`<main home>/codex-deck/global/`, laid out like a home's folder
(`api/plugins/paths.ts`).

- **Every home runs it.** Each home's host is created with
  `global: { deckDir }` and loads the global packages (a second
  `PackageLoader` over `global/plugins` and `global/plugin-cache`) and the
  built-ins whose metadata says `scope: "global"`. Each home's process runs
  its own unit, with its own `ctx.home` and core services, so a global plugin
  sees every home's sessions. `ctx.plugin.scope` is `"global"`.
- **Shared files.** Storage, secrets, `dataDir`, toggles and statuses resolve
  to `global/plugin-data/<id>/` (`PluginHost.dataRootOf`, and the UI store
  resolves its root per plugin); configuration lives in
  `global/plugin-registry.json`. Memory and events stay per process, exactly
  as between the processes of one home.
- **Global and per-home enablement.** A global plugin has both a global switch
  in `global/plugin-registry.json` (`enabled`, default `true`) and each home's
  own registry entry in `<home>/codex-deck/plugin-registry.json`. Disabling it
  globally stops it in every home without overwriting any home's recorded
  choice; per-home choices can also still be recorded while globally disabled
  and come back into effect when the plugin is globally enabled (`globalEnabled
&& homeEnabled`, before `plugins.patch.jsonc` layers). Snapshots expose
  `globalEnabled` and `homeEnabled` next to effective `enabled`.
- **One id, one plugin.** `POST /install` with `scope: "global"` refuses an id
  any home (from the main config's catalog) has installed, and a home install
  refuses an id installed globally (`conflict`). Should both exist on disk,
  the host runs the global one and reports the home copy in `packageErrors`.
  Uninstalling a global plugin removes its package, data, snapshots and global
  configuration, and drops the plugin from every home's registry.
- **The global runner.** `global/runner.lock` is contested only by processes
  of the main home (`runnerLock` for the forked runtimes is off). Its holder
  provides `globalLease`, for work that must run once for all homes: the
  SpriteCubby office runner, for example, so the office always runs against
  the main home.
- **Background runtimes.** A home runtime starts in the background when the
  home has a package to run: its own, or a global package that is neither
  globally disabled nor disabled in that home.

## Home kinds and the bridge

Codex Deck shows three kinds of home: **Codex homes**, **agent homes** (ACP
agents, run by the `codex-deck.agents` built-in) and **chat providers**. Agent
homes and chat providers have no runtime of their own: the main process serves
them, and their pages use the main home's plugin host and registry (option A:
one host). Their files live under the main home:

```text
<main home>/codex-deck/
  providers/<provider uuid>/provider.json          the provider (mode 0600)
  providers/<provider uuid>/conversations/<id>/<n>.json
  agents/<agent home id>/agent.json                the agent home (mode 0600)
```

Older layouts move on first start: `providers/<uuid>.json` and
`conversation/<uuid>/` under `providers.lock` (the provider file moves last, so
an interrupted move resumes), and the agent homes from the Agents built-in's
storage key `settings` under `agents.lock`. Removing a provider renames its
folder to `.removed-<id>-<uuid>` and deletes it, conversations included.

- **Which plugins serve a kind.** The manifest field `homes` lists the kinds a
  plugin supports (`codex`, `agent`, `chat`; omitted means all). Codex-bound
  built-ins declare `["codex"]` (Terminal, Workflow, Tasks, Skills, Hooks,
  Diagnostics, Memory...), the ones that work on any project folder
  `["codex", "agent"]` (Files, Git, Changes, HTML preview, session Start/Stop).
  The main registry's `disabledHomes` turns a supported kind off
  (`POST /api/plugins/:id/homes` with `{ kind: "agent" | "chat", enabled }`;
  the Plugins window's "Works in" card). `PluginHost.enabledFor(id, kind)`
  answers both; the snapshot carries `homes` and `disabledHomes`, and the
  browser registry's `serves` lists the kinds whose pages show a plugin's
  panes, commands and slots. A Codex home still turns a plugin off with the
  ordinary toggle.
- **The page's context.** `DeckContext.homeKind` and `origin` (the home id:
  a Codex home id, `agent:<id>` or `llm:<uuid>`) say where the page is;
  `threadId` is the session's bridge key.
- **The bridge** (`bridge` core service, `api/plugins/core/bridge.ts`) reads
  any kind's sessions as one shape. Session keys: a Codex thread id;
  `<agent home>/<session>` (both URI-encoded); `llm:<provider>/<conversation>`.
  Methods: `homes`, `list`, `state`, `turns` and `messages` (paged with
  `afterId`/`next`). Each message is `user`, `assistant`, `reasoning`, `tool`
  (with its input, output, error flag and the files it changed) or `other`
  (notices, with the home's own `type`), and carries its turn id. Chat turns
  are `turn-<n>`; agent sessions without turn ids get one at each user message.
  `bridge/turn-ended` (client-visible) reports every kind's turn ends.
  Agent sessions are read while they are open in Codex Deck. A plugin reads
  agent or chat sessions only where `enabledFor` allows it (`not-permitted`
  otherwise). Forked runtimes bridge only their own Codex home.

## The host

`api/plugins/host.ts` owns the plugins of one home.

- **Entries.** Built-ins come from `builtin-plugins/catalog.ts` (shared,
  browser-safe metadata) plus their server definitions
  (`builtin-plugins/server.ts`, and `builtin-plugins/core/server.ts` for the
  core). Packages come from `PackageLoader` (`api/plugins/loader.ts`).
- **Units.** Each enabled plugin with a definition becomes a unit, unless its
  dependencies block it (below); `ctx.child` adds child units with their own
  `inject`/`provides`, owned by the parent.
- **Reconcile loop.** Serialized and coalesced. It stops units that should not
  run as they are (disabled, changed files, changed config, or a provider token
  of an injected service changed), together with every unit that transitively
  injects their services, newest first; then it activates units whose required
  services exist, one at a time, until nothing changes. Triggers: service
  registrations, registry writes, a 5-second registry poll (other processes),
  package file changes, failure retries and manual restarts.
- **Activation.** Parse the config, build the `PluginContext`, run `apply` with
  a 10-second timeout. Registrations from an older activation generation are
  rejected. A failure disposes what was registered and schedules a retry with
  exponential backoff (1 s base, five attempts).
- **Disposal.** Children first, then the unit's disposers in reverse order
  within a 5-second budget; `ctx.signal` aborts first, and route requests in
  flight are aborted with it.
- **Stray errors.** `attribute(error)` maps an uncaught error whose stack points
  into `plugin-cache/<id>/` to that package; `api/index.ts` then fails only that
  plugin instead of exiting.
- **Per-plugin resources.** `PluginLogs` (a 500-entry ring per plugin),
  `createPluginStorage` (`plugin-data/<id>/kv/`), `createPluginSecrets`
  (`plugin-data/<id>/secrets.json`), `dataDir` (`plugin-data/<id>/files/`), a
  proxy-aware `fetch` (`api/plugins/fetch.ts`) and a Hono app for routes.
- **Registry.** `api/plugins/registry.ts` keeps enablement and configuration in
  `<home>/codex-deck/plugin-registry.json` (the configuration of global
  plugins in `global/plugin-registry.json`), and, next to the configuration,
  where each package was imported from (`origin`).

### Identity and dependencies

Every plugin has a `uuid` next to its `id` (`plugin.json` for packages, the
manifests in `builtin-plugins/` for built-ins, which never change). The id is
the local name (folder, namespace, data directory); the UUID is the identity
dependencies refer to. `refreshPackages` keeps one plugin per UUID (built-ins,
then global packages, then the home's, as for ids) and reports the others in
`packageErrors`; `POST /install` refuses a UUID another plugin uses and an id
whose installed plugin has a different UUID.

`plugin.json` `dependencies` name plugins by UUID with an optional version
range (`api/plugins/semver.ts`) and an optional source (`git` with `ref` and
`directory`, or `path`). `api/plugins/dependencies.ts` is the one place that
decides, shared by the host and the browser:

- **Candidates** are every entry of the host with its version, enablement and
  dependencies. A dependency is `ok` when its plugin is installed, inside the
  range, enabled and not blocked; otherwise `missing`, `incompatible`,
  `disabled` or `blocked`.
- **Blocked plugins** are enabled plugins with a dependency that is not `ok`,
  computed to a fixpoint, so chains block and cycles run unless something
  outside them blocks them.
- **The host** recomputes the blocked set on every reconcile. Blocked plugins
  are left out of the desired units, so their units stop and do not start;
  the snapshot reports their state as `blocked`, and a change in the set
  publishes `plugin/state-changed` so browsers refetch (and unload a blocked
  plugin's client module) even for plugins without a server half. Turning
  such a plugin on or off publishes the same event (`announceClientOnly`),
  since no unit starts or stops to announce it. The snapshot carries each
  plugin's dependency states and its import origin.
- **Enabling** (`setEnabled`) refuses with `conflict` when the plugin would
  be blocked; `alsoEnable` enables several plugins in one registry write, which
  is how plugins that need each other are enabled together.
- **Installing** evaluates the package's dependencies as if it were installed
  and enabled (`previewDependencies`): one outside its range is a `conflict`;
  one missing, disabled or blocked writes `enabled: false` into the registry
  before the files land (restored if the install fails).

**Built-ins.** A built-in names the built-ins it needs by id in its metadata
(`dependsOn` in `BuiltinPluginMeta`). The catalog
(`builtin-plugins/catalog.ts`) checks the whole graph when it loads, with
`builtinDependencyProblems` (`builtin-plugins/dependency-graph.ts`), and
refuses to start on any problem: a dependency on an unknown built-in or on
itself, a required built-in that needs one that can be disabled (it could be
blocked), a dependent serving a kind of home its dependency does not serve,
or a loop. It then writes the dependencies into the manifests by UUID, so the
host, the snapshot and the Plugins window treat them like package
dependencies. A built-in split out of another names it in `splitFrom`: on its
first start in a home where the user had disabled that one, it is written
disabled too (`adoptSplitBuiltins`), and disabling the origin later writes
the split-out ones enabled first, so they never follow it again.

**Sources.** `POST /fetch` (`api/plugins/source.ts`) reads a package before
it is installed: a folder, read within the import limits (links may not leave it), or
a Git repository, fetched with `git init` and a depth-1 `git fetch` of the ref
(so branches, tags and commits all work) into a temporary directory with
prompts disabled and the `ext` transport forbidden, and removed afterwards. A
relative `path` is resolved against the origin of the plugin that names it: a
folder, or another folder of the same repository at the same commit. The
browser installs the fetched files through `POST /install` like any upload,
passing the origin, which the registry of the plugin's scope keeps
(`origin`) for later relative paths and for display. The browser plans the
whole import (`web/deck-plugin-dependency-plan.ts`): it fetches missing
dependencies transitively, installs them dependencies-first, enables chosen
disabled ones, then installs the plugin; the server checks every step again.

### Packages

`PackageLoader` scans `<home>/codex-deck/plugins/<id>/`, validates
`plugin.json` (`api/plugins/manifest.ts`), and hashes the package files. Before
importing a server module it copies the package into a content-addressed
snapshot, `plugin-cache/<id>/<sha256>/` (two kept per plugin), and links the
package's `node_modules` into it, so every content version has its own module
URLs and a reload never mixes versions. A chokidar watcher reports changed
package folders (500 ms debounce) and the host reloads them. Installation and
removal (`api/plugins/package.ts`) swap directories atomically under an
install lock; uninstall also removes the registry entry, snapshots and
`plugin-data/<id>/`.

## Services

`api/plugins/services.ts` maps names to providers. Each registration gets a
new token, which is how dependents notice a replaced provider. Consumers
receive a proxy facade per caller: once its provider is gone every call rejects
with `service-unavailable`, and thrown values become `PluginError`s so codes
(`api/plugins/errors.ts`) survive across plugins and HTTP. A provider can be a
factory `(caller) => object`, which is how the core binds `ai`,
`submitGuarded` and `codexSessions` to the calling plugin. Browsers reach only methods listed in
`expose`, through `callExposed`.

### Assistant sessions

The [`ai` service](DECK_PLUGINS.md#ai) uses the same home IDs and session
keys as `bridge`. `api/plugins/core/ai.ts` owns the binding and request
history. `ai-native.ts` adapts creation, submission and history reads to the
three native backends. The destination stores the transcript. The core
stores a reference and recent request IDs, text hashes and turn positions
under a digest of caller kind, plugin ID, assistant key and destination.
A directory lock serializes mutations per digest across processes. A
pending record precedes submission. If the receipt is lost, matching native
history can confirm it without a second send.

The destination runtime stores the binding in core plugin storage. A
separate entry in the source runtime stores the last selected destination
under the caller kind, plugin ID and assistant key. The browser reads this
entry when opening a window, including in a fresh browser profile. It
serializes rapid selections and reopens for the same key. Open windows
keep their own destination and in-memory drafts until closed.

- Interactive Codex sessions use the destination home's regular app-server.
  Server plugins get a separate read-only session through `codexSessions`.
  The first send adds `deck-assistant` to the thread's application context.
- An agent receives a preset text block followed by user text and any
  images in the first ACP prompt. The agent advertises image support on
  initialization. Both the assistant and the full conversation can display
  permission requests. Reading an assistant respects an explicit Stop.
- A chat provider stores instructions on the first turn. Each stateless
  provider request replays that one system message before the history.
  Turns store images as data URLs alongside the user text. Only messages
  containing images use Chat Completions content arrays with `image_url`
  parts. The assistant and the full conversation render the same images.

The browser registry owns one open assistant at a time. `web/ai/` captures
the source context, chooses the destination runtime and follows its event
hub. `ai/changed` carries only the destination ID, session key and removal
flag. `bridge/turn-ended`, resync and visible polling refresh the transcript.
The window uses the same plugin calls over local and remote transports.

The workspace and floating assistant both use `web/components/session-page.tsx`.
`SessionFrame` places the session toolbar and footer around the page.
`SessionPage` renders the shared canvas and completed-turn slots.
Change the layout and conversation search there. `NewSessionCanvas` owns project and branch
selection for Codex and agent drafts. Both call `useNewSessionCheckout`
and agents use `useAgentDraft` for pre-session settings. On the first
send the destination creates the requested checkout. Its resolved folder
stays with the binding, including when setup succeeds but a requested
setting fails. Chat providers have no project.

`SessionPage` mounts the shared `SessionView` once a session starts.
The destination composers in `web/components/session-composer.tsx` own
the responsive footer, input and toolbar in both states. Keep the
composer mounted across the first send so pending edits survive.
`EmbeddedDeckContext` gives components and slots the destination's
session and folder without changing the main pane's selection.
The floating window owns its title, destination picker, suggestions,
review actions and per-destination drafts.

The server checks browser-only composer options against the
destination kind and includes them in the request digest for retries. Codex
bootstrap, backfill and live requests pin the destination home even when
the main pane shows a different one. Provider and agent views supply their
native message blocks through `ai.get`. A presentation hook replaces only a
verified proposal suffix with its review card. The full session retains
the original reply. Both surfaces share search, conversation actions, the
responsive composer layout and inline review controls. Edits, pending
questions, approvals, steering and queue operations target the destination
home explicitly. The browser requests queue and permission state with
the transcript. Automated callers still see a busy session when the
Codex queue cannot be checked.
An assistant never takes a caller-supplied native session as a send target.
Reviewed actions run in the pinned source context. The generic package
configuration action reads settings only when clicked and uses a conditional
write to avoid overwriting another tab's concurrent change.

## Events

`api/plugins/events.ts` is the bus of one host.

- **Observe events** go into a ring (2000 events, 15 minutes) for cursor replay
  (`<epoch>:<seq>`; the epoch changes on every start) and into one FIFO queue
  per subscription (1000 events at most), drained asynchronously.
- **Transform chains** run listeners in `order`, each with a 120-second
  timeout; a failing listener is skipped. **Veto chains** stop at the first
  veto and fail closed.
- **Visibility.** An event is server-side by default; `client: true` events are
  readable by browsers; `to: <plugin id>` makes an event owner-only.

**Ingest** (`api/plugins/ingest.ts`) turns Codex Deck's own signals into
catalog events: app-server events (thread status, turns, interactions, queue,
items, errors, sub-agents), session-list diffs, manual actions (an `/api/*`
middleware in `create-server.ts` and the toggle route), thread replacement in
the send route, and turn ends appended to rollouts by processes other than this
one (the Codex CLI in a terminal). Turn starts and ends are deduplicated per
`(threadId, turnId)`. The pane built-ins publish their own events
(`workspace/files-changed`, `terminal/changed`, `workflow/changed`,
`hooks/run`). The host publishes lifecycle, toggle, status, toast, push and
runner events.

## Composition

What runs in a home is composed by `composePlugins` (`api/plugins/composition.ts`,
pure and browser-safe) from layers, lowest first: plugin defaults, the
registry (the Plugins window, including `replacedBy`), the patch file for all
homes and the home's own patch file (`plugins.patch.jsonc`, `patches.ts`). The
result is each plugin's enablement, replacement and configuration patches, the
UI patches for the browser, which file fixed what (`pins`) and the entries
that could not apply (`problems`). Every reconcile composes again, so the
registry poll also picks up edits on disk; a change publishes
`plugin/composition-changed`, on which browsers refetch the snapshot.

- **Replacement** happens per half. The host gives the replacement the
  original's service names, event namespace and routes; a replacement without
  a server definition leaves the original's unit running. The browser registry
  does the same for client modules, and runs the original's again when the
  replacement's fails. A replaced plugin counts as present for its dependents
  and has the state `{ kind: "replaced", by }`.
- **Fallback.** A replacement that is missing, disabled, blocked or out of
  retries is dropped from the composition, so the original runs. Core and the
  manager (`PROTECTED_PLUGINS`) are never replaced: they are the way back.
- **Parts of the app, transport and state.** The shell renders its interface
  (conversation, composer, home picker, Settings, dialogs, headers, toasts,
  assistant window, agent and chat workspaces) through `DeckComponent`
  (`web/plugin-host/component.tsx`; `web/shell-parts.tsx` exports them under
  their component names), routes HTTP requests and live streams through
  `codex-deck.transport` (`ctx.transport.register`, bound in
  `web/transport/index.ts`), and exposes observable state and core actions
  (selection, session creation, home switching, navigation, message sending and
  stopping) through `codex-deck.state` (`ctx.app.state`, `ctx.app.actions`,
  `ctx.app.register`, composed by `web/plugin-host/composition-runtime.ts`).
  Their shipped versions are registered by required built-ins
  (`builtin-plugins/shell-parts.ts`). `web/plugin-host/shell-components.ts`
  types what the shell passes to UI parts. Built-ins get exactly those props
  without a wrapper element, so the page's DOM does not depend on who draws it.
  Remote sign-in (which runs before remote plugins load) stays in the shell.
- **Safe mode** (`--safe-mode`, inherited by child runtimes, or `?safeMode=1`
  for a page) skips packages, patch files and replacements.
  `--dump-plugins` (`dump.ts`) prints the composition without package code.

## Built-in plugins

| Built-in                                                                                                                                                      | Server side                                                                                                                                                                      | Client side                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `codex-deck.core` (required)                                                                                                                                  | `sessions`, `bridge`, `ai`, `codexSessions`, `sessionApi`, `chat`, `codex`, `systemPrompt` (`api/plugins/core/`)                                                                 | none                                                                                                                   |
| `codex-deck.manager` (required)                                                                                                                               | none (uses the plugin HTTP API)                                                                                                                                                  | the Plugins window                                                                                                     |
| `codex-deck.sessions` (required)                                                                                                                              | none                                                                                                                                                                             | the session list                                                                                                       |
| `codex-deck.running-sessions`                                                                                                                                 | none                                                                                                                                                                             | live sessions across Codex homes, agent homes and chat providers in either pane                                        |
| `codex-deck.conversation`, `.composer`, `.home-picker`, `.settings`, `.dialogs`, `.assistant`, `.workspace-views`, `.transport`, `.state` (required), `.pets` | none                                                                                                                                                                             | the shipped [parts of the app, transport and state](#composition)                                                      |
| `codex-deck.drafts`                                                                                                                                           | none                                                                                                                                                                             | keeps composer drafts in the browser (the composers read them only while it runs) and the session rows' Draft mark     |
| `codex-deck.deep-search`                                                                                                                                      | matching message previews for the sessions a deep search found                                                                                                                   | the `session-list.search-result` rows that open a conversation at a match                                              |
| `codex-deck.workspaces`                                                                                                                                       | none                                                                                                                                                                             | Workspaces settings, `/workspaces` and the `app.sidebar` switcher                                                      |
| `codex-deck.notifications`                                                                                                                                    | per-device subscriptions and encrypted Web Push delivery for approvals, questions and turn outcomes; the `codex-deck.notifications` service (`notify`, `hasDevices` for plugins) | Notifications settings, /notifications and navigation from alerts                                                      |
| `codex-deck.workflow-notifications`                                                                                                                           | watches the `workflow` service and sends workflow outcomes through `codex-deck.notifications`                                                                                    | none                                                                                                                   |
| `codex-deck.left-pane`, `codex-deck.right-pane`                                                                                                               | none                                                                                                                                                                             | the layouts of both sides                                                                                              |
| `codex-deck.terminal`, `.workflow`, `.files`, `.git`, `.hooks`                                                                                                | their HTTP routes, read-only services and events (`builtin-plugins/*/server.ts`)                                                                                                 | their panes                                                                                                            |
| `codex-deck.tasks`, `.skills`, `.process`                                                                                                                     | none                                                                                                                                                                             | right-pane tools                                                                                                       |
| `codex-deck.diagnostics`, `.warnings`, `.daybreak`, `.experimental`, `.recap`, `.usage`, `.memory`                                                            | routes over the `codex` facade                                                                                                                                                   | views and commands (Memory also fills the `memory.settings` slot)                                                      |
| `codex-deck.performance`                                                                                                                                      | none                                                                                                                                                                             | Settings → Performance and `/performance`, over timings the shell records only while it runs                           |
| `codex-deck.translation`                                                                                                                                      | translation routes                                                                                                                                                               | none                                                                                                                   |
| `codex-deck.turn-changes`                                                                                                                                     | the `codex-deck.turn-changes` service over `sessions.items` (per-session cache); agent sessions through `bridge.messages`                                                        | the `session.turn-end` file card and the Changes right pane                                                            |
| `codex-deck.export`                                                                                                                                           | none                                                                                                                                                                             | transcript export                                                                                                      |
| `codex-deck.html-preview`                                                                                                                                     | none                                                                                                                                                                             | the `.html`/`.htm` file viewer of the Files pane                                                                       |
| `codex-deck.session-process`                                                                                                                                  | the `codex-deck.session-process` service: the sessions this home's app-server holds (`list`, a `changed` push), and Start/Stop of one session                                    | the mark left of each session row (`session-list.status`) and its Start/Stop menu; agent homes use `codex-deck.agents` |
| `codex-deck.computer-use`, `.browser-use`                                                                                                                     | a service of the same name over the native helper and the browser bridge (`builtin-plugins/own/`)                                                                                | settings pages ([computer use](COMPUTER_USE.md))                                                                       |
| `codex-deck.agents` (global)                                                                                                                                  | the agents over ACP, their `codex-deck.agents` service (`extend` takes [additions](ACP_AGENTS.md#agent-additions)); agent homes join `GET /api/codex-homes`                      | none: the shell shows the agent workspace and settings while it runs                                                   |
| `codex-deck.dsh-addition` (global)                                                                                                                            | an agent addition: DeepSeek harness history and list titles from dsh's files, models named by provider ([DeepSeek harness addition](ACP_AGENTS.md#deepseek-harness-addition))    | none                                                                                                                   |
| `codex-deck.spritecubby` (global)                                                                                                                             | the office runner (global runner only), a service, and the token-guarded bridge routes the office plugin drives Codex through                                                    | the SpriteCubby left pane and center view, a settings page, a `session.toolbar` chip ([SpriteCubby](SPRITECUBBY.md))   |

The Performance built-in keeps up to 120 numeric samples per metric in the
current tab. Disabling it stops the observers and releases the samples.

The core gets its dependencies (`CoreDeps` in `api/plugins/core/types.ts`)
from the server: session reads, sends and compaction with a `validate` hook
that runs immediately before submitting, the runner state, toggles, the veto
chain, Codex homes and a dedicated read-only app-server client per home for
plugin-owned sessions. The pane built-ins get theirs as `PaneServerDeps`
(`builtin-plugins/server-context.ts`). Their routes are mounted at
`/api/plugins/<id>/routes` while the built-in is enabled. The terminal
manager stays a process-wide singleton, so claim-write ownership and
`fromSeq` replay work exactly as before.

## Built-in versus package plugins

|                | Built-in                                                                 | Package                                                                               |
| -------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Code           | Bundled with Codex Deck (`builtin-plugins/`)                             | `<home>/codex-deck/plugins/<id>/` (or `global/plugins/<id>/`), loaded from a snapshot |
| Id             | `codex-deck.*`                                                           | Any other valid id equal to the folder name                                           |
| Server context | The same `PluginContext`                                                 | The same `PluginContext`                                                              |
| Service names  | Any                                                                      | `<id>` or `<id>.<name>`                                                               |
| Client module  | A bundled dynamic import; React components                               | Fetched as JSON, imported from a Blob URL; mountables                                 |
| Enablement     | Optional ones can be disabled; required ones cannot, but can be replaced | Enabled on install unless a dependency is not ready; can be disabled or uninstalled   |
| Updates        | With Codex Deck                                                          | On file change, without a version bump                                                |

## UI state

`api/plugins/ui.ts` keeps each plugin's session toggles and status tips in
`plugin-data/<id>/ui/` (shared by every process of the home) and publishes
`plugin/toggle-changed` and `ui/status-changed`. Toasts and pushes are only
events. The snapshot (`GET /api/plugins`) includes every plugin's toggles and
statuses, read from disk, so a browser that reconnects or resyncs sees the
current state even when it missed events.

## HTTP layer

`api/plugins/http-routes.ts` serves the API under `/api/plugins`
(`api/plugins/http-types.ts` is the shared contract). Every response is JSON,
including client modules and assets (base64), so the API works through the
remote relay, which proxies only non-stream `/api/*` requests. Service calls
answer within 25 seconds or become jobs that the browser long-polls; events
have a long-poll endpoint for remote mode and ride on the shared session SSE
stream locally. First-message chains run as jobs too
(`api/plugins/first-message.ts`); the send route claims a finished job's
context and system prompt once, for its own thread.

## Browser runtime

`web/plugin-host/` runs client modules in the page.

- **Transport.** `web/transport/` keeps local and remote mode aligned: locally
  plugin events arrive on `/api/sessions/stream` (`pluginsSince=<cursor>`,
  empty before any subscriber has one; SSE event `plugins`), remotely through
  encrypted long polls of `/api/plugins/events`. A local subscriber that joins
  the open stream at another cursor fetches its gap once from
  `/api/plugins/events` (stream batches wait meanwhile) instead of
  reconnecting, since every connection resends the whole session list. The
  stream closes a second after its last subscriber leaves, so a view that
  resubscribes at once keeps it. The plugin API client (`web/deck-plugins-api.ts`)
  always names its Codex home, so a home switch cannot redirect a request.
- **Event hub** (`events.ts`). One per home: follows the cursor, drops
  duplicates, delivers owner-only events only to their plugin, disconnects
  while the page is hidden and resumes from its cursor; a `reset` calls the
  resync listeners and refetches the snapshot.
- **Registry** (`registry.ts`). One per home and connection. It reconciles the
  server snapshot with running client instances keyed by id, enablement and
  revision (client module hash plus package hash): a changed, disabled or
  blocked plugin is disposed and the new revision applied (10-second `apply`
  budget).
  A failing module marks only that plugin errored.
- **Loader** (`loader.ts`). Built-ins load from `builtin-plugins/client.ts`;
  packages are fetched as JSON and imported from a Blob URL with a
  `deck-plugin://` source URL for devtools. Modules and assets are cached per
  home, plugin and revision.
- **Context** (`context.ts`). Builds the `ClientContext`, validates every
  registration and tracks disposers.
- **Contributions** (`contributions.ts`, `store.ts`, `react.ts`). Per-kind
  stores read with `useSyncExternalStore`; the shell renders slots
  (`slot.tsx`, covering sidebar, conversation header, message actions/footer,
  composer dock/actions/toolbars, session-list status/badges/search results),
  keyed content renderers (`renderer.tsx`, for messages, tool calls/results and
  Markdown code fences with `renderDefault` chaining and zero-overhead default
  fast paths), structured menu items (`session-row`, `project-group`,
  `conversation-header`), panes, layouts, settings, commands, views, toggles
  and tips from them. Every surface filters package entries by `serves` for the
  active `homeKind`.
- **Mount** (`mount.tsx`). Renders a React piece or a mountable, each in an
  error boundary with a retry, with unsaved-change reporting, and optionally in
  an open shadow root that mirrors the app's `data-theme`. The `--deck-*`
  tokens in `web/index.css` give pieces both themes.
- **Live documentation (`api/server/doc-routes.ts`)**. Serves `GET /doc` and
  nested `GET /doc/*` Markdown endpoints with dynamically resolved request
  origins, `Parent: <url> — <description>` upward links on every sub-page, live
  pane/plugin/home catalogs, safe config shape outlines (never echoing secret
  values), and `?codexHome=<id>` forwarding. AI assistant instructions
  (`web/ai/assistant.ts`) inject the dynamic `/doc` URLs for each surface.

## Invariants

1. Every browser-visible plugin change reaches every browser of the process
   through the event stream, and a reconnecting browser catches up from its
   cursor or resyncs from the snapshot.
2. Only the runner process runs plugins that inject `lease`; guarded
   submissions check the lease again immediately before sending.
3. A plugin acts on a user session only through guarded submissions, and on
   Codex threads only through threads it owns.
4. Exclusive resources keep their ownership rules (terminal claim-write); the
   host, bus, service registry and singletons stay safe for concurrent callers.
5. Each Codex home has its own host, registry, storage and runner; nothing
   resolves across homes through request parameters. Global plugins share
   files under the main home's `global/` folder, never in-memory state or
   events. Agent homes and chat providers belong to the main home's host.
6. Local mode and remote mode expose the same plugin behaviour.
