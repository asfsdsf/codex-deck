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

## Exposed RPC Service API & Custom HTTP Routes

`<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` for secondary Codex homes).

### Exposed RPC service (`hooks`)

Invoke via `POST <origin>/api/plugins/services/hooks/<method>` with `-H "Content-Type: application/json"` and `{"params": {...}}` (`200 {"done":true,"result":...}` or `202 {"done":false,"jobId":"<id>"}` polled via `GET <origin>/api/plugins/jobs/<jobId>`):

| Method | `params` shape | Effect |
| --- | --- | --- |
| `list` | `{"threadId":"<sessionId>"}` | Read-only. Lists discovered hooks and current enabled/trust status for the session's project directory. |
| `runs` | `{"threadId":"<sessionId>"}` | Read-only. Lists recent hook execution runs for the thread. |

### Custom HTTP routes (`/api/plugins/codex-deck.hooks/routes/...`)

- `GET <origin>/api/plugins/codex-deck.hooks/routes/sessions/<sessionId>/hooks` — list hooks for a session's project.
- `GET <origin>/api/plugins/codex-deck.hooks/routes/workflow-project/<workflowKey>/hooks` — list hooks for a workflow project.
- `GET <origin>/api/plugins/codex-deck.hooks/routes/threads/<threadId>/hook-runs` — list hook run records for a thread.
- `POST <origin>/api/plugins/codex-deck.hooks/routes/sessions/<sessionId>/hooks/config` *(mutating — confirm with user before writing `trustedHash` or changing hook state)* — body `{"updates":[{"key":"...","enabled":true,"trustedHash":"..."}]}`.
- `POST <origin>/api/plugins/codex-deck.hooks/routes/workflow-project/<workflowKey>/hooks/config` *(mutating — confirm with user first)* — same body shape for a workflow project.

```bash
# List hooks via RPC service or HTTP route
curl -sS -X POST "<origin>/api/plugins/services/hooks/list" \
  -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<sessionId>"}}'

curl -sS "<origin>/api/plugins/codex-deck.hooks/routes/sessions/<sessionId>/hooks"

# Update hook enabled state (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/codex-deck.hooks/routes/sessions/<sessionId>/hooks/config" \
  -H "Content-Type: application/json" \
  -d '{"updates":[{"key":"<hookKey>","enabled":true}]}'
```

## Enable, Disable, and Replacement

- `codex-deck.hooks` is optional (`canDisable: true`) and replaceable (not in `PROTECTED_PLUGINS`).
- **HTTP API**:
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.hooks/enabled` with `{"enabled":true|false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.hooks/replacement` with `{"with":"<packageId>"}` or `{"with":null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.hooks` / `codex-deck plugin disable codex-deck.hooks`
  - `codex-deck plugin replace codex-deck.hooks <packageId>` / `codex-deck plugin restore codex-deck.hooks`

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP / RPC endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify active state via `GET <origin>/api/plugins`, `GET <origin>/doc/plugins/codex-deck.hooks`, or `codex-deck plugin list --all`.
- Verify hook configuration changes via `GET <origin>/api/plugins/codex-deck.hooks/routes/sessions/<sessionId>/hooks`.
- Never write `trustedHash` for unreviewed hooks without explicit user confirmation, and never edit `plugin-registry.json` directly.
