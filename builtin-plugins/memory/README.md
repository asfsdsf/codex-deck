# Memory insights (`codex-deck.memory`)

Inspect Codex Memory v2 readiness and per-conversation memory summaries inside the Memories dialog or a standalone view.

- **ID**: `codex-deck.memory` (UUID: `658cb993-65bc-4550-9c76-dfe14cf998d6`)
- **Required / Optional**: Optional (`canDisable: true`, replaceable)
- **Default enabled**: `true`
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None in manifest (`dependsOn` unset; server injects the core `codex` service)
- **Source**: builtin

## What it does

- Reads global Memory v2 readiness (`v2Ready` boolean and `v2ConsolidatedThreads` integer count) from the Codex app-server's `memory/status` RPC.
- Reads the active conversation's memory summary from `thread/memory/read` (`{ summary: string | null }`), automatically calling `resumeThread(id)` and retrying if the thread is not yet loaded in the app-server.
- Renders the **Memory readiness and summary** panel (`memory-insights.tsx`) both inline inside the **Memories** modal (`web/components/memories-modal.tsx` via the `memory.settings` slot) and in the standalone **Memory insights** dialog view, with a manual **Refresh** button.

## UI & Server Surfaces

- **Slot**: `memory.settings` (`id: "insights-inline"`, title `"Memory insights"`) — `slot.memory.settings:codex-deck.memory/insights-inline`
- **Dialog view**: `memory-insights` ("Memory insights") — `view:codex-deck.memory/memory-insights`
- **Command**: `/memory-insights` (`id: "memory-insights"`, "Memory insights") — navigates to view `memory-insights`
- **Server HTTP routes** (`builtin-plugins/memory/server.ts`):
  - `GET /api/plugins/codex-deck.memory/routes/memories/status`
  - `GET /api/plugins/codex-deck.memory/routes/threads/:id/memory`
- **Injected service**: `codex` (`CodexFacadeService.readMemoryStatus`, `CodexFacadeService.readThreadMemory`)

## AI Assistant Guidance

- Use `GET /api/plugins/codex-deck.memory/routes/memories/status` to check whether Memory v2 is ready and how many threads are consolidated, and `GET /api/plugins/codex-deck.memory/routes/threads/<id>/memory` to inspect a thread's memory summary.
- Note that toggling memory usage/generation (`memories.use_memories`, `memories.generate_memories`) lives in Codex CLI memory settings (`GET`/`POST /api/codex/memories` and the **Memories** dialog), not inside `codex-deck.memory`'s plugin config.
- If a thread summary is `null`, note that memory use may be disabled or no summary exists yet for that thread.
- **Safety guardrails**: Never call `POST /api/codex/memories/reset` without explicit user confirmation (it permanently clears local memory files and rollout summaries), never edit `<home>/codex-deck/plugin-registry.json` directly, and never trigger `fixDanglingTurns` automatically.
