# Configuring Files (`codex-deck.files`)

All HTTP endpoints below use `<origin>`, the dynamic Codex Deck server URL shown in `/doc`. Append `?codexHome=<id>` when targeting a secondary Codex home.

## AI Assistant Usage (API-First)

- **Prefer HTTP / RPC APIs or registered `deck-action`s over browser control**: Call the documented `curl` endpoints below (or propose the registered `create-file` `deck-action` for creating a new UTF-8 file) instead of using `codex-deck-browser` or clicking the UI. Only fall back to browser automation when no API or action supports the requested operation.
- **Confirmation required for writes**: Always obtain explicit user confirmation before calling `POST .../file-upload` or `PUT .../file-content` (unless the user explicitly requested that file creation/edit). Never overwrite existing files with `file-upload`, and always pass exact `expectedContent` to `PUT .../file-content`.

## Where settings live

`codex-deck.files` has **no** standalone plugin config keys (`<origin>/api/plugins/codex-deck.files/config`), `config.toml` keys, plugin secrets, Settings UI page, or `localStorage` keys.

UI placement and plugin enablement/replacement are configured via:
- **Plugins window** or HTTP API (`POST <origin>/api/plugins/codex-deck.files/enabled`).
- **`plugins.patch.jsonc`** (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`, or via `GET`/`PUT <origin>/api/plugins/patches` and `codex-deck plugin patch`).

## Supported Options

| Target / Address | Keys | Type / Values | Default | Effect |
| --- | --- | --- | --- | --- |
| `plugins["codex-deck.files"]` | `enabled` | `boolean` | `true` | Enables or disables the plugin for the target scope. |
| `plugins["codex-deck.files"]` | `replaceWith` | `string \| null` | `null` | Runs another installed plugin instead of `codex-deck.files`. |
| `ui["pane.right:codex-deck.files/files"]` | `hidden` | `boolean` | `false` | Hides the `Files` tab in the right pane. |
| `ui["pane.right:codex-deck.files/files"]` | `order` | `number` | `10` | Changes tab ordering in the right pane. |
| `ui["pane.right:codex-deck.files/files"]` | `title` | `string` | `"Files"` | Overrides the right-pane tab label. |
| `ui["pane.right:codex-deck.files/files"]` | `priority` | `number` | — | Optional patch priority override. |

In-pane sort (`name` / `type`), `foldersFirst`, source wrapping, and unsaved edit drafts are ephemeral React component state and reset on reload.

## Exposed RPC Service API (HTTP)

`codex-deck.files` provides the read-only **`files`** service (`expose: ["list", "stat", "read"]`). All paths must be relative to the session's project root (`cwd`); absolute paths, `..`, NUL bytes, `.git` metadata, and symlinks resolving outside the root are rejected.

- **Endpoint format**: `POST <origin>/api/plugins/services/files/<method>` with `-H "Content-Type: application/json"` and `-d '{"params": {...}}'`
- **Responses**: HTTP `200` returns `{"done":true,"result":...}`. Long-running calls return HTTP `202` with `{"done":false,"jobId":"<id>"}` (poll `GET <origin>/api/plugins/jobs/<jobId>`, cancel with `DELETE <origin>/api/plugins/jobs/<jobId>`).

### Exposed Methods (`files`)

| Method | Parameters (`params`) | Defaults & Limits | Returns |
| --- | --- | --- | --- |
| `list` | `threadId` (`string`, required, max 256 chars), `path` (`string`, optional, max 4096 chars) | `path` defaults to `""` (project root); returns up to `1000` sorted entries (`truncated: true` if more), excluding `.git` | `{ path, entries: WorkspaceEntry[], truncated }` |
| `stat` | `threadId` (`string`, required, max 256 chars), `path` (`string`, required, max 4096 chars) | Resolves symlinks inside `cwd` and describes the target | `WorkspaceEntry` (`{ name, path, type: "file" \| "directory" \| "symlink" \| "other", size, modifiedAt }`) |
| `read` | `threadId` (`string`, required, max 256 chars), `path` (`string`, required, max 4096 chars), `maxBytes` (`number`, optional non-negative integer) | `maxBytes` defaults to `262144` (256 KiB), capped at `2097152` (2 MiB) | `{ path, size, content, encoding: "utf8" \| "base64", truncated }` |

### `curl` Examples (RPC Service)

```bash
# List workspace root entries for a session
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<sessionId>","path":""}}' \
  "<origin>/api/plugins/services/files/list"

# Stat a file or directory
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<sessionId>","path":"src/index.ts"}}' \
  "<origin>/api/plugins/services/files/stat"

# Read up to 64 KiB of a workspace file
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<sessionId>","path":"README.md","maxBytes":65536}}' \
  "<origin>/api/plugins/services/files/read"
```

## Custom HTTP Routes

Mounted under `<origin>/api/plugins/codex-deck.files/routes`. Both `sessions/:id` and `workflow-project/:key` scopes are supported (`workflow-project` routes return `409` in remote mode).

| Method & Path | Scope | Body Schema | Behavior & Safety |
| --- | --- | --- | --- |
| `POST .../routes/sessions/:id/file-upload` | Session | `{"path":"relative/file.txt","data":"<base64>"}` (`data` up to 8 MB decoded / 12 MB base64) | **Mutating — require explicit user confirmation.** Creates parent dirs and writes a **new** file (`wx`, returns `409` if file already exists). Blocks `.git`, `..`, NUL, and absolute paths. |
| `POST .../routes/workflow-project/:key/file-upload` | Workflow project | Same as above | **Mutating — require explicit user confirmation.** Local mode only (`409` in remote mode). |
| `PUT .../routes/sessions/:id/file-content` | Session | `{"path":"relative/file.txt","content":"<utf8>","expectedContent":"<utf8>"}` (both up to 2 MB) | **Mutating — require explicit user confirmation.** Atomically saves a UTF-8 text file only if disk bytes match `expectedContent` (`409` on conflict, `400` on binary/`>2 MB`). |
| `PUT .../routes/workflow-project/:key/file-content` | Workflow project | Same as above | **Mutating — require explicit user confirmation.** Local mode only (`409` in remote mode). |

### `curl` Examples (Custom HTTP Routes)

```bash
# Upload / create a new file (confirm with user first; fails with 409 if file exists)
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"path":"notes/example.txt","data":"SGVsbG8gd29ybGQK"}' \
  "<origin>/api/plugins/codex-deck.files/routes/sessions/<sessionId>/file-upload"

