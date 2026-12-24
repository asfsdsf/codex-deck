# Configuring HTML preview (`codex-deck.html-preview`)

## Where settings live

- **Plugin config (`/api/plugins/codex-deck.html-preview/config`)**: No standalone plugin config keys exist; `codex-deck.html-preview` has no `config.toml` keys, `localStorage` keys, Settings UI page, or plugin secrets.
- **Built-in constants**: `HTML_PREVIEW_MAX_ASSETS` (`200`) and `HTML_PREVIEW_CSP` (`connect-src 'none'; form-action 'none'`) are fixed in `builtin-plugins/html-preview/document.ts` and are not runtime-configurable.
- **Declarative plugin & UI overrides**: Controlled via `plugins.patch.jsonc` or `/api/plugins/patches`.

## Supported Options

### `plugins.patch.jsonc` targets

| Address | Supported keys | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.html-preview"]` | `enabled` (`boolean`), `replaceWith` (`string \| null`) | `enabled: true` | Enable/disable or replace the built-in |
| `ui["file-viewer:codex-deck.html-preview/html"]` | `hidden`, `order`, `priority`, `title` | `title: "Preview"` | Hide, reorder, or rename the file viewer tab |

## Enable, Disable, and Replacement

- `codex-deck.html-preview` is optional (`canDisable: true`) and replaceable (not in `PROTECTED_PLUGINS`).
- **Dependency requirement**: Depends on `codex-deck.files`. Disabling `codex-deck.files` blocks `codex-deck.html-preview`.
- **HTTP API** (mutating — confirm with the user first):
  - Enable/disable in current home: `POST <origin>/api/plugins/codex-deck.html-preview/enabled` with `{"enabled":true|false}` (optionally `"alsoEnable":["codex-deck.files"]`)
  - Toggle in Agent homes: `POST <origin>/api/plugins/codex-deck.html-preview/homes` with `{"kind":"agent","enabled":true|false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.html-preview/replacement` with `{"with":"<replacementId>"}` or `{"with":null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.html-preview` / `codex-deck plugin disable codex-deck.html-preview`
  - `codex-deck plugin replace codex-deck.html-preview <replacementId>` / `codex-deck plugin restore codex-deck.html-preview`

## HTTP API & `curl` Examples

`codex-deck.html-preview` is client-only: it registers **no** exposed RPC services (`ctx.provide`) and **no** custom plugin HTTP routes (`/api/plugins/codex-deck.html-preview/routes/*`). File content is read through `codex-deck.files`. Use `<origin>` (the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes):

```bash
# Check plugin status/state (including codex-deck.files), logs, and active patches (read-only)
curl -s "<origin>/api/plugins"
curl -s "<origin>/api/plugins/codex-deck.html-preview/logs"
curl -s "<origin>/api/plugins/patches"

# Mutating — require explicit user confirmation before running:
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"enabled":true,"alsoEnable":["codex-deck.files"]}' \
  "<origin>/api/plugins/codex-deck.html-preview/enabled"
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"kind":"agent","enabled":true}' \
  "<origin>/api/plugins/codex-deck.html-preview/homes"
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"with":null}' "<origin>/api/plugins/codex-deck.html-preview/replacement"
```

## AI Assistant Guidance & Safety

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` for checking plugin state, toggling enablement/homes/replacement, or managing patches (and `codex-deck.files` APIs to inspect HTML source) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- **Confirm mutations**: Always obtain explicit user confirmation before enabling/disabling/replacing the plugin, toggling Agent home support, or updating `plugins.patch.jsonc`.
- Verify active state via `GET <origin>/api/plugins`, `<origin>/doc/plugins/codex-deck.html-preview`, or `codex-deck plugin list --all` (ensure `codex-deck.files` is also active).
- Verify in the UI by opening an `.html` or `.htm` file in the Files pane and checking for the **Preview** / **Code** toolbar buttons.
- Never edit `plugin-registry.json` manually, never expose secrets or ask for API keys/tokens in chat, and never trigger `fixDanglingTurns` ("Fix dangling") automatically.
