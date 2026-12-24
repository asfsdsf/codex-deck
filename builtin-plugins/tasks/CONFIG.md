# Configuring Tasks (`codex-deck.tasks`)

## Where settings live

`codex-deck.tasks` is a client-only built-in with **no** standalone plugin config keys (`/api/plugins/codex-deck.tasks/config`), `config.toml` keys, `localStorage` keys, plugin secrets, or Settings UI page.

Enablement, replacement, and right-pane tab placement are configured via:
- **Plugins window** or HTTP API (`POST /api/plugins/codex-deck.tasks/enabled`).
- **`plugins.patch.jsonc`** (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`, or via `GET`/`PUT /api/plugins/patches` and `codex-deck plugin patch`).

## Supported Options

| Target / Address | Keys | Type / Values | Default | Effect |
| --- | --- | --- | --- | --- |
| `plugins["codex-deck.tasks"]` | `enabled` | `boolean` | `true` | Enables or disables the plugin for the target scope. |
| `plugins["codex-deck.tasks"]` | `replaceWith` | `string \| null` | `null` | Runs another installed plugin instead of `codex-deck.tasks`. |
| `ui["pane.right:codex-deck.tasks/tasks"]` | `hidden` | `boolean` | `false` | Hides the `Tasks` tab in the right pane. |
| `ui["pane.right:codex-deck.tasks/tasks"]` | `order` | `number` | `30` | Changes tab ordering in the right pane. |
| `ui["pane.right:codex-deck.tasks/tasks"]` | `title` | `string` | `"Tasks"` | Overrides the right-pane tab label. |
| `ui["pane.right:codex-deck.tasks/tasks"]` | `priority` | `number` | — | Optional patch priority override. |

Selected subagent (`selectedTaskId`) and `Background commands` disclosure state are ephemeral React component state.

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`).
- **Replaceable**: Yes (`replaceable: true`).
- **HTTP toggle**:
  - `POST /api/plugins/codex-deck.tasks/enabled` with `{"enabled": true | false}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.tasks`
  - `codex-deck plugin disable codex-deck.tasks`
  - `codex-deck plugin replace codex-deck.tasks <replacementId>`
  - `codex-deck plugin restore codex-deck.tasks`

## Verification & Safety

- Verify active status and UI patches via `GET /api/plugins`, `codex-deck plugin list`, or `/doc/plugins/codex-deck.tasks`.
- Note that `codex-deck.tasks` only applies to `codex` homes (`homes: ["codex"]`).
- Do not modify plugin registry files directly, and never trigger `fixDanglingTurns` ("Fix dangling") automatically.
