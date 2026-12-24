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
- HTTP: `POST /api/plugins/codex-deck.export/enabled` with `{"enabled":true|false}`; `POST /api/plugins/codex-deck.export/replacement` with `{"with":"<pluginId>"|null}`.
- CLI: `codex-deck plugin enable codex-deck.export` / `codex-deck plugin disable codex-deck.export` / `codex-deck plugin replace codex-deck.export <withId>` / `codex-deck plugin restore codex-deck.export`.

## Verification & Safety

- Verify plugin registration and patch state via `/doc/plugins/codex-deck.export`, `/doc/plugins/codex-deck.export/config`, or `GET /api/plugins/patches`.
- Never modify plugin registry files directly and never trigger Fix dangling automatically.
