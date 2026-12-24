# Configuring Plugin manager (`codex-deck.manager`)

All HTTP URLs below use `<origin>` (the dynamic Codex Deck server URL from `/doc`); append `?codexHome=<id>` when targeting a secondary Codex home.

## Where settings live

- **Standalone plugin config (`GET/PUT <origin>/api/plugins/codex-deck.manager/config`)**: None. `codex-deck.manager` is client-only (`hasClient: true`, no server module) and does not define or read per-plugin config keys (`config` is `null` by default), exposes no RPC services (`ctx.provide`), and registers no custom routes under `<origin>/api/plugins/codex-deck.manager/routes/*`.
- **UI patches (`plugins.patch.jsonc`)**: Lives at `<home>/codex-deck/plugins.patch.jsonc` (home scope) and `<main home>/codex-deck/global/plugins.patch.jsonc` (global scope), editable in the Plugins view or via `GET`/`PUT <origin>/api/plugins/patches` and `codex-deck plugin patch`.
- **Registry state (`plugin-registry.json`)**: Managed automatically by the host via `<origin>/api/plugins/:id/enabled`, `/replacement`, `/homes`, and `codex-deck plugin` CLI commands.
- **Secrets**: None stored by `codex-deck.manager`.

## Supported Options

`codex-deck.manager` has no plugin `config` options. Its registered view and command accept standard `plugins.patch.jsonc` `ui` fields:

| UI Address | Supported `ui` Patch Keys | Effect |
| --- | --- | --- |
| `view:codex-deck.manager/plugins` | `hidden` (boolean), `order` (number), `priority` (number), `title` (non-empty string) | Adjusts visibility, ordering, or display title of the Plugins view |
| `command:codex-deck.manager/plugins` | `hidden` (boolean), `order` (number), `priority` (number), `title` (non-empty string) | Hides or customizes the `/plugins` command that opens the Plugins view |

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `false` (required built-in). `POST <origin>/api/plugins/codex-deck.manager/enabled` with `{"enabled":false}`, `codex-deck plugin disable codex-deck.manager`, and `plugins.patch.jsonc` `enabled: false` are all rejected so recovery remains accessible.
- **Replaceable (`replaceable`)**: `false` (`codex-deck.manager` is in `PROTECTED_PLUGINS`). `POST <origin>/api/plugins/codex-deck.manager/replacement` (`{"with":...}`), `codex-deck plugin replace`, and `replaceWith` in `plugins.patch.jsonc` are rejected.

## HTTP API (`curl`) Examples

Inspect all plugins/state, logs for `codex-deck.manager`, and active `plugins.patch.jsonc` files:

```bash
curl -s "<origin>/api/plugins"
curl -s "<origin>/api/plugins/codex-deck.manager/logs"
curl -s "<origin>/api/plugins/patches"
```

Mutating calls below require explicit user confirmation before executing:

```bash
# Update plugins.patch.jsonc using the current rev from GET /api/plugins/patches (confirm with user first)
curl -s -X PUT "<origin>/api/plugins/patches" \
  -H "Content-Type: application/json" \
  -d '{"scope":"home","rev":"<rev>","text":"{\"plugins\":{},\"ui\":{\"view:codex-deck.manager/plugins\":{\"title\":\"Plugins\"}}}"}'
```

## AI Assistant Guidance & Safety

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` (including `<origin>/api/plugins*`, `<origin>/api/plugins/patches`, and `<origin>/api/codex/plugins*`, or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify plugin state and active patches via `GET <origin>/api/plugins`, `GET <origin>/api/plugins/patches`, or `codex-deck plugin list --json`.
- Verify patch syntax safely with `codex-deck plugin patch set ...` or `PUT <origin>/api/plugins/patches` (requires `text` and `rev` for conflict detection; invalid JSONC is rejected before writing).
- Never modify `plugin-registry.json` directly, never trigger Fix dangling automatically, and never ask users to paste secret values in chat.
