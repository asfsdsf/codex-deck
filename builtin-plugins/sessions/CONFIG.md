# Configuring Sessions (`codex-deck.sessions`)

## Where settings live

`codex-deck.sessions` has **no standalone plugin config keys** (`/api/plugins/codex-deck.sessions/config` is unused) and **no `config.toml` keys**.

- **List view & pin preferences**: Stored per browser in `localStorage`.
- **UI & replacement overrides**: Configured declaratively in `<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`.

## Supported Options

### Browser `localStorage` keys (`kind = "session"`)

| Key | Contents | Defaults |
| --- | --- | --- |
| `codex-deck:session-list-view:v1` | JSON `{ groupBy, sortBy, show, density, includeSideChats }` | `groupBy: "project"` (`"project"` \| `"date"` \| `"none"`), `sortBy: "activity"` (`"activity"` \| `"created"`), `show: "all"` (`"all"` \| `"unread"` \| `"running"` \| `"waiting"`), `density: "compact"` (`"compact"` \| `"comfortable"`), `includeSideChats: false` |
| `codex-deck:session-list-collapsed:v1` | JSON array of collapsed group keys | `[]` |
| `codex-deck:session-pins:v1` | JSON array of pinned session IDs | `[]` |

*(When `SessionList` is reused for `conversation`, `terminal`, or `workflow` lists, it stores separate keys under `codex-deck:<kind>-list-view:v1`, `codex-deck:<kind>-list-collapsed:v1`, and `codex-deck:<kind>-pins:v1`.)*

### Declarative `plugins.patch.jsonc` addresses

- `ui["pane.left:codex-deck.sessions/sessions"]` — supports `hidden` (boolean), `order` (number), `priority` (number), and `title` (non-empty string).
- `plugins["codex-deck.sessions"].replaceWith` — plugin ID to run instead of `codex-deck.sessions`, or `null` to restore.

## Enable, Disable, and Replacement

- **Disable (`canDisable: false`)**: `codex-deck.sessions` is **required** and cannot be disabled. `POST /api/plugins/codex-deck.sessions/enabled` with `{"enabled":false}` and `codex-deck plugin disable codex-deck.sessions` are rejected.
- **Replace (`replaceable: true`)**: Can be replaced by an installed plugin declaring `"replaces": ["codex-deck.sessions"]`:
  - HTTP: `POST /api/plugins/codex-deck.sessions/replacement` with `{"with":"<plugin-id>"}` (or `{"with":null}` to restore).
  - CLI: `codex-deck plugin replace codex-deck.sessions <plugin-id>` / `codex-deck plugin restore codex-deck.sessions`.

## Verification & Safety

- Verify active composition and UI overrides via `/doc/plugins/codex-deck.sessions`, `/doc/plugins/codex-deck.sessions/config`, or `codex-deck plugin list --all`.
- Do not edit `<home>/codex-deck/plugin-registry.json` directly; use the HTTP API, CLI, or `codex-deck plugin patch set` for `plugins.patch.jsonc`.
