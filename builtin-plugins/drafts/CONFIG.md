# Configuring Drafts (`codex-deck.drafts`)

## Where settings live

- **No standalone plugin config keys:** `codex-deck.drafts` has no server config schema, no `config.toml` keys, no Settings UI page, and no secrets.
- **Browser storage (`localStorage`):** Draft text is stored locally in the browser under keys formatted as `codex-deck.draft.v1:["<scope>","<kind>","<id>"]` (with a transient in-memory fallback if `localStorage` throws or hits quota).
- **Enablement & overrides:** Managed via the Plugins UI, `POST /api/plugins/codex-deck.drafts/enabled`, `codex-deck plugin`, or `plugins.patch.jsonc`.

## Supported Options

| Surface | Key / Address | Type / Default | Effect |
| --- | --- | --- | --- |
| `plugins.patch.jsonc` | `plugins["codex-deck.drafts"].enabled` | `boolean` (default `true`; starts `false` if `codex-deck.sessions` was disabled before split) | Enables or disables draft persistence and `Draft` row marks |
| `plugins.patch.jsonc` | `plugins["codex-deck.drafts"].replaceWith` | `string \| null` (default `null`) | Replaces `codex-deck.drafts` with another plugin ID or restores it |
| Browser `localStorage` | `codex-deck.draft.v1:<JSON([scope, kind, id])>` | `string` (removed when empty) | Holds the unsent message text for one composer target in this browser |

No `ui` addresses in `plugins.patch.jsonc` or `/api/plugins/codex-deck.drafts/config` keys exist for this plugin.

## Enable, Disable, and Replacement

- **Disable / enable via HTTP:** `POST /api/plugins/codex-deck.drafts/enabled` with `{"enabled":false}` or `{"enabled":true}`.
- **Disable / enable via CLI:**
  - `codex-deck plugin disable codex-deck.drafts`
  - `codex-deck plugin enable codex-deck.drafts`
- **Replacement (`canDisable: true`, `replaceable: true`):**
  - `POST /api/plugins/codex-deck.drafts/replacement` with `{"with":"<pluginId>"}` (or `null` to restore).
  - `codex-deck plugin replace codex-deck.drafts <pluginId>` / `codex-deck plugin restore codex-deck.drafts`.

## Verification & Safety

- Verify effective enablement and pins with `codex-deck plugin list --all` or `GET /doc/plugins/codex-deck.drafts/config`.
- Verify live behavior by typing in a composer, switching sessions or tabs (cross-tab `storage` events keep `DraftMark` synced), and confirming the `Draft` badge appears and text restores on return.
- Note that `GET /api/plugins/codex-deck.drafts/config` holds no plugin-specific keys because drafts are entirely browser-local.
- **Safety:** Do not manually edit `<home>/codex-deck/plugin-registry.json`, do not clear user `localStorage` keys without explicit user request, and never modify source files to toggle drafts.
