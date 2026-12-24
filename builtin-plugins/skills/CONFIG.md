# Configuring Skills (`codex-deck.skills`)

## Where settings live

- **Plugin config (`/api/plugins/codex-deck.skills/config`)**: No standalone plugin config keys exist; `codex-deck.skills` uses no `config.toml`, `localStorage`, Settings UI page, or plugin secrets.
- **Per-skill enabled state**: Managed by Codex CLI through `codex app-server` (`skills/config/write`), updated from the Skills right pane or `POST /api/sessions/:id/skills/config` (and `POST /api/workflow-project/:key/skills/config` in local mode).
- **Declarative plugin & UI overrides**: Controlled via `plugins.patch.jsonc` (home or global `codex-deck/plugins.patch.jsonc`) or `/api/plugins/patches`.

## Supported Options

### Codex skill toggle payload (`POST /api/sessions/:id/skills/config`)

| Field | Type | Required | Effect |
| --- | --- | --- | --- |
| `path` | `string` | Yes | Skill path returned by `GET /api/sessions/:id/skills` |
| `enabled` | `boolean` | Yes | Enables or disables the skill in Codex CLI config |

### `plugins.patch.jsonc` targets

| Address | Supported keys | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.skills"]` | `enabled` (`boolean`), `replaceWith` (`string \| null`) | `enabled: true` | Enable/disable or replace the built-in |
| `ui["pane.right:codex-deck.skills/skills"]` | `hidden`, `order`, `priority`, `title` | `order: 40`, `title: "Skills"` | Hide, reorder, or rename the right-pane tab |
| `ui["command:codex-deck.skills/skills"]` | `hidden`, `order`, `priority`, `title` | `title: "Skills"` | Hide or rename the `skills` command |

## Enable, Disable, and Replacement

- `codex-deck.skills` is optional (`canDisable: true`) and replaceable (not in `PROTECTED_PLUGINS`).
- **HTTP API**:
  - Enable/disable: `POST /api/plugins/codex-deck.skills/enabled` with `{"enabled":true|false}`
  - Replace/restore: `POST /api/plugins/codex-deck.skills/replacement` with `{"with":"<packageId>"}` or `{"with":null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.skills` / `codex-deck plugin disable codex-deck.skills`
  - `codex-deck plugin replace codex-deck.skills <packageId>` / `codex-deck plugin restore codex-deck.skills`

## Verification & Safety

- Verify active plugin state with `GET /doc/plugins/codex-deck.skills` or `codex-deck plugin list --all`.
- Verify per-skill `enabled` state with `GET /api/sessions/<sessionId>/skills` after toggling.
- Never edit `plugin-registry.json` manually; use the HTTP endpoints or `codex-deck plugin` CLI so file locks and patch precedence are respected.
