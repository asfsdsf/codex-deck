# Configuring Daybreak (`codex-deck.daybreak`)

## Where settings live

- **Plugin config (`/api/plugins/codex-deck.daybreak/config`)**: None; this plugin defines no standalone plugin config keys and stores no plugin secrets.
- **Per-thread state (Codex app-server)**: Toggling Daybreak in `/daybreak` or via `POST /api/plugins/codex-deck.daybreak/routes/threads/:id/daybreak` updates `daybreakEnabled` in thread metadata (`thread/metadata/update`).
- **Codex CLI config (`~/.codex/config.toml`)**: Fallback default (`daybreak` boolean) and required feature flags (`cli_daybreak`, `api_key_cyber_access_programs`) are read from Codex CLI configuration via `config/read` and `experimentalFeature/list`.
- **Plugin & UI overrides (`plugins.patch.jsonc`)**: Controls plugin enablement, replacement, and UI visibility/labels in `<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`.

## Supported Options

| Setting / Address | Where | Type / Values | Default / Effect |
| --- | --- | --- | --- |
| `daybreakEnabled` | Thread metadata | `boolean` | Per-thread Daybreak toggle applied to new turns |
| `daybreak` | Codex `config.toml` | `boolean` | Fallback when `thread.daybreakEnabled` is unset |
| `cli_daybreak` | Codex `features.*` | `boolean` | Required experimental feature for Daybreak eligibility |
| `api_key_cyber_access_programs` | Codex `features.*` | `boolean` | Required alongside `cli_daybreak` when `account.type === "apiKey"` |
| `plugins["codex-deck.daybreak"]` | `plugins.patch.jsonc` | `{ enabled?, replaceWith? }` | Enable/disable or replace plugin |
| `view:codex-deck.daybreak/daybreak` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the Daybreak selection dialog view |
| `command:codex-deck.daybreak/daybreak` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the `/daybreak` command |

Example `plugins.patch.jsonc` override:

```jsonc
{
  "plugins": { "codex-deck.daybreak": { "enabled": true } },
  "ui": { "command:codex-deck.daybreak/daybreak": { "title": "Daybreak" } }
}
```

## Custom HTTP Routes (`curl` Examples)

`<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` for secondary Codex homes).

- `GET <origin>/api/plugins/codex-deck.daybreak/routes/threads/<threadId>/daybreak[?model=<model>]` — read eligibility and current per-thread Daybreak status.
- `POST <origin>/api/plugins/codex-deck.daybreak/routes/threads/<threadId>/daybreak` *(mutating — confirm with user first)* — body `{"enabled":true|false,"model"?:"<model>"}`.

```bash
# Check Daybreak eligibility and state for a thread
curl -sS "<origin>/api/plugins/codex-deck.daybreak/routes/threads/<threadId>/daybreak"

# Toggle Daybreak on a thread (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/codex-deck.daybreak/routes/threads/<threadId>/daybreak" \
  -H "Content-Type: application/json" \
  -d '{"enabled":true}'
```

## Enable, Disable, and Replacement

- `canDisable: true` and `replaceable: true` (applies to `codex` homes only; `scope: "home"`).
- HTTP: `POST <origin>/api/plugins/codex-deck.daybreak/enabled` with `{"enabled":true|false}`; `POST <origin>/api/plugins/codex-deck.daybreak/replacement` with `{"with":"<pluginId>"|null}`.
- CLI: `codex-deck plugin enable codex-deck.daybreak` / `codex-deck plugin disable codex-deck.daybreak` / `codex-deck plugin replace codex-deck.daybreak <withId>` / `codex-deck plugin restore codex-deck.daybreak`.

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify active state via `GET <origin>/api/plugins`, `GET <origin>/api/plugins/codex-deck.daybreak/routes/threads/<threadId>/daybreak`, or `/doc/plugins/codex-deck.daybreak/config`.
- Verify patch overrides via `GET <origin>/api/plugins/patches` or `codex-deck plugin patch show`.
- Never edit `~/.codex/config.toml` without explicit user confirmation, never modify plugin registry files directly, and never force-enable Daybreak when `eligible` is `false`.
