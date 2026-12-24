# Workspaces (`codex-deck.workspaces`)

Save the active center view, project filter, selected item, session list options, and pane layout as named presets, and switch between them from the sidebar.

- **ID:** `codex-deck.workspaces` (UUID `10d3fd7b-8adc-4fd6-bf22-830d6f7b16e5`)
- **Required / Optional:** Optional (`canDisable: true`, replaceable)
- **Default enabled:** `true` (`splitFrom: "codex-deck.sessions"`)
- **Homes:** `codex`
- **Dependencies:** `codex-deck.sessions`
- **Source:** `builtin` (client-only)

## What it does

- Captures and restores named workspace layouts (`WorkspacePreset`) via `WorkspaceContext` (`web/app/codex-deck-app.tsx`): center `view` (`"session" | "terminal" | "workflow"`), `project`, selected `item`, pane widths (`left`, `right`, `composer`), `leftHidden` / `rightHidden`, right-pane `tool` and `secondary` split mode, split `fraction` (clamped `0.2`–`0.8`), and `list` (`SessionListViewOptions`).
- Falls back safely when restoring if a saved item or project no longer exists (selecting a matching project item or resetting cleanly) or if a right-pane tool is unavailable (falling back to `"home"`).
- Provides **Settings → Workspaces** to create, apply, update (overwrite with the current layout), and delete presets (unique non-empty names up to 64 characters).
- Displays a **Switch workspace** dropdown at the bottom of the left sidebar whenever at least one preset is saved for the current scope.
- Persists presets per Codex home and connection scope in browser `localStorage` via `ctx.state`, and automatically migrates legacy presets saved under `codex-deck.sessions` (`layouts.v1.`).

## UI & Server Surfaces

- **Settings page:** Title `"Workspaces"`, order `5` (registration ID defaults to `codex-deck.workspaces`, patch address `settings:codex-deck.workspaces/codex-deck.workspaces`).
- **Command:** `workspaces` — title `"Workspaces"`, opens Settings (`command:codex-deck.workspaces/workspaces`).
- **Slot:** `app.sidebar` — piece ID `workspaces`, title `"Workspaces"` (`slot.app.sidebar:codex-deck.workspaces/workspaces`), rendering `WorkspaceSwitcher`.
- **Services & HTTP routes:** None (client-only built-in; no server module in `builtin-plugins/server.ts`, no exposed RPC services, and no `/routes/*` endpoints).

## AI Assistant Guidance

All HTTP URLs below use `<origin>` (the dynamic Codex Deck server URL from `/doc`); append `?codexHome=<id>` for secondary Codex homes.

- Help users save or switch layouts by directing them to **Settings → Workspaces** (or the `/workspaces` command, which opens Settings) and the **Switch workspace** selector in the left sidebar (visible once at least one preset exists).
- Explain that presets are browser- and scope-local (`localStorage`), so layouts saved in one browser or machine scope do not sync to other browsers or devices.
- Inspect plugin state and docs via `GET <origin>/api/plugins`, `GET <origin>/doc/plugins/codex-deck.workspaces`, and `GET <origin>/doc/plugins/codex-deck.workspaces/config`.
- **Guardrails:** Never edit `plugin-registry.json` manually, never trigger Fix dangling automatically, and never alter `codex-deck.plugin-state/...` keys in `localStorage` without user confirmation.
