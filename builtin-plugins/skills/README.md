# Skills (`codex-deck.skills`)

Right-pane catalog for inspecting and toggling Codex CLI skills per session or workflow project.

- **ID**: `codex-deck.skills`
- **Kind**: Optional (`canDisable: true`, replaceable)
- **Default enabled**: `true`
- **Homes**: `codex`
- **Dependencies**: None
- **Source**: `builtin`

## What it does

- Registers the **Skills** tab in the right pane (`SkillsPane`), scoped to the active `threadId`, `workflowKey`, or `sessionId`.
- Lists installed skills with search and status filters (`All`, `Enabled`, `Disabled`) plus any skill-loading `errors` returned by Codex.
- Displays skill details: display name, name, enabled status, description, `scope`, `path`, `interface.defaultPrompt`, and `dependencies.tools`.
- Lets users enable or disable individual skills directly from the detail view via Codex CLI (`skills/config/write`).
- Refreshes the skills catalog automatically whenever the Skills right pane opens (`builtinShell.refreshSkills()`).

## UI & Server Surfaces

- **Right pane**: `id: "skills"`, `title: "Skills"`, `order: 40`, AI doc `/doc/plugins/codex-deck.skills`
- **Command**: `id: "skills"`, `title: "Skills"`, `requiresSession: true` (opens right pane `skills`)
- **Plugin server routes**: None (client-only built-in; no `/api/plugins/codex-deck.skills/routes/*`)
- **Core HTTP endpoints used by the UI**:
  - `GET /api/sessions/:id/skills` — list skills and parse errors for the session's project directory
  - `POST /api/sessions/:id/skills/config` — toggle a skill (`{"path": "<skillPath>", "enabled": true|false}`)
  - `GET /api/workflow-project/:key/skills` — list skills for a workflow project (local mode only; `501` in remote mode)
  - `POST /api/workflow-project/:key/skills/config` — toggle a skill for a workflow project (local mode only; `501` in remote mode)

## AI Assistant Guidance

- Read live plugin metadata at `/doc/plugins/codex-deck.skills` or inspect session skills via `GET /api/sessions/<sessionId>/skills` before proposing changes.
- Ask which skill path and scope (`user`, `repo`, `system`, etc.) the user intends before modifying `SKILL.md` files or toggling skill state.
- If a skill is missing or shows an error notice in the Skills pane, check that the session has a valid project directory (`cwd`) and inspect the reported `errors[].path` and `errors[].message`.
- Never edit `plugin-registry.json` directly and never trigger Fix dangling (`fixDanglingTurns`) automatically.
