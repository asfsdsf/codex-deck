# Configuring Agent and chat workspaces (`codex-deck.workspace-views`)

## Where settings live

`codex-deck.workspace-views` has **no standalone plugin config keys** in `/api/plugins/codex-deck.workspace-views/config` and stores no plugin secrets.

- **Agent & chat home definitions/proxies**: stored in Codex Deck config (`<main home>/codex-deck/config.toml`) and edited via **Settings → Codex homes** / **Current home** tabs.
- **Browser-local workspace state** (`localStorage`):
  - `codex-deck.agents.last-cwd` — last project folder selected per agent ID in `AgentWorkspace`.
  - `codex-deck:session-pins:v1` (scoped per home/provider ID) — pinned session/conversation IDs (`usePinnedListIds`).
- **UI component overrides & replacement**: `plugins.patch.jsonc` (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

`codex-deck.workspace-views` exposes two component addresses in `plugins.patch.jsonc` under `"ui"`:

| Address | Supported keys | Type / Default | Effect |
| --- | --- | --- | --- |
| `component:codex-deck.workspace-views/app.agent-workspace` | `hidden` | `boolean` (default `false`) | Hides the ACP agent workspace view |
| `component:codex-deck.workspace-views/app.agent-workspace` | `priority` | `number` | Controls layering precedence with replacement components |
| `component:codex-deck.workspace-views/app.chat-workspace` | `hidden` | `boolean` (default `false`) | Hides the chat provider workspace view |
| `component:codex-deck.workspace-views/app.chat-workspace` | `priority` | `number` | Controls layering precedence with replacement components |

## Enable, Disable, and Replacement

- **Can disable**: No (`canDisable: false`). Calling `POST /api/plugins/codex-deck.workspace-views/enabled` with `{"enabled":false}` or `codex-deck plugin disable codex-deck.workspace-views` is rejected.
- **Replaceable**: Yes (`replaceable: true`). A package declaring `"replaces": ["codex-deck.workspace-views"]` can replace `app.agent-workspace` and/or `app.chat-workspace`:
  - `codex-deck plugin replace codex-deck.workspace-views <packageId>` / `codex-deck plugin restore codex-deck.workspace-views`
  - `POST /api/plugins/codex-deck.workspace-views/replacement` with `{"with":"<packageId>"|null}`
  - Or `"plugins": { "codex-deck.workspace-views": { "replaceWith": "<packageId>" } }` in `plugins.patch.jsonc`
  - Shell-part built-ins keep running part-by-part under replacement, so replacing one workspace leaves the other intact.

## Verification & Safety

- Verify active plugins and patches via `GET /api/plugins` or `GET /api/plugins/patches`.
- Never write directly to plugin registry files on disk or reveal API keys/tokens configured for chat providers or agents.
