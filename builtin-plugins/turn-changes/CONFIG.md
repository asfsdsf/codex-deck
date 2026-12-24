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

## Exposed RPC Service API (HTTP)

`codex-deck.turn-changes` exposes service `codex-deck.turn-changes` via `POST <origin>/api/plugins/services/codex-deck.turn-changes/<method>` with `-H "Content-Type: application/json"` and `{"params": {...}}` (`<origin>` is the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes). Synchronous calls return HTTP `200` `{"done":true,"result":...}`; long-running calls return HTTP `202` `{"done":false,"jobId":"<id>"}` (poll `GET <origin>/api/plugins/jobs/<jobId>`, cancel with `DELETE`).

| Method | `params` shape | Effect |
| --- | --- | --- |
| `turns` | `{"threadId":"<threadId>","turnIds"?:["<turnId>",...]}` | Read-only. Lists per-turn file change summaries for a Codex or Agent session. |
| `diff` | `{"threadId":"<threadId>","turnId":"<turnId>"}` | Read-only. Returns the detailed file diff for one turn. |

```bash
# List turn change summaries for a session
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.turn-changes/turns" \
  -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<threadId>"}}'

# Read the full diff for one turn
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.turn-changes/diff" \
  -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<threadId>","turnId":"<turnId>"}}'
```

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`).
- **Replaceable**: Yes (`replaceable: true`).
- **HTTP**:
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.turn-changes/enabled` with `{"enabled": true | false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.turn-changes/replacement` with `{"with": "<replacementId>" | null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.turn-changes`
  - `codex-deck plugin disable codex-deck.turn-changes`
  - `codex-deck plugin replace codex-deck.turn-changes <replacementId>`
  - `codex-deck plugin restore codex-deck.turn-changes`

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP / RPC endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify active status and UI patches via `GET <origin>/api/plugins`, `codex-deck plugin list`, or `/doc/plugins/codex-deck.turn-changes`.
- Verify the service is active by calling `POST <origin>/api/plugins/services/codex-deck.turn-changes/turns` with a valid `threadId`.
- Do not modify plugin registry files directly, and never mutate rollout files or invoke `fixDanglingTurns`.
