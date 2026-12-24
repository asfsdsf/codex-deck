# Home picker (`codex-deck.home-picker`)

Required shell-part built-in that renders the selector for switching between Codex homes, ACP agent homes, and LLM chat providers.

- **ID**: `codex-deck.home-picker` (`e675e57c-1ae0-4f9e-bbbb-7ed8d91cd35c`)
- **Required**: Yes (`canDisable: false`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (`hasClient: true`, shell part)

## What it does

- Registers `CodexHomeSelector` (`app.home-picker`), displaying available Codex homes, agent homes (`kind: "agent"`), and chat providers (`kind: "llm"`) with availability notes and default/kind badges.
- Shows an optional home run-status indicator (`up`, `starting`, or `down` with a manual start button when `down` and `onStart` is provided).
- Embeds an inline assistant button (`AiButton`, id `"origin"`) scoped to the selected home, linking to `/doc/homes/codex`, `/doc/homes/agents`, or `/doc/homes/chat`.
- Provides menu actions to add a Codex home (`onAddHome`), add a chat provider (`onAddProvider`), or add an agent home (`onAddAgent`).

## UI & Server Surfaces

- **Registered shell component** (`ctx.components.register` via `partsClient`):
  - `app.home-picker` (`CodexHomeSelector`)
- **HTTP routes / services**: None of its own (`builtin-plugins/server.ts` has no server entry). Receives home descriptors (`CodexHomeDescriptor[]`) and callbacks from the app shell.

## AI Assistant Guidance

- Inspect configured homes and multi-home routing via `/doc/homes`, `/doc/homes/codex`, `/doc/homes/agents`, `/doc/homes/chat`, and `GET /api/codex-homes`.
- Inspect plugin details via `/doc/plugins/codex-deck.home-picker` or `GET /api/plugins`.
- When users ask how to switch between Codex homes, ACP agent homes (`codex-deck.agents`), or chat providers, explain the picker menu and its **Add Codex home** / **Add chat provider** / **Add agent home** actions.
- Never ask for API keys or provider credentials, and never modify `plugin-registry.json` or Codex home configuration files directly outside sanctioned endpoints/UI.
