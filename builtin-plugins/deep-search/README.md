# Deep search (`codex-deck.deep-search`)

Show matching message snippets under each session found by a deep search, and jump directly to a matching message when clicked.

- **ID:** `codex-deck.deep-search` (UUID `a75ba9a0-582b-4e50-9fea-25a80d1d57af`)
- **Required / Optional:** Optional (`canDisable: true`, replaceable)
- **Default enabled:** `true` (`splitFrom: "codex-deck.sessions"`)
- **Homes:** `codex`
- **Dependencies:** `codex-deck.sessions`
- **Source:** `builtin` (client + server)

## What it does

- Renders matching message previews beneath each Codex session row returned by a deep search (`SearchResults` in `builtin-plugins/deep-search/search-results.tsx`).
- Batches visible session rows with an 80 ms debounce (up to 8 session IDs per request) so fast scrolling does not flood the backend.
- Searches visible conversation messages in reverse order using the same text-normalization and moderation rules as in-conversation find (`normalizeConversationSearchQuery`, `buildConversationSearchUnits`), returning up to 3 snippets per session (`{ messageNumber, blockIndex, before, match, after }`).
- Displays `"Finding messages…"`, `"Preview unavailable"` (on request failure), or `"Match in session data"` when no visible message snippet matches, and opens the conversation at the clicked match (`open({ messageNumber, blockIndex })`) with `query` in the find bar.

## UI & Server Surfaces

- **Slot:** `session-list.search-result` — piece ID `messages`, title `"Matching messages"` (patch address `slot.session-list.search-result:codex-deck.deep-search/messages`).
- **Panes / Views / Settings / Commands / File viewers:** None.
- **Services:** None provided or injected.
- **HTTP routes:**
  - `POST /api/plugins/codex-deck.deep-search/routes/snippets` — accepts `{ query: string, ids: string[], includeAttached?: boolean }` (`query` 1–500 trimmed chars, `ids` 1–8 strings; returns `400` otherwise) and returns `Record<string, SessionSearchSnippet[]>`. Attached sessions are skipped unless `includeAttached === true`.

## AI Assistant Guidance

- When deep-search rows show `"Finding messages…"`, `"Preview unavailable"`, or `"Match in session data"`, check that `codex-deck.deep-search` is active, inspect `GET /api/plugins/codex-deck.deep-search/logs`, or test `POST /api/plugins/codex-deck.deep-search/routes/snippets` with a sample `{ "query": "...", "ids": ["<sessionId>"] }`.
- Note that deep search itself runs on `codex` homes only (ACP agent homes do not expose message-text search) and requires `codex-deck.sessions`.
- Inspect plugin docs and state via `GET /doc/plugins/codex-deck.deep-search` and `GET /doc/plugins/codex-deck.deep-search/config`.
- **Guardrails:** Never edit `plugin-registry.json` manually, never trigger Fix dangling automatically, and never leak session content or credentials outside the user's request.