# Save an edited UTF-8 file with optimistic expectedContent check (confirm with user first)
curl -s -X PUT -H "Content-Type: application/json" \
  -d '{"path":"notes/example.txt","content":"Updated text\n","expectedContent":"Hello world\n"}' \
  "<origin>/api/plugins/codex-deck.files/routes/sessions/<sessionId>/file-content"
```

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`). Note that `codex-deck.html-preview` depends on `codex-deck.files`, so disabling `codex-deck.files` blocks dependents that require it.
- **Replaceable**: Yes (`replaceable: true`).
- **HTTP toggle & replacement**:
  - `POST <origin>/api/plugins/codex-deck.files/enabled` with `{"enabled":true|false}`
  - `POST <origin>/api/plugins/codex-deck.files/replacement` with `{"with":"<replacementId>"}` or `{"with":null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.files`
  - `codex-deck plugin disable codex-deck.files`
  - `codex-deck plugin replace codex-deck.files <replacementId>`
  - `codex-deck plugin restore codex-deck.files`

```bash
# Disable or re-enable codex-deck.files (confirm with user before mutating plugin state)
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"enabled":true}' \
  "<origin>/api/plugins/codex-deck.files/enabled"
```

## Verification & Safety

- Verify active state and composition via `GET <origin>/api/plugins`, `GET <origin>/api/plugins/codex-deck.files/logs`, `codex-deck plugin list`, or `<origin>/doc/plugins/codex-deck.files`.
- Validate `plugins.patch.jsonc` edits with `codex-deck plugin patch set` or `GET`/`PUT <origin>/api/plugins/patches` rather than hand-editing internal plugin registry JSON files.
- Never overwrite files blindly, bypass project-root / `.git` confinement checks, or trigger `fixDanglingTurns` ("Fix dangling") automatically.
