# Configuring Workflow notifications (`codex-deck.workflow-notifications`)

In the HTTP examples below, `<origin>` is the dynamic Codex Deck server URL from `/doc` (for secondary Codex homes, append `?codexHome=<id>`).

## Where settings live

- **No standalone plugin config**: This plugin has **no `config.toml` keys**, **no `<origin>/api/plugins/codex-deck.workflow-notifications/config` keys**, **no `localStorage` keys**, **no Settings UI page**, and **no plugin secrets**.
- **Alert preferences**: Whether completed or failed workflows trigger device notifications is controlled by the `completed` and `failed` checkboxes in **Settings → Notifications** (`codex-deck.notifications`, both default to `true`).
- **`plugins.patch.jsonc`**: Only plugin-level enablement and replacement apply (it registers no UI contributions).

## Supported Options

No plugin-specific config options exist. Notification delivery and category toggles are inherited from `codex-deck.notifications`, and workflow state transitions come from `codex-deck.workflow`.

### Declarative `plugins.patch.jsonc` targets

- `plugins["codex-deck.workflow-notifications"].enabled`: `boolean`
- `plugins["codex-deck.workflow-notifications"].replaceWith`: `string | null`

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`, `defaultEnabled: true`).
- **Replaceable**: Yes (`replaceable: true` — not in `PROTECTED_PLUGINS`).
- **Dependencies**: Requires both `codex-deck.notifications` and `codex-deck.workflow` to be enabled; disabling either dependency blocks this plugin. Because `splitFrom` is `codex-deck.notifications`, homes that had `codex-deck.notifications` disabled before the split start with this plugin disabled too.
- **HTTP API**:
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.workflow-notifications/enabled` with `{"enabled": true | false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.workflow-notifications/replacement` with `{"with":"<replacementId>"}` or `{"with":null}`
  ```bash
  curl -s -X POST -H "Content-Type: application/json" \
    -d '{"enabled":true}' \
    "<origin>/api/plugins/codex-deck.workflow-notifications/enabled"

  curl -s -X POST -H "Content-Type: application/json" \
    -d '{"with":null}' \
    "<origin>/api/plugins/codex-deck.workflow-notifications/replacement"
  ```
- **Declarative patches**:
  ```bash
  curl -s "<origin>/api/plugins/patches"
  # Supply the current rev from GET /api/plugins/patches when calling PUT:
  curl -s -X PUT -H "Content-Type: application/json" \
    -d '{"scope":"home","rev":"<rev>","text":"{\n  \"plugins\": {\n    \"codex-deck.workflow-notifications\": { \"enabled\": true }\n  }\n}\n"}' \
    "<origin>/api/plugins/patches"
  ```
- **CLI**:
  - `codex-deck plugin enable codex-deck.workflow-notifications` / `codex-deck plugin disable codex-deck.workflow-notifications`
  - `codex-deck plugin replace codex-deck.workflow-notifications <replacementId>` / `codex-deck plugin restore codex-deck.workflow-notifications`

## AI Assistant Guidance

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- **Read-only inspection**:
  ```bash
  curl -s "<origin>/api/plugins"
  curl -s "<origin>/api/plugins/codex-deck.workflow-notifications/logs"
  curl -s "<origin>/doc/plugins/codex-deck.workflow-notifications"
  ```

## Verification & Safety

- Confirm the plugin and its dependencies (`codex-deck.notifications`, `codex-deck.workflow`) are active and not dependency-blocked at `<origin>/doc/plugins/codex-deck.workflow-notifications` or via `GET <origin>/api/plugins`, and inspect logs via `GET <origin>/api/plugins/codex-deck.workflow-notifications/logs`.
- Verify end-to-end delivery by checking device push subscriptions in **Settings → Notifications** (`codex-deck.notifications`) and confirming `codex-deck.workflow` is active.
- Never modify `<home>/codex-deck/plugin-registry.json` manually; use the HTTP API, `codex-deck plugin` CLI, or `plugins.patch.jsonc`. Never reveal secrets or ask users for API keys/tokens in chat.
