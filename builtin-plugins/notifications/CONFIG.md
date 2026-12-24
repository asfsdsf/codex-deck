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

## Exposed RPC Service API (HTTP)

`codex-deck.notifications` exposes service `codex-deck.notifications` via `POST <origin>/api/plugins/services/codex-deck.notifications/<method>` with `-H "Content-Type: application/json"` and JSON body `{"params": {...}}` (`<origin>` is the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes). Synchronous calls return HTTP `200` `{"done":true,"result":...}`; long-running calls return HTTP `202` `{"done":false,"jobId":"<id>"}` (poll `GET <origin>/api/plugins/jobs/<jobId>`, cancel with `DELETE`).

| Method | `params` shape | Effect |
| --- | --- | --- |
| `publicKey` | `{}` | Read-only. Returns the home's VAPID public key string (generates keys on first call). |
| `status` | `{"endpoint":"https://..."}` | Read-only. Returns stored `{ approval, question, completed, failed }` preferences for a browser push endpoint, or `null`. |
| `enable` | `{"subscription":{"endpoint":"https://...","keys":{"auth":"<base64url-16B>","p256dh":"<base64url-65B>"}},"preferences":{"approval":bool,"question":bool,"completed":bool,"failed":bool},"machine"?:string}` | **Mutating — confirm with user first.** Registers/updates a browser push subscription (max 64 devices per home; allowed push hosts only). |
| `disable` | `{"endpoint":"https://..."}` | **Mutating — confirm with user first.** Removes a device push subscription. |
| `test` | `{"endpoint":"https://..."}` | **Mutating (sends push) — confirm with user first.** Sends a test push alert to an already-enabled device. |

```bash
# Read VAPID public key
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.notifications/publicKey" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

# Check subscription preferences for a known browser push endpoint
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.notifications/status" \
  -H "Content-Type: application/json" \
  -d '{"params":{"endpoint":"https://fcm.googleapis.com/fcm/send/<token>"}}'

# Check plugin state in host
curl -sS "<origin>/api/plugins"
```

## Enable, Disable, and Replacement
- **Can disable**: Yes (`canDisable: true`). Note that `codex-deck.workflow-notifications` depends on `codex-deck.notifications` and will be blocked if this plugin is disabled.
- **Replaceable**: Yes (`replaceable: true` — not in `PROTECTED_PLUGINS`).
- **HTTP**:
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.notifications/enabled` with `{"enabled":true|false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.notifications/replacement` with `{"with":"<replacementId>"|null}`
- **CLI**: `codex-deck plugin enable codex-deck.notifications` / `codex-deck plugin disable codex-deck.notifications`
- **Replace / Restore**: `codex-deck plugin replace codex-deck.notifications <replacementId>` / `codex-deck plugin restore codex-deck.notifications`

## Verification & Safety
- **AI Assistant API-first rule**: Prefer calling the documented HTTP / RPC endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when browser-only actions (such as granting `Notification.requestPermission()` or creating a browser `PushSubscription`) are required.
- Verify plugin status via `GET <origin>/api/plugins`, VAPID readiness via `POST <origin>/api/plugins/services/codex-deck.notifications/publicKey`, and inspect `/doc/plugins/codex-deck.notifications`.
- Never inspect, log, or paste VAPID private keys or browser push `keys.auth` / `keys.p256dh` values, and never hand-edit `plugin-registry.json` or `plugin-data/codex-deck.notifications/`.
