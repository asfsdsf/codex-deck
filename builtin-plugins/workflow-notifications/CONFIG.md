# Configuring Workflow notifications (`codex-deck.workflow-notifications`)

## Where settings live
- **No standalone plugin config**: This plugin has **no `config.toml` keys**, **no `/api/plugins/codex-deck.workflow-notifications/config` keys**, **no `localStorage` keys**, **no Settings UI page**, and **no plugin secrets**.
- **Alert preferences**: Whether completed or failed workflows trigger device notifications is controlled by the `completed` and `failed` checkboxes in **Settings → Notifications** (`codex-deck.notifications`, both default to `true`).
- **`plugins.patch.jsonc`**: Only plugin-level enablement and replacement apply (it registers no UI contributions).

## Supported Options
No plugin-specific config options exist. Notification delivery and category toggles are inherited from `codex-deck.notifications`, and workflow state transitions come from `codex-deck.workflow`.

### Declarative `plugins.patch.jsonc` targets
- `plugins["codex-deck.workflow-notifications"].enabled`: `boolean`
- `plugins["codex-deck.workflow-notifications"].replaceWith`: `string | null`

## Enable, Disable, and Replacement
- **Can disable**: Yes (`canDisable: true`).
- **Replaceable**: Yes (`replaceable: true` — not in `PROTECTED_PLUGINS`).
- **Dependencies**: Requires both `codex-deck.notifications` and `codex-deck.workflow` to be enabled; disabling either dependency blocks this plugin. Because `splitFrom` is `codex-deck.notifications`, homes that had `codex-deck.notifications` disabled before the split start with this plugin disabled too.
- **HTTP**: `POST /api/plugins/codex-deck.workflow-notifications/enabled` with `{"enabled":true|false}`
- **CLI**: `codex-deck plugin enable codex-deck.workflow-notifications` / `codex-deck plugin disable codex-deck.workflow-notifications`
- **Replace / Restore**: `codex-deck plugin replace codex-deck.workflow-notifications <replacementId>` / `codex-deck plugin restore codex-deck.workflow-notifications`

## Verification & Safety
- Confirm the plugin is active and not dependency-blocked at `/doc/plugins/codex-deck.workflow-notifications` or via `GET /api/plugins`.
- Verify end-to-end delivery by testing device push notifications in **Settings → Notifications** (`codex-deck.notifications`) and checking that `codex-deck.workflow` is active.
- Never modify `<home>/codex-deck/plugin-registry.json` manually; use the HTTP API, `codex-deck plugin` CLI, or `plugins.patch.jsonc`.
