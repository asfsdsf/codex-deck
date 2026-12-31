# Configuring Core (`codex-deck.core`)

> **Server origin**: Replace `<origin>` below with the dynamic Codex Deck server URL from `/doc`. Append `?codexHome=<id>` when targeting a secondary Codex home.

## Where settings live

- **Standalone plugin config (`GET/PUT <origin>/api/plugins/codex-deck.core/config`)**: None. `codex-deck.core` does not define or read per-plugin configuration keys (`config` is `null` by default).
- **Codex home `config.toml` & environment**: `systemPrompt` reads top-level `model` and `sqlite_home` from the home's `config.toml`, resolves `CODEX_CLI_PATH` (defaulting to `codex`), and passes home proxy environment variables.
- **Internal state (`ctx.storage` & `ctx.dataDir`)**: Stores turn-end markers, manual-action timestamps, guarded submission intents, AI assistant bindings, and plugin-owned Codex session mappings under `<codex-home>/codex-deck/plugin-data/codex-deck.core/`.
- **Secrets**: None stored or read via plugin secrets.

## Supported Options

`codex-deck.core` has no plugin-specific `config` keys and registers no UI contributions in `plugins.patch.jsonc`.

| Surface | Address / File | Effect |
| --- | --- | --- |
| Home model & DB path | `<codex-home>/config.toml` (`model`, `sqlite_home`) | Sets default model for `systemPrompt.base()` and SQLite state DB location |
| Codex binary override | `CODEX_CLI_PATH` env var | Overrides the `codex` binary used by `systemPrompt` |
| Plugin config JSON | `<origin>/api/plugins/codex-deck.core/config` | Unused (`null` by default) |

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `false` (required built-in). Calling `POST <origin>/api/plugins/codex-deck.core/enabled` with `{"enabled":false}`, running `codex-deck plugin disable codex-deck.core`, or setting `"enabled": false` in `plugins.patch.jsonc` is rejected.
- **Replaceable (`replaceable`)**: `false` (`codex-deck.core` is in `PROTECTED_PLUGINS`). Calling `POST <origin>/api/plugins/codex-deck.core/replacement` (body `{"with":"<replacementId>"}` or `{"with":null}`), running `codex-deck plugin replace`, or setting `replaceWith` in `plugins.patch.jsonc` is rejected.
- **Restart**: `POST <origin>/api/plugins/codex-deck.core/restart` restarts the plugin host entry if needed (ask the user before restarting).

## Exposed RPC Service API (HTTP)

`codex-deck.core` provides seven services (`sessions`, `bridge`, `ai`, `codexSessions`, `chat`, `codex`, `systemPrompt`) and registers **no** custom `/api/plugins/codex-deck.core/routes/*` endpoints. Six services expose browser/HTTP-callable methods (`CORE_EXPOSED`); `codex` is plugin-only.

- **Invocation format**:
  `POST <origin>/api/plugins/services/<service>/<method>` with `-H "Content-Type: application/json"` and `-d '{"params": {...}}'`
- **Async job responses**:
  - HTTP `200` returns `{"done":true,"result":...}` immediately.
  - HTTP `202` returns `{"done":false,"jobId":"<id>"}`. Poll `GET <origin>/api/plugins/jobs/<jobId>` (optional `?waitMs=<ms>`) or cancel with `DELETE <origin>/api/plugins/jobs/<jobId>`.

### Service `sessions` (all exposed methods are read-only)
Plugin-only methods (`list`, `submitGuarded`, `submission`, `abandon`) are not HTTP-exposed.

| Method | `params` schema | Returns |
| --- | --- | --- |
| `state` | `{"threadId": string}` | `SessionState` (`cwd`, `codexHome`, `interactive`, `activeTurnId`, `pendingInteraction`, `queuedMessages`, `revision`, `manualActionAt`, `turns`) |
| `turns` | `{"threadId": string, "afterTurnId"?: string, "latest"?: boolean, "limit"?: integer}` (`limit` default `100`, max `1000`) | `SessionTurn[]` |
| `lastTurnEnd` | `{"threadId": string}` | `SessionTurnEnd \| null` |
| `items` | `{"threadId": string, "cursor"?: string \| null, "types"?: string[], "maxBytes"?: integer}` (`types` max `64`; `maxBytes` default `1048576`, max `8388608`) | `SessionItemsPage` (`items`, `cursor`, `reset`, `done`) |
| `tree` | `{"threadId": string}` | `SessionTree` (`rootThreadId`, `nodes`, max `512` nodes / depth `64`) |

### Service `bridge` (all exposed methods are read-only)
Session key format: Codex `<threadId>`, agent `<encodeURIComponent(agentId)>/<encodeURIComponent(sessionId)>`, or chat `llm:<providerId>/<conversationId>`.

