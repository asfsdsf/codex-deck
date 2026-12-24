# Conversation recap (`codex-deck.recap`)

Generate and view an in-memory catch-up summary and next action for a Codex conversation.

- **ID**: `codex-deck.recap` (`uuid`: `755ffd07-10f3-4f64-8081-aa4a2b0921bb`)
- **Type**: Optional (`canDisable: true`, `replaceable: true`)
- **Default enabled**: `true`
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None
- **Source**: `builtin`

## What it does

- Extracts visible `user`, `assistant`, and `summary` text from `getConversation(id)` using `recapHistory()` (`api/codex-recap.ts`), capped at 28,000 UTF-8 bytes (preserving up to 1,000 chars of the opening message plus `[Earlier conversation omitted]` and the latest tail when truncated).
- Runs an isolated, ephemeral, read-only Codex thread (`ephemeral: true`, `threadSource: "system"`, MCP servers/skills/web search/shell/tools disabled, `default_permissions: ":read-only"` or custom permission profile, `rejectInteraction` safety guard, 60s timeout, 8,192-byte output cap).
- Enforces a JSON output schema (`summary` <= 700 chars, `next_action` <= 200 chars or `null`), auto-starts when the `/recap` view opens, and tracks status (`generating` | `completed` | `failed`) via `recap` native state events.

## UI & Server Surfaces

- **Dialog view**: `recap` ("Conversation recap") — patch address `view:codex-deck.recap/recap`.
- **Command**: `/recap` (`id: "recap"`, `requiresSession: true`) — opens the `recap` view; patch address `command:codex-deck.recap/recap`.
- **Injected server service**: `codex` (`CodexFacadeService`).
- **HTTP routes** (mounted at `/api/plugins/codex-deck.recap/routes`):
  - `GET /api/plugins/codex-deck.recap/routes/threads/:id/recap` — returns `{ recap: ConversationRecap | null }`.
  - `POST /api/plugins/codex-deck.recap/routes/threads/:id/recap` — starts recap generation (reuses an active `generating` job for that thread; max 64 retained jobs) and returns `{ recap }` (HTTP 501 if unavailable).

## AI Assistant Guidance

- Read or trigger recaps via `GET` / `POST /api/plugins/codex-deck.recap/routes/threads/<threadId>/recap` or inspect `/doc/plugins/codex-deck.recap`.
- Recaps live solely in `RecapManager` memory while the Codex Deck process is running; restarting Deck or closing the Codex connection clears/cancels jobs.
- Conversations with no visible text history or missing model/provider/cwd metadata from `thread/resume` fail with an explicit error rather than guessing.
- Never modify plugin registry files directly and never trigger Fix dangling automatically.
