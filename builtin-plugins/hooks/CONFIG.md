# Configuring Hooks (`codex-deck.hooks`)

## Where settings live

- **Plugin config (`/api/plugins/codex-deck.hooks/config`)**: No standalone plugin config keys exist; `codex-deck.hooks` uses no `config.toml`, `localStorage`, Settings UI page, or plugin secrets.
- **Hook enablement and trust**: Persisted by Codex CLI via `codex app-server` `config/batchWrite` (key path `hooks.state` with `mergeStrategy: "upsert"` and `reloadUserConfig: true`), updated through the Hooks pane or `POST /api/plugins/codex-deck.hooks/routes/sessions/:id/hooks/config`.
- **Declarative plugin & UI overrides**: Controlled via `plugins.patch.jsonc` or `/api/plugins/patches`.

## Supported Options

### Hook state update payload (`POST /api/plugins/codex-deck.hooks/routes/sessions/:id/hooks/config`)

Body: `{"updates": [{ "key": string, "enabled"?: boolean, "trustedHash"?: string | null }]}`

| Field | Type | Effect |
| --- | --- | --- |
| `key` | `string` | Required hook key from `GET .../hooks` |
| `enabled` | `boolean` | Enables or disables the hook (UI disables toggling when `isManaged: true`) |
| `trustedHash` | `string \| null` | Sets `trusted_hash` to match `currentHash` when trusting a new/modified hook |

### `plugins.patch.jsonc` targets

| Address | Supported keys | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.hooks"]` | `enabled` (`boolean`), `replaceWith` (`string \| null`) | `enabled: true` | Enable/disable or replace the built-in |
| `ui["pane.right:codex-deck.hooks/hooks"]` | `hidden`, `order`, `priority`, `title` | `order: 50`, `title: "Hooks"` | Hide, reorder, or rename the right-pane tab |
| `ui["command:codex-deck.hooks/hooks"]` | `hidden`, `order`, `priority`, `title` | `title: "Hooks"` | Hide or rename the `hooks` command |

## Enable, Disable, and Replacement

- `codex-deck.hooks` is optional (`canDisable: true`) and replaceable (not in `PROTECTED_PLUGINS`).
- **HTTP API**:
  - Enable/disable: `POST /api/plugins/codex-deck.hooks/enabled` with `{"enabled":true|false}`
  - Replace/restore: `POST /api/plugins/codex-deck.hooks/replacement` with `{"with":"<packageId>"}` or `{"with":null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.hooks` / `codex-deck plugin disable codex-deck.hooks`
  - `codex-deck plugin replace codex-deck.hooks <packageId>` / `codex-deck plugin restore codex-deck.hooks`

## Verification & Safety

- Verify active state via `GET /doc/plugins/codex-deck.hooks` or `codex-deck plugin list --all`.
- Verify hook configuration changes via `GET /api/plugins/codex-deck.hooks/routes/sessions/<sessionId>/hooks`.
- Never write `trustedHash` for unreviewed hooks without explicit user confirmation, and never edit `plugin-registry.json` directly.
