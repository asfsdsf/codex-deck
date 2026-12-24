# Session process (`codex-deck.session-process`)

Show beside each session row whether Codex Deck currently holds the session open (idle, running, waiting, or not open), and allow starting or stopping it from the row menu.

- **ID:** `codex-deck.session-process` (UUID `1f8313e9-8c53-4bd6-872d-a5fd46748325`)
- **Required / Optional:** Optional (`canDisable: true`, replaceable)
- **Default enabled:** `true`
- **Homes:** `codex`, `agent`
- **Dependencies:** None in manifest (agent-home rows call the `codex-deck.agents` service at runtime)
- **Source:** `builtin` (client + server)

## What it does

- Displays a status indicator left of each Codex or agent session row:
  - Grey dot (`free`): `"Not open in Codex Deck"`
  - Emerald dot (`held`): `"Open in Codex Deck"` (or `"Open in Codex Deck · Codex reported an error"` when `status === "error"`)
  - Cyan spinner (`running`): `"Running in Codex Deck"`
  - Amber pulsing dot (`waiting`): `stateLabel ?? "Waiting for you"`
  - Zinc spinner (`busy`): `"Starting…"` or `"Stopping…"`
- Opens a **Session process** menu on click to **Start** (open/hold the session) or **Stop** (unload the session, labeled `"Stop (ends the running turn)"` when a turn is active).
- In Codex homes, tracks held threads from the home's `codex app-server` without starting `app-server` during `list()`, and broadcasts changes over `ctx.ui.push` (`"changed"`, debounced 50 ms). If `supported` is `false`, falls back to read-only running/waiting dots.
- In Agent homes, uses the row's `held` flag and calls `codex-deck.agents` (`openSession` / `closeSession`).

## UI & Server Surfaces

- **Slot:** `session-list.status` — piece ID `process`, title `"Session process"` (patch address `slot.session-list.status:codex-deck.session-process/process`).
- **Provided service:** `codex-deck.session-process` (exposed methods: `list`, `start`, `stop`).
  - Callable over HTTP via `POST /api/plugins/services/codex-deck.session-process/<method>` with `{ "params": { "sessionId": "<id>" } }` for `start`/`stop`.
- **Push events:** Topic `changed` (`HELD_SESSIONS_CHANGED`), payload `HeldSessionList` (`{ supported, sessions: [{ sessionId, status }] }`).
- **HTTP `/routes/*`:** None registered.

## AI Assistant Guidance

- Check which sessions are currently held in a Codex home via `POST /api/plugins/services/codex-deck.session-process/list` (or `?codexHome=<id>`), without triggering `codex app-server` startup if it is not running.
- Remember that a held Codex session holds Codex's writer lock (other programs cannot open it until stopped), and `start` returns a `conflict` error if another app already holds the thread.
- Inspect plugin docs and logs via `GET /doc/plugins/codex-deck.session-process` and `GET /api/plugins/codex-deck.session-process/logs`.
- **Guardrails:** Never edit `plugin-registry.json` directly, never trigger Fix dangling automatically, and confirm with the user before calling `stop` on a `"running"` session since stopping ends the active turn.
