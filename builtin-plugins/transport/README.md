# Transport and connections (`codex-deck.transport`)

Built-in shell-part plugin that registers the shipped browser transport layer for local and remote HTTP requests, snapshots, and realtime streams.

- **ID**: `codex-deck.transport` (UUID: `359b4e25-559a-4a5d-9914-de9fd957e808`)
- **Required**: Yes (`canDisable: false`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (client-only; no server module)

## What it does

- Registers the baseline `ctx.transport` entry (`id: "transport"`) that delegates to Codex Deck's active `WebTransport` implementation (`localTransport` or `remoteTransport`).
- Local mode routes API requests via `fetch` (with `requestLocalCodexSnapshot` capping concurrent snapshot reads at 2) and live updates via `EventSource` SSE streams.
- Remote mode adapts the same `WebTransport` contract to encrypted relay RPCs and polling via `RemoteClient`.
- Automatically rebinds active live subscriptions when package transport layers are added, updated, or removed (`bindTransportRegistry`).

## UI & Server Surfaces

- **Transport layer (`ctx.transport.register`)**:
  - ID: `transport` (patch address: `transport:codex-deck.transport/transport`, default priority: `0`)
  - Factory signature: `create(next: WebTransport, meta: DeckTransportMeta)` where `meta` provides `{ connection: "local" | "remote", homeId }`.
  - Composition (`composition-runtime.ts`): higher `priority` runs outermost; ties prefer package plugins over built-ins, then newest registration; `packageTransportSignature` triggers live stream rebinding only when package layers change.
  - Methods on `WebTransport`: `requestJson`, `requestCodexSnapshot`, `subscribeSessionsStream`, `subscribeConversationStream`, `subscribeTerminalsStream`, `subscribeTerminalStream`, `subscribeWorkflowsStream`, `subscribeWorkflowDaemonStatusStream`, `subscribeWorkflowDetailStream`, `subscribeConversationHoverSettings`, `subscribeCodexDeckUpdateOutput`, `subscribePluginEvents`, `subscribeOriginsChanged`, `notifyConversationMutation`, `notifyWorkflowMutation`
- **UI panes / views / settings / slots / commands / HTTP routes**: None (shell-part plugin)

## AI Assistant Guidance

- Explain that `codex-deck.transport` is a required shell-part (`SHELL_PART_PLUGINS`): package plugins can wrap or replace `WebTransport` methods via `ctx.transport.register(...)` or `replaces: ["codex-deck.transport"]`, while the built-in stays active underneath so un-overridden methods keep working.
- Point plugin authors to `GET /doc/plugins/codex-deck.transport` and `codex-deck plugin sdk-path` for `WebTransport` and `TransportRegistration` types.
- Note built-in recovery safety: if a package transport fails on plugin management URLs (`/api/plugins`, `/api/plugins/patches`, `/api/plugins/events`, `/api/plugins/:id[/enabled|replacement|client|restart]`), Codex Deck falls back to the underlying layer automatically.
- Inspect live status, logs, and docs via `GET /api/plugins`, `GET /api/plugins/codex-deck.transport/logs`, `GET /doc/plugins/codex-deck.transport`, and `GET /doc/plugins/codex-deck.transport/config`.
- Never edit plugin registry files directly, never suggest `?safeMode=1` unless recovery is needed, and never trigger Fix dangling automatically.
