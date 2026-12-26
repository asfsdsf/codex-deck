# Files (`codex-deck.files`)

Browse, search, edit, preview, and upload workspace files inside the right pane.

- **ID**: `codex-deck.files` (`58a7bbe2-c49a-4d7e-82f2-384354101daf`)
- **Required / Optional**: Optional (`canDisable: true`, `replaceable: true`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`
- **Dependencies**: None (`codex-deck.html-preview` depends on this plugin)
- **Source**: `builtin`

## What it does

- Displays a searchable, sortable workspace file tree (`Files` tab in the right pane) with Git change indicators when available.
- Previews Markdown (with relative workspace image/link resolution), syntax-highlighted paged source code (with optional line-focus and line wrapping), images, PDFs, and plugin-contributed `fileViewers`.
- Supports inline UTF-8 text editing (up to 2 MB, single-page files) with optimistic compare-and-save (`expectedContent`) and atomic temporary-file writes.
- Supports uploading files or folders (up to 8 MB per file) without overwriting existing files, and exposes an AI `create-file` action (`uploadWorkspaceFile`).
- Opens file links from messages in Files. Absolute paths inside the active project open as workspace files. An explicit link to a file outside the project opens a read-only preview of that file, including any requested line.
- Keeps the file tree, search, path input, linked assets, editing, and uploads within the project. Git metadata stays blocked.

## UI & Server Surfaces

All HTTP endpoints below use `<origin>`, the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` for secondary Codex homes).

- **Right pane**: `id: "files"`, `title: "Files"`, `order: 10`, AI doc path `/doc/plugins/codex-deck.files` (patch address `pane.right:codex-deck.files/files`).
- **AI action**: `create-file` (creates one new UTF-8 file via `uploadWorkspaceFile` without overwriting).
- **Provided server service**: `files` (read-only methods `list({ threadId, path? })`, `stat({ threadId, path })`, `read({ threadId, path, maxBytes? })` exposed via `POST <origin>/api/plugins/services/files/:method`; `list` caps at `1000` entries, `read` defaults to `256 KiB` and caps at `2 MiB`).
- **Plugin HTTP routes** (mounted at `<origin>/api/plugins/codex-deck.files/routes/*`):
  - `POST <origin>/api/plugins/codex-deck.files/routes/sessions/:id/file-upload`
  - `PUT <origin>/api/plugins/codex-deck.files/routes/sessions/:id/file-content`
  - `POST <origin>/api/plugins/codex-deck.files/routes/workflow-project/:key/file-upload` (returns `409` in remote mode)
  - `PUT <origin>/api/plugins/codex-deck.files/routes/workflow-project/:key/file-content` (returns `409` in remote mode)
- **Core endpoints used by the pane**: `<origin>/api/sessions/:id/file-tree`, `<origin>/api/sessions/:id/file-tree/nodes`, `<origin>/api/sessions/:id/file-search`, `<origin>/api/sessions/:id/file-content`, and `<origin>/api/workflow-project/:key/...` equivalents.

## AI Assistant Guidance

- Prefer calling the documented HTTP / RPC endpoints via `curl` (or proposing `create-file`) instead of using browser control (`codex-deck-browser` / clicking the UI).
- Use project-relative paths for workspace operations. The read-only preview for an absolute message link grants no access to its directory or neighboring files.
- Inspect workspace files via `GET <origin>/api/sessions/<sessionId>/file-tree`, `GET <origin>/api/sessions/<sessionId>/file-search?q=...`, `GET <origin>/api/sessions/<sessionId>/file-content?path=...`, or `POST <origin>/api/plugins/services/files/{list,stat,read}`. Fetch `<origin>/doc/plugins/codex-deck.files` and `/config` for live docs.
- Never overwrite existing files with `create-file` or `file-upload`; for edits via `PUT .../file-content`, confirm with the user first and pass the exact `expectedContent` to avoid `409` conflicts.
- Do not edit plugin registry files directly or trigger `fixDanglingTurns` ("Fix dangling") automatically.
