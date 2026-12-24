# Configuring Deep search (`codex-deck.deep-search`)

## Where settings live

- **No standalone plugin config keys:** `codex-deck.deep-search` has no server config schema, no `config.toml` keys, no Settings UI page, no browser `localStorage` keys, and no secrets.
- **Enablement & UI overrides:** Managed via the Plugins UI, `POST /api/plugins/codex-deck.deep-search/enabled`, `codex-deck plugin`, or `plugins.patch.jsonc`.

## Supported Options

| Surface | Key / Address | Type / Default | Effect |
| --- | --- | --- | --- |
| `plugins.patch.jsonc` | `plugins["codex-deck.deep-search"].enabled` | `boolean` (default `true`; starts `false` if `codex-deck.sessions` was disabled before split) | Enables or disables message-snippet previews under deep-search rows |
| `plugins.patch.jsonc` | `plugins["codex-deck.deep-search"].replaceWith` | `string \| null` (default `null`) | Replaces `codex-deck.deep-search` with another plugin ID or restores it |
| `plugins.patch.jsonc` | `ui["slot.session-list.search-result:codex-deck.deep-search/messages"]` | `{ hidden?, order?, title? }` | Hides, reorders, or renames the search-result slot contribution |

Fixed limits in code (not user-configurable): up to `8` session IDs per `/routes/snippets` request, `query` max `500` characters, up to `3` snippets per session, and `80` ms client fetch debounce.

## Custom HTTP Routes (`curl` Examples)

`<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` for secondary Codex homes).

- `POST <origin>/api/plugins/codex-deck.deep-search/routes/snippets` — read-only search snippet lookup (`query` non-empty string `<= 500` chars, `ids` array of 1–8 session IDs, optional `includeAttached` boolean).

```bash
# Fetch matching message snippets for up to 8 sessions
curl -sS -X POST "<origin>/api/plugins/codex-deck.deep-search/routes/snippets" \
  -H "Content-Type: application/json" \
  -d '{"query":"search term","ids":["<sessionId>"]}'

# Check plugin state in host
curl -sS "<origin>/api/plugins"
```

## Enable, Disable, and Replacement

- **Dependency note:** Requires `codex-deck.sessions` (which is required and always enabled).
- **Disable / enable via HTTP:** `POST <origin>/api/plugins/codex-deck.deep-search/enabled` with `{"enabled":false}` or `{"enabled":true}`.
- **Disable / enable via CLI:**
  - `codex-deck plugin disable codex-deck.deep-search`
  - `codex-deck plugin enable codex-deck.deep-search`
- **Replacement (`canDisable: true`, `replaceable: true`):**
  - `POST <origin>/api/plugins/codex-deck.deep-search/replacement` with `{"with":"<pluginId>"}` (or `{"with":null}` to restore).
  - `codex-deck plugin replace codex-deck.deep-search <pluginId>` / `codex-deck plugin restore codex-deck.deep-search`.

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify active status and any patch pins via `GET <origin>/api/plugins`, `codex-deck plugin list --all`, or `GET <origin>/doc/plugins/codex-deck.deep-search/config`.
- Verify the backend route by sending a `POST <origin>/api/plugins/codex-deck.deep-search/routes/snippets` request for 1–8 valid session IDs and confirming a `200` JSON map.
- **Safety:** Do not edit `plugin-registry.json` by hand, and never ask `POST .../routes/snippets` for more than 8 IDs (returns `400`).
