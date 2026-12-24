# Configuring Notifications (`codex-deck.notifications`)

## Where settings live
- **Plugin storage (`ctx.storage`) & Settings UI**: This plugin has **no standalone `config.toml` keys**, **no `/api/plugins/codex-deck.notifications/config` schema**, **no `localStorage` keys**, and **no plugin secrets**. Per-device push subscriptions and event-category preferences are stored per Codex home in plugin storage (`subscriptions` and `vapid`) and managed through **Settings → Notifications** or the exposed service methods.
- **Browser permissions & service worker**: Push opt-in requires browser notification permission (`Notification.requestPermission()`) and registers `/deck-push.js` under a SHA-256 scope for `(machine, homeId)`.
- **`plugins.patch.jsonc`**: Supports plugin enablement, replacement, and UI metadata overrides.

## Supported Options

### Per-device notification categories (`Preferences`)
Configured per subscribed browser in **Settings → Notifications** or sent to `POST /api/plugins/services/codex-deck.notifications/enable` inside `params.preferences`:

| Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `approval` | `boolean` | `true` | Send push alerts when Codex requests tool/action approval. |
| `question` | `boolean` | `true` | Send push alerts for pending questions and user-input forms. |
| `completed` | `boolean` | `true` | Send push alerts on `turn/completed` (and completed workflows when `codex-deck.workflow-notifications` is active). |
| `failed` | `boolean` | `true` | Send push alerts on `turn/failed` (and failed workflows when `codex-deck.workflow-notifications` is active). |

### Declarative `plugins.patch.jsonc` targets
- `plugins["codex-deck.notifications"].enabled`: `boolean`
- `plugins["codex-deck.notifications"].replaceWith`: `string | null`
- `ui["settings:codex-deck.notifications/codex-deck.notifications"]`: `{ hidden, order, priority, title }`
- `ui["command:codex-deck.notifications/notifications"]`: `{ hidden, order, priority, title }`

## Enable, Disable, and Replacement
- **Can disable**: Yes (`canDisable: true`). Note that `codex-deck.workflow-notifications` depends on `codex-deck.notifications` and will be blocked if this plugin is disabled.
- **Replaceable**: Yes (`replaceable: true` — not in `PROTECTED_PLUGINS`).
- **HTTP**: `POST /api/plugins/codex-deck.notifications/enabled` with `{"enabled":true|false}`
- **CLI**: `codex-deck plugin enable codex-deck.notifications` / `codex-deck plugin disable codex-deck.notifications`
- **Replace / Restore**: `codex-deck plugin replace codex-deck.notifications <replacementId>` / `codex-deck plugin restore codex-deck.notifications`

## Verification & Safety
- Verify device registration status in **Settings → Notifications** (or via **Send test**, which invokes the `test` service method) and inspect `/doc/plugins/codex-deck.notifications`.
- Never inspect, log, or paste VAPID keys or browser push `keys.auth` / `keys.p256dh` values, and never hand-edit `plugin-registry.json` or `plugin-data/codex-deck.notifications/`.
