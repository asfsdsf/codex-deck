# Agents (`codex-deck.agents`)

Run external coding agents over the Agent Client Protocol (ACP) alongside Codex homes and chat providers.

- **ID**: `codex-deck.agents`
- **Required**: Optional (`canDisable: true`)
- **Default enabled**: Yes
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Scope**: `global`
- **Source**: `builtin`

## What it does

- Spawns and manages ACP stdio processes for 17 built-in agent types (`claude`, `gemini`, `agy`, `opencode`, `qwen`, `goose`, `kimi`, `dsh`, `copilot`, `cursor`, `kiro`, `droid`, `auggie`, `codebuddy`, `qoder`, `vibe`, `hermes`) plus `custom` commands.
- Stores global agent home definitions under `<main home>/codex-deck/agents/<id>/agent.json` (locked via `agents.lock`); keeps session transcripts in each agent's own store and holds open views in memory while running.
- Tracks per-home process state (`up`, `starting`, `opening`, `failing`, `down`), stops idle agent processes after `idleMinutes`, and restarts homes using Main proxy when proxy settings change (once idle).
- Surfaces live session state, message queues/steering, permission approvals, slash commands, and model/mode/config pickers.
- Provides a server-side `extend(extension, options)` hook (`AgentExtension`: `loadHistory`, `describeSessions`, `describeSession`, `labelChoices`) used by additions such as `codex-deck.dsh-addition`.
- Offers the `agent.draft` slot before session creation. Its `setControls` callback supplies the regular composer toolbar's model and effort pickers. Deck checks any explicit model and effort choices against ACP before submitting the first message.
- The default-enabled [Agent config built-in](../agent-config/README.md) uses this slot to preview native defaults and provides an editor under **Current agent home**.
- Supplies `withConfigHome(agentId, work)` to server plugins for resolving native settings under the agent home lock without starting ACP. See [Agent additions](../../docs/ACP_AGENTS.md#agent-additions).
- Emits `codex-deck.agents/session-changed`, `codex-deck.agents/sessions-changed`, `codex-deck.agents/status-changed` and `codex-deck.agents/settings-changed` to browsers and `codex-deck.agents/turn-ended` server-side.

## UI & Server Surfaces

- **Client UI**: `hasClient: false` (UI is rendered directly by `codex-deck.workspace-views` (`app.agent-workspace`) and Settings → **Codex homes** / **Current agent home**).
- **Provided service**: `codex-deck.agents`
  - Browser-exposed methods (via `POST /api/plugins/services/codex-deck.agents/<method>`): `state`, `saveSettings`, `connect`, `status`, `authenticate`, `listSessions`, `newSession`, `openSession`, `listWorktrees`, `startWorktree`, `removeWorktree`, `watch`, `history`, `watchSessions`, `prompt`, `steer`, `cancel`, `respondPermission`, `setMode`, `setModel`, `setConfigOption`, `setAutoApprove`, `closeSession`, `stopIdleSessions`, `cancelQueued`, `editQueued`, `moveQueued`, `sendQueuedNow`.
  - Server-only methods include `origins`, `homeActivity`, `homes`, `withConfigHome`, `sessionCwd`, `sessionMessages`, `sessionMedia`, `knownSessions`, `sessionState`, `assistantHistory`, `promptAssistant` and `extend`.
- **Plugin HTTP routes** (`/api/plugins/codex-deck.agents/routes/*`): None.

## AI Assistant Guidance

- Read `/doc/homes/agents`, `/doc/guides/acp-agents`, and `/doc/plugins/codex-deck.agents` to inspect configured agent homes and executable availability (`resolvedCommand`, `unavailableReason`).
- Help users configure homes in **Settings → Codex homes → Agent homes** and per-home idle/proxy/env options in **Settings → Current agent home**.
- Never ask users to paste API keys or auth secrets into chat, never edit `plugin-registry.json`, and never trigger Fix dangling automatically.
