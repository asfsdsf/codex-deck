# Files (`codex-deck.files`)

Browse, search, edit, preview, and upload workspace files inside the right pane.

- **ID**: `codex-deck.files`
- **Required / Optional**: Optional (`canDisable: true`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`
- **Dependencies**: None (`codex-deck.html-preview` depends on this plugin)
- **Source**: `builtin`

## What it does

- Displays a searchable, sortable workspace file tree (`Files` tab in the right pane) with Git change indicators when available.
- Previews Markdown (with relative workspace image/link resolution), syntax-highlighted paged source code (with optional line-focus and line wrapping), images, PDFs, and plugin-contributed `fileViewers`.
- Supports inline UTF-8 text editing (up to 2 MB, single-page files) with optimistic compare-and-save (`expectedContent`) and atomic temporary-file writes.
- Supports uploading files or folders (up to 8 MB per file) without overwriting existing files, and exposes an AI `create-file` action (`uploadWorkspaceFile`).
- Confines all reads and writes to the session or workflow project root and blocks `.git` metadata access.

## UI & Server Surfaces

- **Right pane**: `id: "files"`, `title: "Files"`, `order: 10`, AI doc path `/doc/plugins/codex-deck.files` (patch address `pane.right:codex-deck.files/files`).
- **AI action**: `create-file` (creates one new UTF-8 file via `uploadWorkspaceFile` without overwriting).
- **Provided server service**: `files` (read-only methods `list`, `stat`, `read` exposed to browsers via `POST /api/plugins/services/files/:method`; `list` caps at 1000 entries, `read` defaults to 256 KiB and caps at 2 MiB).
- **Plugin HTTP routes** (mounted at `/api/plugins/codex-deck.files/routes/*`):
  - `POST /api/plugins/codex-deck.files/routes/sessions/:id/file-upload`
  - `PUT /api/plugins/codex-deck.files/routes/sessions/:id/file-content`
  - `POST /api/plugins/codex-deck.files/routes/workflow-project/:key/file-upload` (returns `409` in remote mode)
  - `PUT /api/plugins/codex-deck.files/routes/workflow-project/:key/file-content` (returns `409` in remote mode)
- **Core endpoints used by the pane**: `/api/sessions/:id/file-tree`, `/api/sessions/:id/file-tree/nodes`, `/api/sessions/:id/file-search`, `/api/sessions/:id/file-content`, and `/api/workflow-project/:key/...` equivalents.

## AI Assistant Guidance

- Use relative paths from the project root; reads/writes outside the project directory or inside `.git` are rejected.
- Inspect workspace files via `/api/sessions/<sessionId>/file-tree`, `/api/sessions/<sessionId>/file-search?q=...`, `/api/sessions/<sessionId>/file-content?path=...`, or `POST /api/plugins/services/files/read`, and fetch `/doc/plugins/codex-deck.files` when live plugin docs are needed.
- Never overwrite existing files with `create-file` or `file-upload`; for edits via `PUT .../file-content`, always pass the exact `expectedContent` to avoid `409` conflicts.
- Do not edit plugin registry files directly or trigger `fixDanglingTurns` ("Fix dangling") automatically.