| Method | `params` schema | Returns |
| --- | --- | --- |
| `homes` | `{}` (or omit `params`) | `BridgeHome[]` (`id`, `kind`: `"codex" \| "agent" \| "chat"`, `label`) |
| `list` | `{"home"?: string, "limit"?: integer}` (`home` defaults to current Codex home; `limit` default `100`, max `1000`) | `BridgeSessionSummary[]` |
| `state` | `{"session": string}` | `BridgeSessionState` (`session`, `home`, `kind`, `cwd`, `running`, `activeTurnId`) |
| `turns` | `{"session": string, "afterTurnId"?: string, "latest"?: boolean, "limit"?: integer}` (`limit` default `100`, max `1000`) | `BridgeTurn[]` |
| `messages` | `{"session": string, "turnId"?: string, "afterId"?: string, "kinds"?: ("user" \| "assistant" \| "reasoning" \| "tool" \| "other")[], "limit"?: integer}` (`limit` default `200`, max `1000`) | `BridgeMessagesPage` (`messages`, `next`) |

### Service `ai`
Plugin-only method (`complete`) is not HTTP-exposed. Optional top-level `"pluginId": "<id>"` alongside `"params"` namespaces the assistant binding (`null` if omitted).

| Method | `params` schema | Confirmation / Notes |
| --- | --- | --- |
| `homes` | `{}` | Read-only. Returns `AiHome[]`. |
| `destination` | `{"key": string, "homeId"?: string}` | Read-only when `homeId` is omitted; **Mutating (requires explicit user confirmation)** when `homeId` is provided (saves preferred home for `key`). |
| `get` | `{"key": string, "homeId"?: string, "includeMessages"?: boolean}` | Read-only. Returns `AiSessionView \| null` (latest 40 turns; never starts a session). |
| `send` | `{"key": string, "homeId"?: string, "requestId": string, "text": string, "expectedSession": string \| null, "preset"?: string, "cwd"?: string \| null, "composer"?: {"model"?: string, "effort"?: string, "serviceTier"?: string \| null, "collaborationMode"?: {"mode": string} \| null, "permissionKey"?: string, "checkout"?: SessionCheckout, "agentSelection"?: {"model"?: string, "effort"?: string}, "attachments"?: string[]}}` | **Mutating — requires explicit user confirmation before executing.** Creates/sends an assistant turn. `expectedSession` is required (`null` when unbound); `preset` (<= 64 KiB) is required on first send. Checkout and agent selection are creation-only. If `get` returns `needsPreset: true`, retry with the preset on the same bound session. |
| `unbind` | `{"key": string, "homeId"?: string, "session": string}` | **Mutating/destructive — requires explicit user confirmation before executing.** Detaches `session` from `key` (native history is kept). |

### Services `codexSessions`, `chat`, and `systemPrompt`
Plugin-only methods (`codexSessions.ensure/submit/get/interrupt/abandon/list/remove`, `chat.complete`) are not HTTP-exposed.

| Service | Method | `params` schema | Returns |
| --- | --- | --- | --- |
| `codexSessions` | `homes` | `{}` | Read-only. `CoreCodexHome[]` |
| `chat` | `providers` | `{}` | Read-only. `ChatProvider[]` (`id`, `label`, `model`, `reasoningEffort`) |
| `systemPrompt` | `base` | `{"model"?: string \| null, "cwd"?: string \| null}` | Read-only (cached 10 min). `SystemPromptBase` (`text`, `model`, `source`: `"cli" \| "rollout"`) |

### `curl` Examples

```bash
# Check plugin status via GET /api/plugins
curl -sS "<origin>/api/plugins"

# Read session state and sub-agent tree
curl -sS -X POST "<origin>/api/plugins/services/sessions/state" \
  -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<threadId>"}}'

curl -sS -X POST "<origin>/api/plugins/services/sessions/tree" \
  -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<threadId>"}}'

# List bridged homes and sessions
curl -sS -X POST "<origin>/api/plugins/services/bridge/homes" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

curl -sS -X POST "<origin>/api/plugins/services/bridge/list" \
  -H "Content-Type: application/json" \
  -d '{"params":{"limit":20}}'

# Resolve default system prompt for a model and project directory
curl -sS -X POST "<origin>/api/plugins/services/systemPrompt/base" \
  -H "Content-Type: application/json" \
  -d '{"params":{"model":"gpt-5","cwd":"/path/to/project"}}'

# Mutating: send a message to an unbound AI assistant (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/services/ai/send" \
  -H "Content-Type: application/json" \
  -d '{"params":{"key":"my-assistant","requestId":"req-1","expectedSession":null,"preset":"You are a helpful assistant.","text":"Summarize recent changes."}}'
```

## AI Assistant Guidance & Safety

- **API-first rule**: Prefer calling these documented HTTP / RPC endpoints via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or registered `deck-action` supports the requested operation.
- Verify plugin status via `GET <origin>/api/plugins`, logs via `GET <origin>/api/plugins/codex-deck.core/logs`, live docs via `<origin>/doc/plugins/codex-deck.core`, and home configuration via `<origin>/doc/homes/codex` or `GET <origin>/api/codex/homes`.
- Always ask for explicit user confirmation before calling mutating RPC methods (`ai.send`, `ai.unbind`, or `ai.destination` with `homeId`) or restarting the plugin.
- Never trigger Fix dangling automatically.
- Do not manually edit files inside `plugin-data/codex-deck.core/`, `plugin-registry.json`, or `plugins.patch.jsonc` lock directories; use the documented HTTP APIs or `codex-deck` CLI.
- Never ask for or expose credentials, tokens, or `secrets.json` contents.
