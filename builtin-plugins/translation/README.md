# Translation (`codex-deck.translation`)

Translate conversation messages, tool/plan blocks, diff guides, and composer drafts using the configured backend.

- **ID**: `codex-deck.translation` (`uuid`: `47d21d10-3a79-43ec-ab36-409a004822c7`)
- **Type**: Optional (`canDisable: true`, `replaceable: true`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat` (omitted `homes` applies to all home kinds; scope: `home`)
- **Dependencies**: None
- **Source**: `builtin`

## What it does

- Splits long text into <= 16,000-char chunks along paragraph/line/whitespace boundaries (`translateTextInChunks` in `translation-chunks.ts`) and translates with one of three backends (`api/translation-settings.ts`):
  - `macos`: lazily compiles and caches a Swift CLI in `tmpdir()` (`codex-deck-translate-<sha1>`) using macOS 15+ `Translation` framework (180s compile timeout, 60s run timeout).
  - `command`: executes `translation_command` via `/bin/sh -c` with single-quote shell-escaped `$PROMPT`, `$INPUT_LANG`, and `$OUTPUT_LANG` (120s timeout, 16 MiB output cap).
  - `provider`: sends chunks to a Codex Deck chat provider (`translation_provider`) using `translation_prompt` as system instructions without saving provider conversations.
- Client transport (`web/transport/translation.ts`) caps browser concurrency at 4 logical translations and falls back to 150ms polling on `/translations/:id` if SSE drops; consumed by `useBlockTranslation`, `useTextTranslations`, composer draft translation (`zh` -> `en`), and `diff-guide-viewer`.

## UI & Server Surfaces

- **Client module**: None (`hasClient: false`; registers no plugin views, panes, commands, or slots). Configured in **Settings → Main settings / Current Codex home → Translation**.
- **HTTP routes** (mounted at `/api/plugins/codex-deck.translation/routes`):
  - `POST /api/plugins/codex-deck.translation/routes/translate` — body `{ "text": string, "inputLang"?: string, "outputLang"?: string, "stream"?: boolean }` (defaults `"en"` -> `"zh"`); returns `TranslateTextResponse` or `TranslateTextProgress` (max 64 jobs, HTTP 429 when full, HTTP 503 when backend unavailable, 120s retention for completed jobs).
  - `GET /api/plugins/codex-deck.translation/routes/translations/:id` — returns `TranslateTextProgress` snapshot (404 if missing/expired).
  - `GET /api/plugins/codex-deck.translation/routes/translations/:id/stream` — SSE stream emitting `translation` events and 15s `heartbeat` events.

## AI Assistant Guidance

- Check `/doc/settings/translation` and `GET /api/codex-deck/config` (or `/api/codex-deck/config/homes/<homeId>`) to inspect active translation settings; edits apply live on the next translation without restarting Deck.
- On non-macOS hosts, or macOS without Xcode Command Line Tools / installed language packs, recommend `translation_backend = "provider"` or `"command"`.
- Never request or echo chat provider API keys/credentials, never configure untrusted shell commands in `translation_command`, never modify plugin registry files directly, and never trigger Fix dangling automatically.
