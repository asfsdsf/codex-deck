# Sessions (`codex-deck.sessions`)

Browse, group, filter, search, and manage Codex conversations in the left pane.

- **ID**: `codex-deck.sessions` (`5b82cebe-825b-4d82-b504-d498e1c439c0`)
- **Status**: Required (`canDisable: false`, `replaceable: true`)
- **Default enabled**: `true`
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None
- **Source**: `builtin` (`hasClient: true`)

## What it does

- Renders the virtualized conversation list (`SessionList`) for the active Codex home, with inline rename, pin/unpin, read/unread receipt toggles, hover preview cards, archive, and delete confirmation.
- Supports substring filtering across session title, project name/path, session ID, organization label, and workflow role, plus deep history search (`onDeepSearch`) via `Deep` / `Enter`.
- **New** and **New session here** open the blank session canvas. `NewSessionPopover` lets the user choose a custom path or a recent project there. The first send creates the thread in the selected local checkout or a new worktree. Terminal and workflow creation keep their toolbar forms.
- Exposes extension slots and menus so other built-ins (such as `codex-deck.session-process` and `codex-deck.deep-search`) can enrich session rows.

## UI & Server Surfaces

- **Left pane**: `id: "sessions"`, title `"Codex"`, `order: -10` (`pane.left:codex-deck.sessions/sessions`), AI doc `/doc/plugins/codex-deck.sessions`.
- **Slots consumed**:
  - `session-list.status` — custom per-row status indicator (e.g. `codex-deck.session-process`).
  - `session-list.row-badges` — extra badges rendered on session rows.
  - `session-list.search-result` — matched message snippets under deep-search rows (e.g. `codex-deck.deep-search`).
- **Menus consumed**: `session-row`, `project-group`.
- **Services & HTTP routes**: None under `<origin>/api/plugins/codex-deck.sessions/routes/*` and no exposed RPC services; session data uses core endpoints (`<origin>/api/sessions`, `<origin>/api/sessions/stream`, `<origin>/api/sessions/search`, `<origin>/api/sessions/delta`, `<origin>/api/sessions/:id/exists`, `<origin>/api/sessions/:id`).

## AI Assistant Guidance

All HTTP URLs below use `<origin>` (the dynamic Codex Deck server URL from `/doc`); append `?codexHome=<id>` for secondary Codex homes.

- Read live plugin metadata and docs via `GET <origin>/api/plugins`, `<origin>/doc/plugins/codex-deck.sessions`, and `<origin>/doc/plugins/codex-deck.sessions/config`.
- Inspect sessions with `GET <origin>/api/sessions` and `GET <origin>/api/sessions/search?query=<text>` (plus optional `&includeAttachedThreads=true`), or explain how to switch Codex homes using the home picker.
- **Safety guardrails**:
  - Never trigger `POST <origin>/api/sessions/:id/fix-dangling` automatically or in background scripts; Fix dangling is manual-only via the UI button.
  - Never hand-edit `<home>/codex-deck/plugin-registry.json` or session `.jsonl` files.
