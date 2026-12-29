# Configuring Translation (`codex-deck.translation`)

## Where settings live

- **`config.toml`** (read live on every translation request; no restart required):
  - Main defaults: `<main home>/codex-deck/config.toml` (`GET` / `POST /api/codex-deck/config`).
  - Per-home overrides: `<home>/codex-deck/config.toml` (`GET` / `POST /api/codex-deck/config/homes/<homeId>`).
- **Settings UI**: **Settings → Main settings → Translation** and **Settings → Current Codex home → Translation**.
- **Plugin config (`/api/plugins/codex-deck.translation/config`)**: Unused; this plugin defines no standalone plugin config keys and stores no plugin secrets.
- **Plugin overrides (`plugins.patch.jsonc`)**: Controls plugin enablement and replacement in `<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`.

## Windows

For command translation, install Git for Windows with Git on PATH. Codex Deck finds its bundled <code>sh.exe</code> and uses the same shell templates as on Linux and macOS. Leave the placeholders unquoted because Codex Deck quotes each value. Chat provider translation works without a shell.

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
- **HTTP API** (`<origin>` is the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes):
  - Enable/disable *(mutating — confirm with the user before executing)*: `POST <origin>/api/plugins/codex-deck.translation/enabled` with `{"enabled":true|false}`
  - Replace/restore *(mutating — confirm with the user before executing)*: `POST <origin>/api/plugins/codex-deck.translation/replacement` with `{"with":"<pluginId>"}` or `{"with":null}`
- **CLI**: `codex-deck plugin enable codex-deck.translation` / `codex-deck plugin disable codex-deck.translation` / `codex-deck plugin replace codex-deck.translation <withId>` / `codex-deck plugin restore codex-deck.translation`.

## Custom HTTP Routes (`ctx.routes`) & Config API

`codex-deck.translation` exposes no RPC service (`ctx.provide`), and mounts HTTP routes at `<origin>/api/plugins/codex-deck.translation/routes`:

- `POST <origin>/api/plugins/codex-deck.translation/routes/translate`
  - **Request body** (`TranslateTextRequest`): `{ "text": string, "inputLang"?: string, "outputLang"?: string, "stream"?: boolean }` (`text` must be non-empty; `inputLang` defaults to `"en"`, `outputLang` defaults to `"zh"`, `stream` defaults to `false`).
  - **Response (`200`)**:
    - Sync (`stream` omitted/`false`): `{ "translatedText": string }`.
    - Async (`stream: true`): `{ "translationId": string, "translatedText": string, "done": boolean, "error"?: string }` (max 64 jobs; `429` if full; completed jobs retained 120s).
    - Errors: HTTP `400` on invalid input, HTTP `503` when the selected translation backend is unavailable.
- `GET <origin>/api/plugins/codex-deck.translation/routes/translations/:id` (read-only)
  - **Response (`200`)**: `TranslateTextProgress` (`{ translationId, translatedText, done, error? }`), or HTTP `404` `{ "error": "Translation not found" }`.
- `GET <origin>/api/plugins/codex-deck.translation/routes/translations/:id/stream` (read-only SSE stream)
  - **Response (`200`, `text/event-stream`)**: emits `event: translation` with JSON `TranslateTextProgress` (replays latest accumulated text on connect and closes when `done: true`) and `event: heartbeat` every 15s; returns HTTP `404` if missing/expired.
- **Deck `config.toml` HTTP API**:
  - `GET <origin>/api/codex-deck/config` (main config) / `GET <origin>/api/codex-deck/config/homes/<homeId>` (additional home's `translation_*` and `[proxy]`): returns `{ content, revision, effectiveConfig, ... }`.
  - `POST <origin>/api/codex-deck/config` and `POST <origin>/api/codex-deck/config/homes/<homeId>` (**mutating — require explicit user confirmation**): body `{"content": "<toml>", "revision": "<rev>"}` (HTTP `409` on revision conflict).

Ready-to-run `curl` examples (replace `<origin>` with the server URL from `/doc`):

```bash
# Inspect current main config.toml (and revision) and plugin status (read-only)
curl -sS "<origin>/api/codex-deck/config"
curl -sS "<origin>/api/plugins"

# Synchronous translation (defaults: inputLang="en", outputLang="zh")
curl -sS -X POST "<origin>/api/plugins/codex-deck.translation/routes/translate" \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello, world!","inputLang":"en","outputLang":"zh"}'

# Streaming translation job + poll/SSE readback
curl -sS -X POST "<origin>/api/plugins/codex-deck.translation/routes/translate" \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello, world!","inputLang":"en","outputLang":"zh","stream":true}'
curl -sS "<origin>/api/plugins/codex-deck.translation/routes/translations/<translationId>"
curl -sS -N "<origin>/api/plugins/codex-deck.translation/routes/translations/<translationId>/stream"

# Update config.toml (mutating: require explicit user confirmation; supply revision from GET)
curl -sS -X POST "<origin>/api/codex-deck/config" \
  -H "Content-Type: application/json" \
  -d '{"content":"translation_backend = \"macos\"\n","revision":"<revision>"}'

# Enable/disable or replace/restore the plugin (mutating: require explicit user confirmation)
curl -sS -X POST "<origin>/api/plugins/codex-deck.translation/enabled" \
  -H "Content-Type: application/json" \
  -d '{"enabled":true}'
curl -sS -X POST "<origin>/api/plugins/codex-deck.translation/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":null}'
```

## AI Assistant Guidance & Safety

- **Prefer API-first over browser UI**: Always prefer calling the documented HTTP endpoints above via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or registered `deck-action` supports the requested operation.
- **Require explicit confirmation for mutations**: Confirm with the user before calling `POST /api/codex-deck/config`, `POST /api/codex-deck/config/homes/<homeId>`, `POST .../enabled`, `POST .../replacement`, or `PUT /api/plugins/patches` (and before calling `POST .../routes/translate` if `translation_command` executes a shell command or `translation_provider` incurs provider usage).
- `translation_command` runs via `/bin/sh -c`; only configure trusted commands (placeholders are single-quote shell-escaped). Never request or print provider secrets, never edit plugin registry files directly, always read `rev` from `GET /api/plugins/patches` before `PUT /api/plugins/patches`, and never trigger `Fix dangling` automatically (manual-only).
