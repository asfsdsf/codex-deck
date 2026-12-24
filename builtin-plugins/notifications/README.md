# Notifications (`codex-deck.notifications`)

Send optional browser Web Push notifications when Codex finishes work, fails, or needs an approval or question response.

- **ID**: `codex-deck.notifications`
- **Required**: Optional (`canDisable: true`)
- **Default enabled**: Yes
- **Homes**: `codex`
- **Dependencies**: None
- **Scope**: `home`
- **Source**: `builtin`

## What it does
- Subscribes to per-home plugin bus events: `turn/completed`, `turn/failed`, and `thread/interactions-changed` (when `pending` is true, mapping `kind === "approval"` to `approval` and other interactions to `question`).
- Manages per-home VAPID keys (`vapid`) and up to 64 browser push subscriptions (`subscriptions`) in plugin storage, automatically pruning endpoints that return HTTP `404` or `410`.
- Restricts delivery to `https:` endpoints on allowlisted browser push hosts (`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `push.services.mozilla.com`, `web.push.apple.com`, `*.push.apple.com`, `*.notify.windows.com`) with `redirect: "error"`, `TTL: 300`, and `urgency: "high"`.
- Strips sensitive content: push payloads contain only `{ category, target }` (`home`, `machine`, optional `session` or `workflow`), never prompts, commands, titles, paths, or error details.
- Registers `/deck-push.js` under a per-`(machine, homeId)` SHA-256 scope (`/deck-push/<hash>/`) and handles `#deck-notification=...` deep-link navigation across machines, homes, sessions, and workflows (`navigation.ts`).
- Emits server-side `codex-deck.notifications/devices-changed` and UI push `changed` when devices opt in or out.

## UI & Server Surfaces
- **Settings page**: `Notifications` (id `codex-deck.notifications`, order `6`, requires a secure context and browser `Notification`, `serviceWorker`, and `PushManager` APIs).
- **Command**: `/notifications` (`id: "notifications"` — navigates to Settings).
- **Provided service**: `codex-deck.notifications`
  - Browser-exposed methods (via `POST /api/plugins/services/codex-deck.notifications/<method>`): `publicKey`, `status`, `enable`, `disable`, `test`.
  - Server-only methods (for sibling plugins such as `codex-deck.workflow-notifications`): `notify`, `hasDevices`.
- **Plugin HTTP routes** (`/api/plugins/codex-deck.notifications/routes/*`): None.

## AI Assistant Guidance
- Inspect plugin state and live docs at `/doc/plugins/codex-deck.notifications`, `/doc/plugins/codex-deck.notifications/config`, and `/doc/plugins/codex-deck.notifications/readme` (append `?codexHome=<id>` for secondary Codex homes).
- Help users enable or test push alerts in **Settings → Notifications**; remind them push requires HTTPS or `localhost` (and Home Screen installation on iOS/iPadOS).
- Do not ask for or echo push subscription `auth`/`p256dh` keys or VAPID private keys, and never edit `<home>/codex-deck/plugin-registry.json` or `plugin-data/` files directly.
- Never trigger Fix dangling automatically on a user's behalf.
