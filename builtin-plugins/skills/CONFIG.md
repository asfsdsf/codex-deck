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
- **HTTP API** (mutating — confirm with the user first):
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.skills/enabled` with `{"enabled":true|false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.skills/replacement` with `{"with":"<replacementId>"}` or `{"with":null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.skills` / `codex-deck plugin disable codex-deck.skills`
  - `codex-deck plugin replace codex-deck.skills <replacementId>` / `codex-deck plugin restore codex-deck.skills`

## HTTP API & `curl` Examples

`codex-deck.skills` is client-only: it registers **no** exposed RPC services (`ctx.provide`) and **no** custom plugin HTTP routes (`/api/plugins/codex-deck.skills/routes/*`). Use `<origin>` (the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes):

```bash
# Check plugin status/state, logs, and active patches (read-only)
curl -s "<origin>/api/plugins"
curl -s "<origin>/api/plugins/codex-deck.skills/logs"
curl -s "<origin>/api/plugins/patches"

# List skills and parse errors for a session or local workflow project (read-only)
curl -s "<origin>/api/sessions/<sessionId>/skills"
curl -s "<origin>/api/workflow-project/<workflowKey>/skills"

# Mutating — require explicit user confirmation before running:
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"path":"/path/to/SKILL.md","enabled":false}' \
  "<origin>/api/sessions/<sessionId>/skills/config"
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"enabled":true}' "<origin>/api/plugins/codex-deck.skills/enabled"
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"with":null}' "<origin>/api/plugins/codex-deck.skills/replacement"
```

## AI Assistant Guidance & Safety

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- **Confirm mutations**: Always ask the user to confirm the target skill path/scope or plugin change before toggling skill state (`POST .../skills/config`), toggling plugin enablement/replacement, or editing `plugins.patch.jsonc`.
- Verify active plugin state with `GET <origin>/api/plugins`, `<origin>/doc/plugins/codex-deck.skills`, or `codex-deck plugin list --all`.
- Verify per-skill `enabled` state with `GET <origin>/api/sessions/<sessionId>/skills` after toggling.
- Never edit `plugin-registry.json` manually, never expose secrets or ask for API keys/tokens in chat, and never trigger `fixDanglingTurns` ("Fix dangling") automatically.
