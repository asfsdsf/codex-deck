# Configuration diagnostics (`codex-deck.diagnostics`)

Inspect Codex configuration layers, value origins, and managed requirements for the current host or conversation scope.

- **ID**: `codex-deck.diagnostics` (UUID: `42086cbe-87b2-46cd-ad5a-03520c7ac573`)
- **Required / Optional**: Optional (`canDisable: true`, replaceable)
- **Default enabled**: `true`
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None in manifest (`dependsOn` unset; server injects the core `codex` service)
- **Source**: builtin

## What it does

- Queries the connected Codex app-server (`api/codex-diagnostics.ts` `readConfigDiagnostics`) for effective configuration (`config/read` with `includeLayers: true`) and managed requirements (`configRequirements/read`).
- When a `threadId` is provided, resolves the conversation's `cwd` via `thread/read` (`includeTurns: false`) and passes it to `config/read`; falls back to host defaults if `cwd` is unavailable.
- Preserves partial snapshots and surfaces non-fatal `errors` if either `config/read` or `configRequirements/read` fails or is unsupported.
- Redacts sensitive fields (`redactDiagnostics`) before data reaches the browser: secret-like keys (`api_key`, `token`, `password`, `secret`, `authorization`, `credential`, `private_key`, `client_cert`), env/header maps (`env`, `environmentVariables`, `headers`, `http_headers`, `env_http_headers`), URL credentials/query/hash parameters, `Bearer`/`Basic` headers, and `sk-`/`rk-`/`pk-` tokens.
- Subscribes to `"diagnostics"` native state events (`useNativeSnapshot`) and supports manual refresh.

## UI & Server Surfaces

- **Dialog view**: `debug-config` ("Configuration diagnostics") — `view:codex-deck.diagnostics/debug-config`
- **Command**: `/debug-config` (`id: "debug-config"`, "Configuration diagnostics") — navigates to view `debug-config`
- **Server HTTP route** (`builtin-plugins/diagnostics/server.ts`):
  - `GET /api/plugins/codex-deck.diagnostics/routes/debug-config` (optional `?threadId=<id>`)
- **Injected service**: `codex` (`CodexFacadeService.getConfigDiagnostics`)

## AI Assistant Guidance

- Use `GET /api/plugins/codex-deck.diagnostics/routes/debug-config` (with `?threadId=<id>` when scoping to a conversation's working directory) to diagnose which layer (`packagedDefaults`, `mdm`, `system`, `enterpriseManaged`, `user`, `project`, `sessionFlags`, legacy managed files) supplied a setting or why a layer was disabled (`disabledReason`).
- Inspect plugin metadata and docs via `/doc/plugins/codex-deck.diagnostics` and `/doc/plugins/codex-deck.diagnostics/config`.
- Remind users that per-turn conversation overrides are separate from this host configuration snapshot and that credential/environment values are intentionally redacted.
- **Safety guardrails**: Never edit `<home>/codex-deck/plugin-registry.json` directly, never ask for or attempt to unmask redacted secrets, and never trigger `fixDanglingTurns` automatically.
