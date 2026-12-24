# Configuring Core (`codex-deck.core`)

## Where settings live

- **Standalone plugin config (`/api/plugins/codex-deck.core/config`)**: None. `codex-deck.core` does not define or read per-plugin configuration keys (`config` is `null` by default).
- **Codex home `config.toml` & environment**: `systemPrompt` reads top-level `model` and `sqlite_home` from the home's `config.toml`, resolves `CODEX_CLI_PATH` (defaulting to `codex`), and passes home proxy environment variables.
- **Internal state (`ctx.storage` & `ctx.dataDir`)**: Stores turn-end markers, manual-action timestamps, guarded submission intents, AI assistant bindings, and plugin-owned Codex session mappings under the home's `codex-deck/plugin-data/codex-deck.core/` directory.
- **Secrets**: None stored or read via plugin secrets.

## Supported Options

`codex-deck.core` has no plugin-specific `config` keys and registers no UI contributions in `plugins.patch.jsonc`.

| Surface | Address / File | Effect |
| --- | --- | --- |
| Home model & DB path | `<codex-home>/config.toml` (`model`, `sqlite_home`) | Sets default model for `systemPrompt.base()` and SQLite state DB location |
| Codex binary override | `CODEX_CLI_PATH` env var | Overrides the `codex` binary used by `systemPrompt` |
| Plugin config JSON | `/api/plugins/codex-deck.core/config` | Unused (`null` by default) |

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `false` (required built-in). Calling `POST /api/plugins/codex-deck.core/enabled` with `{"enabled":false}`, running `codex-deck plugin disable codex-deck.core`, or setting `"enabled": false` in `plugins.patch.jsonc` is rejected.
- **Replaceable (`replaceable`)**: `false` (`codex-deck.core` is in `PROTECTED_PLUGINS`). Calling `POST /api/plugins/codex-deck.core/replacement`, `codex-deck plugin replace`, or setting `replaceWith` in `plugins.patch.jsonc` is rejected.
- **Restart**: `POST /api/plugins/codex-deck.core/restart` restarts the plugin host entry if needed.

## Verification & Safety

- Verify status and service availability via `GET /api/plugins` and `/doc/plugins/codex-deck.core`.
- Verify home configuration via `/doc/homes/codex` or `GET /api/codex/homes`.
- Do not manually edit files inside `plugin-data/codex-deck.core/`, `plugin-registry.json`, or `plugins.patch.jsonc` lock directories; use the documented HTTP APIs or `codex-deck` CLI.
- Never ask for or expose credentials, tokens, or `secrets.json` contents.
