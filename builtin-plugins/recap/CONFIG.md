# Configuring Conversation recap (`codex-deck.recap`)

## Where settings live

- **Plugin config (`/api/plugins/codex-deck.recap/config`)**: None; this plugin defines no standalone plugin config keys, no `config.toml` keys, no `localStorage` keys, and no secrets.
- **Runtime state**: Recap jobs (`ConversationRecap`: `status`, `phase`, `summary`, `nextAction`, `error`, `startedAt`) live only in server memory (`RecapManager`, capped at 64 entries, 60s generation timeout) while the Codex Deck process runs.
- **Plugin & UI overrides (`plugins.patch.jsonc`)**: Controls plugin enablement, replacement, and UI visibility/labels in `<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`.

## Supported Options

| Setting / Address | Where | Type / Values | Default / Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.recap"]` | `plugins.patch.jsonc` | `{ enabled?, replaceWith? }` | Enable/disable or replace plugin |
| `view:codex-deck.recap/recap` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the Conversation recap dialog view |
| `command:codex-deck.recap/recap` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the `/recap` command |

Example `plugins.patch.jsonc` override:

```jsonc
{
  "plugins": { "codex-deck.recap": { "enabled": true } },
  "ui": { "command:codex-deck.recap/recap": { "title": "Catch up" } }
}
```

## Enable, Disable, and Replacement

- `canDisable: true` and `replaceable: true` (applies to `codex` homes only; `scope: "home"`).
- HTTP: `POST /api/plugins/codex-deck.recap/enabled` with `{"enabled":true|false}`; `POST /api/plugins/codex-deck.recap/replacement` with `{"with":"<pluginId>"|null}`.
- CLI: `codex-deck plugin enable codex-deck.recap` / `codex-deck plugin disable codex-deck.recap` / `codex-deck plugin replace codex-deck.recap <withId>` / `codex-deck plugin restore codex-deck.recap`.

## Verification & Safety

- Verify recap state via `GET /api/plugins/codex-deck.recap/routes/threads/<threadId>/recap` or `/doc/plugins/codex-deck.recap/config`.
- Verify patch overrides via `GET /api/plugins/patches` or `codex-deck plugin patch show`.
- Never modify plugin registry files directly and never trigger Fix dangling automatically.
