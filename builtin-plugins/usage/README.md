# Usage dashboard (`codex-deck.usage`)

Inspect Codex account rate limits, usage history, per-conversation cost/token estimates, and rate-limit reset credits.

- **ID**: `codex-deck.usage` (UUID: `6cc7c971-80df-417d-9a38-a5760fc6a96d`)
- **Required / Optional**: Optional (`canDisable: true`, replaceable)
- **Default enabled**: `true`
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None in manifest (`dependsOn` unset; server injects the core `codex` service)
- **Source**: builtin

## What it does

- Reads three Codex app-server endpoints in parallel via `Promise.allSettled` (`api/codex-native.ts` `readUsageDashboard`), preserving partial data and reporting section-level `errors`:
  - `account/rateLimits/read` — primary/secondary windows (`usedPercent`, `windowDurationMins`, `resetsAt`), `rateLimitReachedType`, `ordinaryUsageAllowed`, `credits`, and `rateLimitResetCredits`.
  - `account/usage/read` — account summary (`lifetimeTokens`, `peakDailyTokens`, `currentStreakDays`, `longestStreakDays`, `longestRunningTurnSec`) and `dailyUsageBuckets`.
  - `account/usage/read` with `{ threadId }` (when a conversation is selected) — estimated credits micros, USD micros, and per-model/reasoning-effort/speed token groups.
- Supports redeeming an available `codexRateLimits` reset credit via `account/rateLimitResetCredit/consume` with a client-generated `idempotencyKey` (`crypto.randomUUID()`, reused on retry for the same credit selection) and explicit two-step confirmation in the UI.
- Refreshes via `"usage"` native state events (`useNativeSnapshot`), a 30-second visible-tab interval, and a manual **Refresh usage** button.

## UI & Server Surfaces

- **Dialog view**: `usage` ("Usage dashboard") — `view:codex-deck.usage/usage`
- **Command**: `/usage` (`id: "usage"`, "Usage dashboard") — navigates to view `usage`
- **Server HTTP routes** (`builtin-plugins/usage/server.ts`, where `<origin>` is the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary homes):
  - `GET <origin>/api/plugins/codex-deck.usage/routes/usage` (optional `?threadId=<id>`)
  - `POST <origin>/api/plugins/codex-deck.usage/routes/usage/reset-credit` (JSON body `{"idempotencyKey": "<1..200 chars>", "creditId"?: "<id>"}`)
- **Provided RPC services**: None
- **Injected service**: `codex` (`CodexFacadeService.readUsageDashboard`, `CodexFacadeService.consumeResetCredit`)

## AI Assistant Guidance

- Use `GET <origin>/api/plugins/codex-deck.usage/routes/usage` (optionally `?threadId=<id>`) to read current rate-limit windows, token usage history, and conversation estimates.
- Check live plugin state via `GET <origin>/api/plugins`, logs via `GET <origin>/api/plugins/codex-deck.usage/logs`, and configuration details via `/doc/plugins/codex-deck.usage` and `/doc/plugins/codex-deck.usage/config`.
- Remind users that conversation credit/USD figures are estimates supplied by Codex and billing may differ.
- **Safety guardrails**: Never call `POST <origin>/api/plugins/codex-deck.usage/routes/usage/reset-credit` without explicit user confirmation (it consumes an account reset credit). Never edit `<home>/codex-deck/plugin-registry.json` directly or trigger `fixDanglingTurns` automatically.
