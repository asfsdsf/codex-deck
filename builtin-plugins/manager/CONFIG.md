# Configuring Plugin manager (`codex-deck.manager`)

## Where settings live

- **Standalone plugin config (`/api/plugins/codex-deck.manager/config`)**: None. `codex-deck.manager` does not define or read per-plugin config keys (`config` is `null` by default).
- **UI patches (`plugins.patch.jsonc`)**: Lives at `<home>/codex-deck/plugins.patch.jsonc` (home scope) and `<main home>/codex-deck/global/plugins.patch.jsonc` (global scope), editable in the Plugins view or via `GET`/`PUT /api/plugins/patches` and `codex-deck plugin patch`.
- **Registry state (`plugin-registry.json`)**: Managed automatically by the host via `/api/plugins/:id/enabled`, `/replacement`, `/homes`, and `codex-deck plugin` CLI commands.
- **Secrets**: None stored by `codex-deck.manager`.

## Supported Options

`codex-deck.manager` has no plugin `config` options. Its registered view accepts standard `plugins.patch.jsonc` `ui` fields:

| UI Address | Supported `ui` Patch Keys | Effect |
| --- | --- | --- |
| `view:codex-deck.manager/plugins` | `hidden` (boolean), `order` (number), `priority` (number), `title` (non-empty string) | Adjusts visibility, ordering, or display title of the Plugins view |

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `false` (required built-in). `POST /api/plugins/codex-deck.manager/enabled` with `{"enabled":false}`, `codex-deck plugin disable codex-deck.manager`, and `plugins.patch.jsonc` `enabled: false` are all rejected so recovery remains accessible.
- **Replaceable (`replaceable`)**: `false` (`codex-deck.manager` is in `PROTECTED_PLUGINS`). `POST /api/plugins/codex-deck.manager/replacement`, `codex-deck plugin replace`, and `replaceWith` in `plugins.patch.jsonc` are rejected.

## Verification & Safety

- Verify plugin state and active patches via `GET /api/plugins`, `GET /api/plugins/patches`, or `codex-deck plugin list --json`.
- Verify patch syntax safely with `codex-deck plugin patch set ...` or `PUT /api/plugins/patches` (requires `text` and `rev` for conflict detection; invalid JSONC is rejected before writing).
- Never modify `plugin-registry.json` directly or ask users to paste secret values in chat.
