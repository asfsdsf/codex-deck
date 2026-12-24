# Configuring Drafts (`codex-deck.drafts`)

All HTTP URLs below use `<origin>` (the dynamic Codex Deck server URL from `/doc`); append `?codexHome=<id>` when targeting a secondary Codex home.

## Where settings live

- **No standalone plugin config keys, RPC services, or custom routes:** `codex-deck.drafts` is client-only (`hasClient: true`, no server module). It has no server config schema at `GET/PUT <origin>/api/plugins/codex-deck.drafts/config`, no `config.toml` keys, no Settings UI page, no secrets, no exposed RPC services (`ctx.provide`), and no custom routes under `<origin>/api/plugins/codex-deck.drafts/routes/*`.
- **Browser storage (`localStorage`):** Draft text is stored locally in the browser under keys formatted as `codex-deck.draft.v1:["<scope>","<kind>","<id>"]` (with a transient in-memory fallback if `localStorage` throws or hits quota).
- **Enablement & overrides:** Managed via the Plugins UI, `POST <origin>/api/plugins/codex-deck.drafts/enabled`, `codex-deck plugin`, or `plugins.patch.jsonc`.

## Supported Options

| Surface | Key / Address | Type / Default | Effect |
| --- | --- | --- | --- |
| `plugins.patch.jsonc` | `plugins["codex-deck.drafts"].enabled` | `boolean` (default `true`; starts `false` if `codex-deck.sessions` was disabled before split) | Enables or disables draft persistence and `Draft` row marks |
| `plugins.patch.jsonc` | `plugins["codex-deck.drafts"].replaceWith` | `string \| null` (default `null`) | Replaces `codex-deck.drafts` with another plugin ID or restores it |
| Browser `localStorage` | `codex-deck.draft.v1:<JSON([scope, kind, id])>` | `string` (removed when empty) | Holds the unsent message text for one composer target in this browser |

No `ui` addresses in `plugins.patch.jsonc` or `<origin>/api/plugins/codex-deck.drafts/config` keys exist for this plugin.

## Enable, Disable, and Replacement

- **Disable / enable via HTTP (mutating — confirm with user first):** `POST <origin>/api/plugins/codex-deck.drafts/enabled` with `{"enabled":false}` or `{"enabled":true}`.
- **Disable / enable via CLI:**
  - `codex-deck plugin disable codex-deck.drafts`
  - `codex-deck plugin enable codex-deck.drafts`
- **Replacement (`canDisable: true`, `replaceable: true`; mutating — confirm with user first):**
  - `POST <origin>/api/plugins/codex-deck.drafts/replacement` with `{"with":"<pluginId>"}` (or `{"with":null}` to restore).
  - `codex-deck plugin replace codex-deck.drafts <pluginId>` / `codex-deck plugin restore codex-deck.drafts`.

## HTTP API (`curl`) Examples

Inspect plugin status/state, logs, and active patches:

```bash
curl -s "<origin>/api/plugins"
curl -s "<origin>/api/plugins/codex-deck.drafts/logs"
curl -s "<origin>/api/plugins/patches"
```

Mutating calls below require explicit user confirmation before executing:

```bash
# Enable or disable Drafts (confirm with user first)
curl -s -X POST "<origin>/api/plugins/codex-deck.drafts/enabled" \
  -H "Content-Type: application/json" \
  -d '{"enabled":false}'

# Replace or restore Drafts (confirm with user first)
curl -s -X POST "<origin>/api/plugins/codex-deck.drafts/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":"<pluginId>"}'

# Update plugins.patch.jsonc using the current rev from GET /api/plugins/patches (confirm with user first)
curl -s -X PUT "<origin>/api/plugins/patches" \
  -H "Content-Type: application/json" \
  -d '{"scope":"home","rev":"<rev>","text":"{\"plugins\":{\"codex-deck.drafts\":{\"enabled\":true}},\"ui\":{}}"}'
```

## AI Assistant Guidance & Safety

- **API-first rule:** Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify effective enablement and pins with `codex-deck plugin list --all`, `GET <origin>/api/plugins`, or `GET <origin>/doc/plugins/codex-deck.drafts/config`.
- Verify live behavior by typing in a composer, switching sessions or tabs (cross-tab `storage` events keep `DraftMark` synced), and confirming the `Draft` badge appears and text restores on return.
- Note that `GET <origin>/api/plugins/codex-deck.drafts/config` holds no plugin-specific keys because drafts are entirely browser-local.
- **Safety:** Do not manually edit `<home>/codex-deck/plugin-registry.json`, do not clear user `localStorage` keys without explicit user request, never trigger Fix dangling automatically, and never modify source files to toggle drafts.
