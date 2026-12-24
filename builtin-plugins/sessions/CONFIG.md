# Configuring Sessions (`codex-deck.sessions`)

All HTTP URLs below use `<origin>` (the dynamic Codex Deck server URL from `/doc`); append `?codexHome=<id>` when targeting a secondary Codex home.

## Where settings live

`codex-deck.sessions` is client-only (`hasClient: true`, no server module). It has **no standalone plugin config keys** (`GET/PUT <origin>/api/plugins/codex-deck.sessions/config` is unused), **no `config.toml` keys**, **no exposed RPC services** (`ctx.provide`), and **no custom routes** under `<origin>/api/plugins/codex-deck.sessions/routes/*`. Session data uses core server endpoints (`/api/sessions`, `/api/sessions/stream`, `/api/sessions/search`, `/api/sessions/delta`, `/api/sessions/:id/exists`, `/api/sessions/:id`).

- **List view & pin preferences**: Stored per browser in `localStorage`.
- **UI & replacement overrides**: Configured declaratively in `<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`.

## Supported Options

### Browser `localStorage` keys (`kind = "session"`)

| Key | Contents | Defaults |
| --- | --- | --- |
| `codex-deck:session-list-view:v1` | JSON `{ groupBy, sortBy, show, density, includeSideChats }` | `groupBy: "project"` (`"project"` \| `"date"` \| `"none"`), `sortBy: "activity"` (`"activity"` \| `"created"`), `show: "all"` (`"all"` \| `"unread"` \| `"running"` \| `"waiting"`), `density: "compact"` (`"compact"` \| `"comfortable"`), `includeSideChats: false` |
| `codex-deck:session-list-collapsed:v1` | JSON array of collapsed group keys | `[]` |
| `codex-deck:session-pins:v1` (or `codex-deck:session-pins:v1:<encodeURIComponent(homeId)>` for non-main homes) | JSON array of pinned session IDs | `[]` |

*(When `SessionList` is reused for `conversation`, `terminal`, or `workflow` lists, it stores separate keys under `codex-deck:<kind>-list-view:v1`, `codex-deck:<kind>-list-collapsed:v1`, and `codex-deck:<kind>-pins:v1`.)*

### Declarative `plugins.patch.jsonc` addresses

- `ui["pane.left:codex-deck.sessions/sessions"]` — supports `hidden` (boolean), `order` (number), `priority` (number), and `title` (non-empty string).
- `plugins["codex-deck.sessions"].replaceWith` — plugin ID to run instead of `codex-deck.sessions`, or `null` to restore.

## Enable, Disable, and Replacement

- **Disable (`canDisable: false`)**: `codex-deck.sessions` is **required** and cannot be disabled. `POST <origin>/api/plugins/codex-deck.sessions/enabled` with `{"enabled":false}` and `codex-deck plugin disable codex-deck.sessions` are rejected.
- **Replace (`replaceable: true`; mutating — confirm with user first)**: Can be replaced by an installed plugin declaring `"replaces": ["codex-deck.sessions"]`:
  - HTTP: `POST <origin>/api/plugins/codex-deck.sessions/replacement` with `{"with":"<plugin-id>"}` (or `{"with":null}` to restore).
  - CLI: `codex-deck plugin replace codex-deck.sessions <plugin-id>` / `codex-deck plugin restore codex-deck.sessions`.

## HTTP API (`curl`) Examples

Inspect plugin status/state, logs, patches, and session lists:

```bash
curl -s "<origin>/api/plugins"
curl -s "<origin>/api/plugins/codex-deck.sessions/logs"
curl -s "<origin>/api/plugins/patches"
curl -s "<origin>/api/sessions"
curl -s "<origin>/api/sessions/search?query=auth"
```

Mutating calls below require explicit user confirmation before executing:

```bash
# Replace or restore Sessions (confirm with user first)
curl -s -X POST "<origin>/api/plugins/codex-deck.sessions/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":"<plugin-id>"}'

# Update plugins.patch.jsonc using the current rev from GET /api/plugins/patches (confirm with user first)
curl -s -X PUT "<origin>/api/plugins/patches" \
  -H "Content-Type: application/json" \
  -d '{"scope":"home","rev":"<rev>","text":"{\"plugins\":{},\"ui\":{\"pane.left:codex-deck.sessions/sessions\":{\"order\":20}}}"}'
```

## AI Assistant Guidance & Safety

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation (such as reading or changing browser-local `localStorage` list view options).
- Verify active composition and UI overrides via `<origin>/api/plugins`, `<origin>/doc/plugins/codex-deck.sessions`, `<origin>/doc/plugins/codex-deck.sessions/config`, or `codex-deck plugin list --all`.
- **Safety**: Do not edit `<home>/codex-deck/plugin-registry.json` or session `.jsonl` files directly; use the HTTP API, CLI, or `codex-deck plugin patch set` for `plugins.patch.jsonc`. Never trigger `POST <origin>/api/sessions/:id/fix-dangling` automatically — Fix dangling is strictly manual-only via the UI button.
