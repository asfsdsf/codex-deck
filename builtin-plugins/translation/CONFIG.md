# Configuring Translation (`codex-deck.translation`)

## Where settings live

- **`config.toml`** (read live on every translation request; no restart required):
  - Main defaults: `<main home>/codex-deck/config.toml` (`GET` / `POST /api/codex-deck/config`).
  - Per-home overrides: `<home>/codex-deck/config.toml` (`GET` / `POST /api/codex-deck/config/homes/<homeId>`).
- **Settings UI**: **Settings → Main settings → Translation** and **Settings → Current Codex home → Translation**.
- **Plugin config (`/api/plugins/codex-deck.translation/config`)**: Unused; this plugin defines no standalone plugin config keys and stores no plugin secrets.
- **Plugin overrides (`plugins.patch.jsonc`)**: Controls plugin enablement and replacement in `<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`.

## Supported Options

| Key / Address | Where | Type / Values | Default / Effect |
| --- | --- | --- | --- |
| `translation_backend` | `config.toml` | `"macos" \| "command" \| "provider"` | Inferred from `translation_provider`, else `translation_command`, else `"macos"` |
| `translation_command` | `config.toml` | `string` | Shell template substituting `$PROMPT`, `$INPUT_LANG`, `$OUTPUT_LANG` (or `${...}`) |
| `translation_provider` | `config.toml` | `string` (`llm:<uuid>`) | Chat provider ID used when `translation_backend = "provider"` |
| `translation_prompt` | `config.toml` | `string` | System prompt for `provider` backend; defaults to `DEFAULT_TRANSLATION_PROMPT` |
| `plugins["codex-deck.translation"]` | `plugins.patch.jsonc` | `{ enabled?, replaceWith? }` | Enable/disable or replace plugin |

Layering rule: an additional home's `config.toml` selects its own backend if it sets `translation_backend`, `translation_provider`, or `translation_command`; otherwise it inherits Main's backend. Individual keys fall back from the home's file to Main's file.

Example `config.toml` snippet:

```toml
translation_backend = "provider"
translation_provider = "llm:<provider-uuid>"
```

## Enable, Disable, and Replacement

- `canDisable: true` and `replaceable: true` (applies to `codex`, `agent`, and `chat` homes).
- HTTP: `POST /api/plugins/codex-deck.translation/enabled` with `{"enabled":true|false}`; `POST /api/plugins/codex-deck.translation/replacement` with `{"with":"<pluginId>"|null}`.
- CLI: `codex-deck plugin enable codex-deck.translation` / `codex-deck plugin disable codex-deck.translation` / `codex-deck plugin replace codex-deck.translation <withId>` / `codex-deck plugin restore codex-deck.translation`.

## Verification & Safety

- Verify active settings via `GET /api/codex-deck/config` and `/doc/settings/translation`, or test with `POST /api/plugins/codex-deck.translation/routes/translate`.
- `translation_command` runs via `/bin/sh -c`; only configure trusted commands (placeholders are single-quote shell-escaped). Never request or print provider secrets, never edit plugin registry files directly, and never trigger Fix dangling automatically.
