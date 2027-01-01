# Left pane (`codex-deck.left-pane`)

Built-in layout plugin that renders Codex Deck's collapsible, resizable left navigation sidebar around primary workspace views and sidebar slots.

- **ID**: `codex-deck.left-pane` (UUID: `a70c6e21-a2eb-416a-9933-62aa863c7268`)
- **Required**: Optional (`canDisable: true`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (client-only; no server module)

## What it does

- Registers the `"left"` side layout via `ctx.layouts.register("left", { component: LeftPane })`.
- Renders the primary view switcher (`entries` contributed by left-pane plugins such as Terminal, Codex Sessions, Running, Workflow, SpriteCubby, and installed packages) in expanded segmented or collapsed icon rail mode.
- Hosts shell header chrome (`connection`, `home` picker, `machine`, optional `controls`), the active view body (`children`), the `app.sidebar` slot (`footer`), `PaneMore` (browse/create left-pane plugins), `Plugins` and `Settings` buttons, and an `AiButton` / `PaneAiButton` (pointing to `/doc/panes/left` or the active pane's doc path).
- Provides a vertical drag resize handle (`aria-label="Resize left pane"`, mobile touch grip) and collapsed rail quick actions (New / Search).
- Preloaded during initial boot (`initialBuiltinSnapshot`) so navigation remains reachable while the server plugin snapshot loads.

## UI & Server Surfaces

- **Layout (`ctx.layouts.register`)**:
  - Side: `"left"` (patch address: `layout.left:codex-deck.left-pane/layout`, default priority: `0`)
  - Component: `LeftPane` (`builtin-plugins/left-pane/left-pane.tsx`), receiving `LeftPaneProps` (`collapsed`, `width`, `entries`, `activeKey`, `connection`, `home`, `machine`, `controls`, `railActions`, `children`, `footer`).
  - Replacement behavior: when a package registers `ctx.layouts.register("left", ...)` with higher priority (or wins a tie), the shell mounts it inside `PackagePane` with collapse, AI, More menu, and resize chrome.
- **AI doc path**: `/doc/panes/left` (for shell navigation) and `/doc/plugins/codex-deck.left-pane`
- **Slots / commands / settings pages / server routes**: None registered directly by this plugin (renders `app.sidebar` slot passed as `footer` by the shell).

## AI Assistant Guidance

- Use `GET /doc/panes/left` and `GET /api/plugins` to inspect all active left-pane tabs (`pane.left:<pluginId>/<paneId>`), sidebar slots (`app.sidebar`, `session-list.status`, `session-list.row-badges`, `session-list.search-result`), and menus (`session-row`, `project-group`).
- Clarify that `codex-deck.left-pane` draws the outer sidebar frame, while individual tabs (like `codex-deck.sessions`, `codex-deck.terminal`, `codex-deck.workflow`) are separate plugins.
- If `codex-deck.left-pane` is disabled or hidden, the shell hides the left sidebar and shows a fallback Plugins button in the conversation header so the user can recover.
- Never modify registry files directly and never run Fix dangling automatically.
