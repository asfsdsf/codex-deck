# Configuring Git (`codex-deck.git`)

## Where settings live

`codex-deck.git` has **no** standalone plugin config keys (`/api/plugins/codex-deck.git/config`), `config.toml` keys, plugin secrets, or Settings UI page.

Its persisted settings live in:
- **Browser `localStorage`**: stores the resizable bottom preview pane height (`codex-deck:git-preview-height`).
- **`plugins.patch.jsonc`** (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`, or via `GET`/`PUT /api/plugins/patches` and `codex-deck plugin patch`): controls enablement, replacement, and UI placement.
- **Plugins window / HTTP API** (`POST /api/plugins/codex-deck.git/enabled`).

## Supported Options

| Storage / Address | Key | Type / Range | Default | Effect |
| --- | --- | --- | --- | --- |
| `localStorage` | `codex-deck:git-preview-height` | number (px), clamped `[140, round(innerHeight * 0.7)]` | `300` | Height of the bottom preview pane in the Git view. |
| `plugins["codex-deck.git"]` | `enabled` | `boolean` | `true` | Enables or disables the plugin for the target scope. |
| `plugins["codex-deck.git"]` | `replaceWith` | `string \| null` | `null` | Runs another installed plugin instead of `codex-deck.git`. |
| `ui["pane.right:codex-deck.git/git"]` | `hidden`, `order`, `title`, `priority` | patch fields | `order: 20`, `title: "Git"` | Hides, reorders, or renames the Git right-pane tab. |
| `ui["command:codex-deck.git/diff"]` | `hidden`, `order`, `title`, `priority` | patch fields | `title: "Git"` | Customizes or hides the `diff` command contribution. |

Lens selection (`git` / `session`), commit draft messages (in-memory `Map` per project scope), and disclosure states (`Changes`, `Graph`) are session-memory only.

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`).
- **Replaceable**: Yes (`replaceable: true`).
- **HTTP toggle**:
  - `POST /api/plugins/codex-deck.git/enabled` with `{"enabled": true | false}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.git`
  - `codex-deck plugin disable codex-deck.git`
  - `codex-deck plugin replace codex-deck.git <replacementId>`
  - `codex-deck plugin restore codex-deck.git`

## Verification & Safety

- Verify active status and UI patches via `GET /api/plugins`, `codex-deck plugin list`, or `/doc/plugins/codex-deck.git`.
- Verify Git read routes via `GET /api/plugins/codex-deck.git/routes/sessions/<sessionId>/git/status`.
- Do not modify plugin registry files directly, and do not execute `POST .../git/action` mutations when only checking configuration.
