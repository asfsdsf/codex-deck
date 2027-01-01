# SpriteCubby (`codex-deck.spritecubby`)

Run a SpriteCubby pixel office from a local checkout or Git repository, embed it in Codex Deck, and share Codex agent sessions across both apps.

- **ID**: `codex-deck.spritecubby` (`a88fa3b6-2318-40db-8aa3-c5ab35f18727`)
- **Status**: Optional (`canDisable: true`, `replaceable: true`)
- **Default enabled**: `false`
- **Homes**: All / global (`scope: "global"` — one office, settings, secrets, and state shared by every Codex home; each home can enable or disable it)
- **Dependencies**: None (optionally integrates with Codex Drive and `codex-deck.agents` homes when active)
- **Source**: `builtin`

## What it does

- Prepares, builds (if needed), starts, attaches to, updates, and monitors one global SpriteCubby office process via the `globalLease` runner.
- Installs the `codex-deck-bridge` office plugin into `<dataDir>/plugins/codex-deck-bridge` so office Codex agents run through Codex Deck's `codex app-server` (preventing thread writer-lock conflicts) and link sessions back to the Codex pane or ACP agent homes.
- Embeds the office UI in the center pane via an authenticated reverse proxy at `/spritecubby/` (and WebSocket `/spritecubby/ws`), lists office agents in the left pane, and adds a `"Show in office"` toolbar chip above linked conversations.

## UI & Server Surfaces

- **Left pane**: `id: "spritecubby"`, title `"SpriteCubby"`, `order: 40` (`pane.left:codex-deck.spritecubby/spritecubby`), with center `main` office view, AI doc `/doc/plugins/codex-deck.spritecubby`, related guide `/doc/guides/spritecubby`.
- **Settings page**: `id: "spritecubby"`, title `"SpriteCubby"` (`settings:codex-deck.spritecubby/spritecubby`).
- **Slot**: `session.toolbar` (`id: "spritecubby-agent"`, `slot.session.toolbar:codex-deck.spritecubby/spritecubby-agent`).
- **Command**: `id: "spritecubby"` (`"SpriteCubby"` — opens the SpriteCubby left pane).
- **Provided service**: `codex-deck.spritecubby` (browser-exposed: `state`, `saveSettings`, `control`, `checkUpdates`, `embed`, `agents`; server-only: `proxyTarget`).
- **UI push events**: `status`, `updateCheck`.
- **HTTP/WS proxy**: `/spritecubby/` and `/spritecubby/ws` (local/direct connections only; unavailable in remote server mode).
- **Bridge HTTP routes** under `/api/plugins/codex-deck.spritecubby/routes/bridge` (bearer-token protected): `GET /hello`, `POST /threads`, `GET /threads/:id`, `POST /threads/:id/turns`, `POST /threads/:id/interrupt`, `GET /events`.

## AI Assistant Guidance

- Inspect live status and docs via `/doc/plugins/codex-deck.spritecubby`, `/doc/plugins/codex-deck.spritecubby/config`, and `/doc/guides/spritecubby`.
- Query current office state and agents through `POST /api/plugins/services/codex-deck.spritecubby/state` and `.../agents`.
- Before diagnosing missing agents or sessions, check whether the office is `running`, whether `bridge.connected` is `true`, and whether the agent's Codex home or agent home is registered in Codex Deck.
- **Safety guardrails**: Never read, print, or ask for `office-token`, `embed-key`, `bridge-token`, or `connection.json` contents; never modify `plugin-registry.json` or `secrets.json` directly.
