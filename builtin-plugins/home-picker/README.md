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
- Shows live activity beside the current home and in every row of the menu. Gray means no sessions are open, green means sessions are open and idle, and a cyan spinner means work is running. A pulsing amber dot takes priority when a session needs input. An amber spinner indicates startup or session loading. Red indicates an unavailable home or a failed start. A hollow ring means the status is still loading or could not be read.
- Click the indicator to see counts. Choose **Running** or **Waiting for you** to see matching sessions across projects, including side chats. The shortcut clears search and project filters and leaves saved view preferences intact. Chat providers show replies in progress.
- **Stop idle sessions** releases idle sessions in the selected home for all connected pages after confirmation. **Restart Codex server** waits for the home to be idle before it can be used. For a shared daemon, **Reconnect to Codex server** reconnects only Codex Deck. These actions keep session history. Stopped agents offer **Start agent**.
- Embeds an inline global assistant button (`AiButton`, id `"origin"`) linking to `/doc/homes/codex`, `/doc/homes/agents`, or `/doc/homes/chat`.
- Provides menu actions to add a Codex home (`onAddHome`), add a chat provider (`onAddProvider`), or add an agent home (`onAddAgent`).

## UI & Server Surfaces

- **Registered shell component** (`ctx.components.register` via `partsClient`):
  - `app.home-picker` (`CodexHomeSelector`)
- **HTTP routes / services**: None of its own (`builtin-plugins/server.ts` has no server entry). The shell reads `GET /api/codex-homes/activity` without starting inactive homes. It refreshes on `codex-deck.home-picker/activity-changed` over local SSE or polls through the remote transport. Hidden pages refresh when they become visible.
- Codex actions use `POST /api/codex/home/stop-idle` and `POST /api/codex/home/restart` with `?codexHome=<id>` and a JSON body. Agent actions use the Agents service on Main.

## AI Assistant Guidance

- Inspect configured homes and multi-home routing via `/doc/homes`, `/doc/homes/codex`, `/doc/homes/agents`, `/doc/homes/chat`, and `GET /api/codex-homes`.
- Inspect plugin details via `/doc/plugins/codex-deck.home-picker` or `GET /api/plugins`.
- When users ask how to switch between Codex homes, ACP agent homes (`codex-deck.agents`), or chat providers, explain the picker menu and its **Add Codex home** / **Add chat provider** / **Add agent home** actions.
- Never ask for API keys or provider credentials, and never modify `plugin-registry.json` or Codex home configuration files directly outside sanctioned endpoints/UI.
