# Configuring Turn changes (`codex-deck.turn-changes`)

## Where settings live

`codex-deck.turn-changes` has **no** standalone plugin config keys (`/api/plugins/codex-deck.turn-changes/config`), `config.toml` keys, `localStorage` keys, plugin secrets, or Settings UI page.

Enablement, replacement, and UI visibility/order are configured via:
- **Plugins window** or HTTP API (`POST /api/plugins/codex-deck.turn-changes/enabled`).
- **`plugins.patch.jsonc`** (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`, or via `GET`/`PUT /api/plugins/patches` and `codex-deck plugin patch`).

## Supported Options

| Target / Address | Keys | Type / Values | Default | Effect |
| --- | --- | --- | --- | --- |
| `plugins["codex-deck.turn-changes"]` | `enabled` | `boolean` | `true` | Enables or disables the plugin for the target scope. |
| `plugins["codex-deck.turn-changes"]` | `replaceWith` | `string \| null` | `null` | Runs another installed plugin instead of `codex-deck.turn-changes`. |
| `ui["pane.right:codex-deck.turn-changes/changes"]` | `hidden`, `order`, `title`, `priority` | patch fields | `order: 21`, `title: "Changes"` | Hides, reorders, or renames the `Changes` right-pane tab. |
| `ui["slot.session.turn-end:codex-deck.turn-changes/changes"]` | `hidden`, `order`, `title`, `priority` | patch fields | — | Hides or reorders the inline turn-end file summary card. |
| `ui["command:codex-deck.turn-changes/changes"]` | `hidden`, `order`, `title`, `priority` | patch fields | `title: "Turn changes"` | Customizes or hides the `changes` command. |

Turn selection and expanded file-list state in cards are ephemeral client state.

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`).
- **Replaceable**: Yes (`replaceable: true`).
- **HTTP toggle**:
  - `POST /api/plugins/codex-deck.turn-changes/enabled` with `{"enabled": true | false}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.turn-changes`
  - `codex-deck plugin disable codex-deck.turn-changes`
  - `codex-deck plugin replace codex-deck.turn-changes <replacementId>`
  - `codex-deck plugin restore codex-deck.turn-changes`

## Verification & Safety

- Verify active status and UI patches via `GET /api/plugins`, `codex-deck plugin list`, or `/doc/plugins/codex-deck.turn-changes`.
- Verify the service is active by calling `POST /api/plugins/services/codex-deck.turn-changes/turns` with a valid `threadId`.
- Do not modify plugin registry files directly, and never mutate rollout files or invoke `fixDanglingTurns`.
