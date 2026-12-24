# Configuring Terminal (`codex-deck.terminal`)

## Where settings live

`codex-deck.terminal` has **no standalone plugin config keys** (`/api/plugins/codex-deck.terminal/config` is unused) and **no `config.toml` keys**.

- **Viewport & list preferences**: Stored per browser in `localStorage`.
- **Runtime persistence**: Terminal snapshots, bindings, and session indexes are managed automatically under `<codex-home>/codex-deck/terminal/` (`state/`, `bindings/`, `session-index/`).
- **Enablement & UI overrides**: Stored in `<home>/codex-deck/plugin-registry.json` and `plugins.patch.jsonc`.

## Supported Options

### Browser `localStorage` keys

| Key | Type / Range | Default | Effect |
| --- | --- | --- | --- |
| `codex-deck:terminal-font-size` | Integer `10`–`20` | `13` | Font size (px) in the xterm.js terminal view |
| `codex-deck:terminal-height` | Integer `>= 160` | `256` | Live terminal height (px) when sharing the pane with chat cards |
| `codex-deck:terminal-list-view:v1` | JSON `{ groupBy, sortBy, show, density, includeSideChats }` | `groupBy: "project"`, `sortBy: "created"`, `show: "all"`, `density: "compact"` | Terminal list grouping/density |
| `codex-deck:terminal-list-collapsed:v1` | JSON string array | `[]` | Collapsed project/date groups |
| `codex-deck:terminal-pins:v1` | JSON string array | `[]` | Pinned terminal IDs |

### Declarative `plugins.patch.jsonc` addresses

- `ui["pane.left:codex-deck.terminal/terminal"]` — `hidden`, `order`, `priority`, `title`.
- `plugins["codex-deck.terminal"]` — `enabled` (boolean), `replaceWith` (plugin ID or `null`).

## Enable, Disable, and Replacement

- **Can disable (`canDisable: true`)** and **replaceable (`replaceable: true`)**.
- HTTP: `POST /api/plugins/codex-deck.terminal/enabled` with `{"enabled":true|false}`, or `POST /api/plugins/codex-deck.terminal/replacement` with `{"with":"<plugin-id>"|null}`.
- CLI: `codex-deck plugin enable codex-deck.terminal` / `codex-deck plugin disable codex-deck.terminal` / `codex-deck plugin replace codex-deck.terminal <plugin-id>`.
- When disabled, its routes under `/api/plugins/codex-deck.terminal/routes/*` respond with HTTP `503`.

## Verification & Safety

- Verify active state via `/doc/plugins/codex-deck.terminal`, `GET /api/plugins/codex-deck.terminal/routes/terminals`, or `codex-deck plugin list --all`.
- Do not modify `plugin-registry.json` or `<codex-home>/codex-deck/terminal/` files manually.
