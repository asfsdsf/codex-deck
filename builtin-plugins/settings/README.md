# Settings (`codex-deck.settings`)

Provides the Settings modal (`app.settings`) for editing Codex Deck configuration, per-home overrides, browser appearance, and plugin settings pages.

- **ID**: `codex-deck.settings`
- **Status**: Required (`canDisable: false`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (scope: `home`)

## What it does

- Renders the Settings dialog (`ConfigModal` via `web/components/config-modal.tsx`) across all home kinds.
- Exposes **Main settings** sections: `general`, `appearance`, `hover` (Floating tip), `translation`, `proxy`, `homes` (Codex homes, ACP agents, and chat providers), `remote`, `updates`, and `advanced`, plus built-in plugin settings pages (`ctx.settings.register`).
- Exposes a **Current home** scope tab when viewing a non-main Codex home (`translation_*` and `[proxy]` overrides plus package plugin settings pages), a chat provider (`provider-proxy`), or an ACP agent home (`agent-general`, `agent-proxy`, `agent-env`).
- Tracks unsaved drafts across tabs and warns before discarding nested edits or navigating away via the assistant.

## UI & Server Surfaces

- **Registered component** (`ctx.components`):
  - `app.settings` — lazy-loaded `web/components/config-modal.tsx`
- **Consumed plugin contributions**: mounts plugin-registered settings pages (`useSettingsPages()`).
- **Server routes**: None (no backend in `builtin-plugins/server.ts`; the Settings UI calls core endpoints such as `/api/codex-deck/config`, `/api/codex-deck/config/homes/:homeId`, and plugin `/api/plugins/<id>/config`).
- **Provided/injected services**: None.

## AI Assistant Guidance

- Read live plugin metadata via `/doc/plugins/codex-deck.settings` and `/doc/plugins/codex-deck.settings/config`.
- Direct users requesting Codex Deck server, proxy, translation, home, or appearance changes to the relevant **Settings** section or inspect `/api/codex-deck/config` and `/doc/settings`.
- Never manually edit Codex Deck's internal plugin registry files on disk; use `/api/plugins/...` or `codex-deck plugin` CLI commands for plugin changes, and never trigger Fix dangling automatically.
