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
- **HTTP API**:
  - Enable/disable in current home: `POST /api/plugins/codex-deck.html-preview/enabled` with `{"enabled":true|false}`
  - Toggle in Agent homes: `POST /api/plugins/codex-deck.html-preview/homes` with `{"kind":"agent","enabled":true|false}`
  - Replace/restore: `POST /api/plugins/codex-deck.html-preview/replacement` with `{"with":"<packageId>"}` or `{"with":null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.html-preview` / `codex-deck plugin disable codex-deck.html-preview`
  - `codex-deck plugin replace codex-deck.html-preview <packageId>` / `codex-deck plugin restore codex-deck.html-preview`

## Verification & Safety

- Verify active state via `GET /doc/plugins/codex-deck.html-preview` or `codex-deck plugin list --all` (ensure `codex-deck.files` is also active).
- Verify in the UI by opening an `.html` or `.htm` file in the Files pane and checking for the **Preview** / **Code** toolbar buttons.
- Never edit `plugin-registry.json` manually; use the HTTP endpoints, `codex-deck plugin` CLI, or `plugins.patch.jsonc`.
