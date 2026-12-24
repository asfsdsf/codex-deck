# Workflow notifications (`codex-deck.workflow-notifications`)

Send push alerts to opted-in devices when a workflow completes or fails.

- **ID**: `codex-deck.workflow-notifications`
- **Required**: Optional (`canDisable: true`)
- **Default enabled**: Yes (inherits disabled state if `codex-deck.notifications` was previously disabled, via `splitFrom: "codex-deck.notifications"`)
- **Homes**: `codex`
- **Dependencies**: `codex-deck.notifications`, `codex-deck.workflow`
- **Scope**: `home`
- **Source**: `builtin`

## What it does
- Runs solely on the server (`hasClient: false`) and bridges workflow state changes to `codex-deck.notifications`.
- Skips polling `workflow.list()` unless `notifications.hasDevices()` returns `true` for the current Codex home, avoiding unnecessary workflow reads when no devices are subscribed.
- Records a baseline status map on plugin startup and on every `codex-deck.notifications/devices-changed` event (pruning deleted workflow keys) so pre-existing workflow states never trigger retroactive alerts.
- Listens for `workflow/changed` events and calls `notifications.notify({ category, workflow })` whenever a known workflow transitions to `"completed"` or `"failed"`.

## UI & Server Surfaces
- **Client UI**: None (`hasClient: false`; registers no panes, views, settings pages, slots, components, commands, or file viewers).
- **Injected services**: `workflow`, `codex-deck.notifications`.
- **Provided services**: None.
- **Plugin HTTP routes** (`/api/plugins/codex-deck.workflow-notifications/routes/*`): None.

## AI Assistant Guidance
- Inspect plugin status and dependency state at `/doc/plugins/codex-deck.workflow-notifications` and `/doc/plugins/codex-deck.workflow-notifications/config` (append `?codexHome=<id>` for secondary Codex homes).
- If a user reports missing workflow alerts, verify all three pieces:
  1. `codex-deck.workflow-notifications`, `codex-deck.workflow` (`/doc/plugins/codex-deck.workflow`), and `codex-deck.notifications` (`/doc/plugins/codex-deck.notifications`) are all enabled.
  2. At least one device is subscribed in **Settings → Notifications**.
  3. The device has `completed` and/or `failed` categories enabled (`completed` / `failed` in `Preferences`).
- Never edit `<home>/codex-deck/plugin-registry.json` directly or trigger Fix dangling automatically.
