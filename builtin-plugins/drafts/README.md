# Drafts (`codex-deck.drafts`)

Keep unsent composer messages in the browser per conversation across switches and reloads, and mark sessions that have an unsent draft.

- **ID:** `codex-deck.drafts` (UUID `7516640a-1609-4087-a442-7fbddc39ec19`)
- **Required / Optional:** Optional (`canDisable: true`, replaceable)
- **Default enabled:** `true` (`splitFrom: "codex-deck.sessions"`)
- **Homes:** `codex`, `agent`, `chat`
- **Dependencies:** None
- **Source:** `builtin` (client-only)

## What it does

- Activates browser draft persistence via `keepDrafts()` for the lifetime of the client module (`builtin-plugins/drafts/client.tsx`).
- Stores and restores unsent composer text in `localStorage` (with an in-memory fallback map when storage is unavailable or exceeds quota) keyed by `codex-deck.draft.v1:["<scope>","<kind>","<id>"]`.
- Scopes drafts per connection, machine, and selected Codex home using `DraftScope` (`[configScopeKey, selectedCodexHomeId]`).
- Synchronizes draft state across open browser tabs via `window` `storage` events and ensures late sends do not erase newer edits (`clearSubmittedDraft`).
- Renders an inline `Draft` badge (`DraftMark`, title `"Unsent message"`) beside session titles in the session list when a non-whitespace draft exists, and enables the session list's `Draft` filter; when disabled, `useDraftsKept()` is `false` so composers start empty and nothing is persisted.

## UI & Server Surfaces

- **UI registrations:** None via `ctx.*` (`panes`, `views`, `settings`, `slots`, `commands`, and `fileViewers` are unused); exports `DraftScope`, `DraftMark`, `useDraftKey`, `useDraftsKept`, `readDraft`, `saveDraft`, and `clearSubmittedDraft` consumed by `web/components/message-composer.tsx`, `web/components/llm-workspace.tsx`, and `builtin-plugins/sessions/session-row.tsx`.
- **Services & HTTP routes:** None (no server module in `builtin-plugins/server.ts`, no exposed RPC services, and no `/routes/*` endpoints).

## AI Assistant Guidance

All HTTP URLs below use `<origin>` (the dynamic Codex Deck server URL from `/doc`); append `?codexHome=<id>` for secondary Codex homes.

- Help users troubleshoot missing drafts by checking whether `codex-deck.drafts` is enabled in the active home, whether they switched homes/machines (`DraftScope`), or whether browser `localStorage` is restricted (which falls back to page-lifetime in-memory storage).
- Explain that clearing a composer or submitting a message removes its `localStorage` entry unless the user already typed newer text before submission completed.
- Inspect plugin status and docs via `GET <origin>/doc/plugins/codex-deck.drafts`, `GET <origin>/doc/plugins/codex-deck.drafts/config`, or `GET <origin>/api/plugins` (with `?codexHome=<id>` for non-main homes).
- **Guardrails:** Never edit `<home>/codex-deck/plugin-registry.json` directly, never expose or ask for credentials, and never trigger Fix dangling (`fixDanglingTurns`) automatically.
