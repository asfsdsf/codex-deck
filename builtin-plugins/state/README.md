# App state and actions (`codex-deck.state`)

Built-in shell-part plugin that registers the shipped application state and action controller for session selection, home switching, navigation, and message sending.

- **ID**: `codex-deck.state` (UUID: `36694532-f038-49dd-84e5-934fab8be2c6`)
- **Required**: Yes (`canDisable: false`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (client-only; no server module)

## What it does

- Registers the baseline `ctx.app` controller (`id: "controller"`) delegating to the shell's default `DeckAppState` and `DeckAppActions`.
- Exposes observable shell state (`homeId`, `homeKind`, `origin`, `connection`, `visible`, `centerView`, `sessions`, `loadingSessions`, `selectedSessionId`, `homes`, `activeTurn`, `sendingMessage`, `stoppingTurn`, `model`, `effort`, `collaborationMode`, `interactionError`) to plugins via `ctx.app.state`.
- Lets package controllers transform `DeckAppState` (`transformState`) and wrap or override `DeckAppActions` (`selectSession`, `createSession`, `selectHome`, `selectCenterView`, `sendMessage`, `stopTurn`, `setInteractionError`, and `navigate.{session, pane, view, settings}`).
- Enforces fail-closed safety on `sendMessage` and `createSession` wrappers (errors return `false` rather than falling through) while falling back to inner actions for other handlers.

## UI & Server Surfaces

- **App controller (`ctx.app.register`)**:
  - ID: `controller` (patch address: `app:codex-deck.state/controller`, default priority: `0`)
  - Hooks: `actions(next, { getState })` and/or `transformState(state)` (`AppControllerRegistration`).
  - Client consumer APIs: `ctx.app.state.get()`, `ctx.app.state.subscribe(listener)`, and `ctx.app.actions.*`.
  - Composition order (`composition-runtime.ts`): `transformState` runs lowest-priority first (highest priority has final say); `actions` runs highest-priority outermost; ties prefer packages over built-ins, then newest registration.
  - Registration returns a disposer and runs inside the per-home `PluginClientRegistry`.
- **UI panes / views / settings / slots / commands / HTTP routes**: None (shell-part plugin)

## AI Assistant Guidance

- Explain that `codex-deck.state` is a required shell-part (`SHELL_PART_PLUGINS`): package plugins can intercept actions or annotate `DeckAppState` via `ctx.app.register(...)` or `replaces: ["codex-deck.state"]`, while the built-in stays running underneath so un-overridden actions still delegate to the shell.
- Point plugin authors to `codex-deck plugin sdk-path` for `DeckAppState`, `DeckAppActions`, and `AppControllerRegistration` types.
- Inspect live plugin status, composition, logs, and docs via `GET /api/plugins`, `GET /api/plugins/codex-deck.state/logs`, `GET /doc/plugins/codex-deck.state`, and `GET /doc/plugins/codex-deck.state/config`.
- Keep `?safeMode=1` in mind if a third-party `ctx.app` controller disrupts navigation or sending.
- Never manually edit registry files, never expose credentials, and never trigger Fix dangling automatically.
