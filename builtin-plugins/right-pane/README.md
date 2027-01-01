# Right pane (`codex-deck.right-pane`)

Built-in layout plugin that renders Codex Deck's tabbed, splittable, and fullscreen-capable right workspace dock (`DiffPane` / `RightPane`).

- **ID**: `codex-deck.right-pane` (UUID: `431df711-bd87-4862-b57e-ac9615224593`)
- **Required**: Optional (`canDisable: true`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (client-only; no server module)

## What it does

- Registers the `"right"` side layout via `ctx.layouts.register("right", { component: RightPane })`.
- Hosts tabs contributed by right-pane plugins (`ctx.panes.register("right", ...)`), plus a `"home"` Start tab (`RightPaneGuide` with tool cards and `PaneMore`) and dynamic `file:<path>` preview tabs opened from `"files"`.
- Retains state and scroll position for `"files"` and `"git"` built-in tabs (`RETAINED_PANES`) while other tabs are active.
- Supports side-by-side split panes (`SecondaryPane` with independent mode/file selection and adjustable `0.2`–`0.8` split divider, enabled when width ≥ `560` px or fullscreen), fullscreen mode, horizontal resizing, and per-tab `PaneAiButton` or Start-tab `AiButton` (`/doc/panes/right`).
- Note: in Agent and Chat homes (`nonCodexOrigin`), the shell renders `RightPane` directly rather than `layout.right`.

## UI & Server Surfaces

- **Layout (`ctx.layouts.register`)**:
  - Side: `"right"` (patch address: `layout.right:codex-deck.right-pane/layout`, default priority: `0`)
  - Component: `RightPane` (`builtin-plugins/right-pane/right-pane.tsx`), hosting built-in tabs (`BuiltinRightPaneProps`), package right panes (`PluginMount` with `ViewProps`), `"home"` (`RightPaneGuide`), `EmptyState` (when a tool requires a session and none is selected), and `SecondaryPane` split view.
  - Replacement behavior: when a package registers `ctx.layouts.register("right", ...)` in Codex homes and wins priority, the shell mounts it inside `PackagePane` with collapse, AI, More menu, and resize chrome.
- **AI doc path**: `/doc/panes/right` (Start tab) and `/doc/plugins/codex-deck.right-pane`
- **Panes / settings pages / slots / commands / server routes**: None registered directly by this plugin; it hosts all registered `right` panes (`files`, `git`, `turn-changes`, `tasks`, `running-sessions`, `skills`, `hooks`, `process`, and packages).

## AI Assistant Guidance

- Use `GET /doc/panes/right` and `GET /api/plugins` to inspect all registered right-pane tool tabs, their states, and their `pane.right:<pluginId>/<paneId>` patch addresses.
- Clarify that `codex-deck.right-pane` manages the dock, tabs, split view, and Start guide, while individual tool tabs come from their own plugins.
- In Codex homes, disabling `codex-deck.right-pane` collapses and hides the right sidebar; individual tabs can instead be hidden, renamed, or reordered via `plugins.patch.jsonc`.
- Never modify registry files directly and never trigger Fix dangling automatically.
