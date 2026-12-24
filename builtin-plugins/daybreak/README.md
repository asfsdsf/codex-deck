# Daybreak (`codex-deck.daybreak`)

Manage eligible Daybreak access for new turns in Codex conversations.

- **ID**: `codex-deck.daybreak` (`uuid`: `d09431e6-397d-4a0f-8f4d-36c2b67381ea`)
- **Type**: Optional (`canDisable: true`, `replaceable: true`)
- **Default enabled**: `true`
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None
- **Source**: `builtin`

## What it does

- Evaluates account, feature-flag, and model eligibility (`readDaybreak` in `api/codex-daybreak.ts`) for Codex cyber access programs (`standard`, `daybreakBlue`, `daybreakRed`).
- Displays the current `enabled` state, active model, eligibility `reason`, and expandable per-model `programs` list in the `/daybreak` dialog view.
- Persists per-thread `daybreakEnabled` via `thread/metadata/update` and emits `daybreak` native state events (`useNativeSnapshot("daybreak", ...)`).
- On `turn/start`, `CodexAppServerClient.applyDaybreakToTurn` resolves `thread.daybreakEnabled` (falling back to Codex `config.daybreakEnabled`) and attaches `cyberAccessProgram` (`daybreakBlue`/`daybreakRed` when enabled, or `standard` when off if supported).

## UI & Server Surfaces

- **Dialog view**: `daybreak` ("Daybreak selection") — patch address `view:codex-deck.daybreak/daybreak`.
- **Command**: `/daybreak` (`id: "daybreak"`, `requiresSession: true`) — opens the `daybreak` view; patch address `command:codex-deck.daybreak/daybreak`.
- **Injected server service**: `codex` (`CodexFacadeService`).
- **HTTP routes** (mounted at `/api/plugins/codex-deck.daybreak/routes`):
  - `GET /api/plugins/codex-deck.daybreak/routes/threads/:id/daybreak?model=<id>` — queries `thread/read`, `config/read`, `account/read`, `experimentalFeature/list`, and `model/list`; returns `DaybreakState` (`enabled`, `eligible`, `model`, `models`, `reason`).
  - `POST /api/plugins/codex-deck.daybreak/routes/threads/:id/daybreak` — body `{ "enabled": boolean, "model"?: string }`; checks `selectCyberProgram` when enabling, writes `thread/metadata/update`, and returns updated `DaybreakState` (HTTP 400 on invalid body, HTTP 501 if client methods are unavailable).

## AI Assistant Guidance

- Inspect live Daybreak eligibility via `GET /api/plugins/codex-deck.daybreak/routes/threads/<threadId>/daybreak` or `/doc/plugins/codex-deck.daybreak`.
- Eligibility requires `provider === "openai"`, experimental feature `cli_daybreak` enabled, and either `account.type === "chatgpt"` or `account.type === "apiKey"` with `api_key_cyber_access_programs` enabled; ephemeral conversations (`thread.ephemeral === true`) are ineligible.
- If `eligible` is `true` but the active model lacks `daybreakBlue` / `daybreakRed` in `availableAccessPrograms.cyber`, tell the user to pick a compatible model with `/model` before enabling.
- Changing experimental flags via `codex-deck.experimental` automatically refreshes `daybreak` snapshots.
- Never request or echo API keys/tokens, never edit plugin registry files directly, and never trigger Fix dangling automatically.
