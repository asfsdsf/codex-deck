# Configuring Transcript export (`codex-deck.export`)

## Where settings live

- **Plugin config (`/api/plugins/codex-deck.export/config`)**: None; this plugin defines no standalone plugin config keys, no `config.toml` keys, no `localStorage` keys, and no secrets.
- **Per-export filename input**: Set optionally via `/export <filename>` (`supportsInlineArgs: true`) or the Export file name input. `transcriptFilename()` trims whitespace, replaces `[<>:"/\\|?*\x00-\x1f]` with `_`, strips leading dots, caps length at 180 characters, falls back to `conversation-<threadId>`, and appends `.md` if absent.
- **Plugin & UI overrides (`plugins.patch.jsonc`)**: Controls plugin enablement, replacement, and UI visibility/labels in `<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`.

## Supported Options

| Setting / Address | Where | Type / Values | Default / Effect |
| --- | --- | --- | --- |
| Inline filename arg | `/export <filename>` or UI input | `string` | `conversation-<threadId>.md` |
| `plugins["codex-deck.export"]` | `plugins.patch.jsonc` | `{ enabled?, replaceWith? }` | Enable/disable or replace plugin |
| `view:codex-deck.export/export` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the Export transcript dialog view |
| `command:codex-deck.export/export` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the `/export` command |

Example `plugins.patch.jsonc` override:

```jsonc
{
  "plugins": { "codex-deck.export": { "enabled": true } },
  "ui": { "command:codex-deck.export/export": { "title": "Export Markdown" } }
}
```

## Enable, Disable, and Replacement

- `canDisable: true` and `replaceable: true` (applies to `codex` homes only; `scope: "home"`).
- **HTTP API** (mutating — confirm with the user first):
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.export/enabled` with `{"enabled":true|false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.export/replacement` with `{"with":"<replacementId>"}` or `{"with":null}`
- **CLI**: `codex-deck plugin enable codex-deck.export` / `codex-deck plugin disable codex-deck.export` / `codex-deck plugin replace codex-deck.export <replacementId>` / `codex-deck plugin restore codex-deck.export`.

## HTTP API & `curl` Examples

`codex-deck.export` is client-only: it registers **no** exposed RPC services (`ctx.provide`) and **no** custom plugin HTTP routes (`/api/plugins/codex-deck.export/routes/*`). In the browser, it fetches conversation messages from `GET <origin>/api/conversation/<sessionId>` and formats Markdown client-side. Use `<origin>` (the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes):

```bash
# Check plugin status/state, logs, and active patches (read-only)
curl -s "<origin>/api/plugins"
curl -s "<origin>/api/plugins/codex-deck.export/logs"
curl -s "<origin>/api/plugins/patches"

# Fetch the session conversation JSON that /export formats into Markdown (read-only)
curl -s "<origin>/api/conversation/<sessionId>"

# Mutating — require explicit user confirmation before running:
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"enabled":true}' "<origin>/api/plugins/codex-deck.export/enabled"
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"with":null}' "<origin>/api/plugins/codex-deck.export/replacement"
```

## AI Assistant Guidance & Safety

- **API-first rule**: Prefer calling `GET <origin>/api/conversation/<sessionId>` and the documented plugin HTTP endpoints via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- **Confirm mutations**: Always obtain explicit user confirmation before enabling/disabling/replacing the plugin or updating `plugins.patch.jsonc`.
- Verify plugin registration and patch state via `GET <origin>/api/plugins`, `<origin>/doc/plugins/codex-deck.export`, `<origin>/doc/plugins/codex-deck.export/config`, or `GET <origin>/api/plugins/patches`.
- Never modify plugin registry files directly, never expose secrets or ask for API keys/tokens in chat, and never trigger `fixDanglingTurns` ("Fix dangling") automatically.
