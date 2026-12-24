# Configuring Settings (`codex-deck.settings`)

## Where settings live

`codex-deck.settings` has **no standalone plugin config keys** in `/api/plugins/codex-deck.settings/config` and no plugin secrets. Instead, it is the UI surface for editing settings stored elsewhere:

- **Main Codex Deck config**: `<main home>/codex-deck/config.toml` via `GET` / `POST /api/codex-deck/config`.
- **Additional Codex home overrides**: `<home>/codex-deck/config.toml` (`translation_*` and `[proxy]` only) via `GET` / `POST /api/codex-deck/config/homes/:homeId`.
- **Browser-local preferences** (`localStorage`):
  - `codex-deck:theme:v1` — theme preference (`"system"` | `"light"` | `"dark"`).
  - `codex-deck:appearance:v1` — `textScale`, `accent`, `codeFont`, `conversationWidth`, and `reduceMotion`.
- **Installed plugin pages**: mounted inside Settings and persisted by each plugin's own `/api/plugins/<id>/config` and `/secrets`.
- **Declarative UI overrides**: `plugins.patch.jsonc` (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

`codex-deck.settings` exposes one component contribution patchable via `plugins.patch.jsonc` under `"ui"`:

| Address | Supported keys | Type / Default | Effect |
| --- | --- | --- | --- |
| `component:codex-deck.settings/app.settings` | `hidden` | `boolean` (default `false`) | Hides the built-in Settings modal component |
| `component:codex-deck.settings/app.settings` | `priority` | `number` | Controls precedence when stacked with a replacement component |

Browser-local appearance defaults managed inside the Appearance section (`web/appearance.ts`, `web/theme.ts`):

| `localStorage` key | Fields & Defaults |
| --- | --- |
| `codex-deck:theme:v1` | `"system"` (`"system"` \| `"light"` \| `"dark"`) |
| `codex-deck:appearance:v1` | `textScale: 1` (`0.8`–`1.5`, step `0.05`), `accent: "blue"`, `codeFont: "system"`, `conversationWidth: "default"`, `reduceMotion: false` |

## Enable, Disable, and Replacement

- **Can disable**: No (`canDisable: false`). Calling `POST /api/plugins/codex-deck.settings/enabled` with `{"enabled":false}` or `codex-deck plugin disable codex-deck.settings` is rejected.
- **Replaceable**: Yes (`replaceable: true`). A package declaring `"replaces": ["codex-deck.settings"]` can override `app.settings` via:
  - `codex-deck plugin replace codex-deck.settings <packageId>` / `codex-deck plugin restore codex-deck.settings`
  - `POST /api/plugins/codex-deck.settings/replacement` with `{"with":"<packageId>"|null}`
  - Or `"plugins": { "codex-deck.settings": { "replaceWith": "<packageId>" } }` in `plugins.patch.jsonc`
  - Note: Shell-part built-ins remain active part-by-part under replacement so replacing one component does not drop others if the replacement fails.

## Verification & Safety

- Verify plugin state and active patches via `GET /api/plugins` or `GET /api/plugins/patches`, and inspect `/doc/settings/config-toml` before editing `config.toml`.
- Never write directly to plugin registry files on disk or echo/reveal secrets when inspecting `config.toml` or plugin configs.
