# Configuring Git (`codex-deck.git`)

All HTTP endpoints below use `<origin>`, the dynamic Codex Deck server URL shown in `/doc`. Append `?codexHome=<id>` when targeting a secondary Codex home.

## AI Assistant Usage (API-First)

- **Prefer HTTP / RPC APIs over browser control**: Call the documented `curl` endpoints below instead of using `codex-deck-browser` or clicking the UI. Only fall back to browser automation when no API supports the requested operation.
- **Confirmation required for mutations**: **Never** invoke `POST .../git/action` (`stage`, `unstage`, `discard`, `commit`, `checkout`, `pull`, `push`, `revert`, `cherry-pick`) without explicit user confirmation. `discard` permanently drops unstaged worktree edits.

## Where settings live

`codex-deck.git` has **no** standalone plugin config keys (`<origin>/api/plugins/codex-deck.git/config`), `config.toml` keys, plugin secrets, or Settings UI page.

Its persisted settings live in:
- **Browser `localStorage`**: stores the resizable bottom preview pane height (`codex-deck:git-preview-height`).
- **`plugins.patch.jsonc`** (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`, or via `GET`/`PUT <origin>/api/plugins/patches` and `codex-deck plugin patch`): controls enablement, replacement, and UI placement.
- **Plugins window / HTTP API** (`POST <origin>/api/plugins/codex-deck.git/enabled`).

## Supported Options

| Storage / Address | Key | Type / Range | Default | Effect |
| --- | --- | --- | --- | --- |
| `localStorage` | `codex-deck:git-preview-height` | number (px), clamped `[140, round(innerHeight * 0.7)]` | `300` | Height of the bottom preview pane in the Git view. |
| `plugins["codex-deck.git"]` | `enabled` | `boolean` | `true` | Enables or disables the plugin for the target scope. |
| `plugins["codex-deck.git"]` | `replaceWith` | `string \| null` | `null` | Runs another installed plugin instead of `codex-deck.git`. |
| `ui["pane.right:codex-deck.git/git"]` | `hidden`, `order`, `title`, `priority` | patch fields | `order: 20`, `title: "Git"` | Hides, reorders, or renames the Git right-pane tab. |
| `ui["command:codex-deck.git/diff"]` | `hidden`, `order`, `title`, `priority` | patch fields | `title: "Git"` | Customizes or hides the `diff` command contribution. |

Lens selection (`git` / `session`), commit draft messages (in-memory `Map` per project scope), and disclosure states (`Changes`, `Graph`) are session-memory only.

## Exposed RPC Service API (HTTP)

`codex-deck.git` provides the read-only **`git`** service (`expose: ["status", "diff", "log"]`).

- **Endpoint format**: `POST <origin>/api/plugins/services/git/<method>` with `-H "Content-Type: application/json"` and `-d '{"params": {...}}'`
- **Responses**: HTTP `200` returns `{"done":true,"result":...}`. Long-running calls return HTTP `202` with `{"done":false,"jobId":"<id>"}` (poll `GET <origin>/api/plugins/jobs/<jobId>`, cancel with `DELETE <origin>/api/plugins/jobs/<jobId>`).

### Exposed Methods (`git`)

| Method | Parameters (`params`) | Defaults & Validation | Returns |
| --- | --- | --- | --- |
| `status` | `threadId` (`string`, required, max 256 chars) | Runs `getGitStatus(threadId, cwd, "none")` (no graph lines); missing/non-Git dirs report `unavailableReason` | `SessionGitStatusResponse` (`branch`, `head`, `detached`, `operation`, `branches`, `upstream`, `ahead`, `behind`, `changes`, `unavailableReason`) |
| `diff` | **Commit diff**: `threadId` (`string`, required, max 256 chars), `commit` (`string`, required, max 128 chars, 40/64 hex OID)<br>**File diff**: `threadId` (`string`, required), `path` (`string`, required, max 4096 chars), `staged` (`boolean`, optional) | When `commit` is present, returns the commit patch (`--first-parent`); otherwise returns changed-file patch (`staged` defaults to `false`; patches capped at 4 MiB) | `SessionGitPatchResponse` (`{ sessionId, diff, truncated }`) |
| `log` | `threadId` (`string`, required, max 256 chars), `branch` (`string`, optional, max 512 chars), `cursor` (`string`, optional, max 1024 chars), `count` (`number`, optional integer) | `branch` must match `refs/(heads\|remotes)/.+`; `count` defaults to `50` (min `1`, capped at `200`); pass `nextCursor` as `cursor` for next page | `SessionGitGraphResponse` (`entries`, `branches`, `hasMore`, `nextCursor`, `linear`) |

### `curl` Examples (RPC Service)

```bash
# Read Git working-tree status for a session
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<sessionId>"}}' \
  "<origin>/api/plugins/services/git/status"

# Read unstaged diff for a changed file
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<sessionId>","path":"src/app.ts","staged":false}}' \
  "<origin>/api/plugins/services/git/diff"

# Read commit patch by full OID
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<sessionId>","commit":"<40-or-64-char-commit-oid>"}}' \
  "<origin>/api/plugins/services/git/diff"

# Read first 25 commits across all branches (or filter with refs/heads/<name>)
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"params":{"threadId":"<sessionId>","count":25}}' \
  "<origin>/api/plugins/services/git/log"
```

## Custom HTTP Routes

Mounted under `<origin>/api/plugins/codex-deck.git/routes` for both `sessions/:id/git` and `workflow-project/:key/git` (`workflow-project` routes return `409` in remote mode).

| Method & Path | Query / Body | Behavior & Safety |
| --- | --- | --- |
| `GET .../routes/<scope>/<idOrKey>/git/status` | Query `graph=all\|current\|none` (default `"all"`) | Read-only status, branches, ahead/behind, line counts, and optional ASCII graph lines. |
| `GET .../routes/<scope>/<idOrKey>/git/graph` | Query `branch` (`refs/(heads\|remotes)/.+`), `cursor`, `count` (`1`–`200`, default `50`) | Read-only paginated commit graph. |
| `GET .../routes/<scope>/<idOrKey>/git/commit` | Query `hash` (required full 40/64 hex commit OID) | Read-only commit patch (`SessionGitPatchResponse`). |
| `GET .../routes/<scope>/<idOrKey>/git/file-diff` | Query `path` (required changed path), `staged=1` (optional) | Read-only file patch (`SessionGitPatchResponse`). |
| `POST .../routes/<scope>/<idOrKey>/git/action` | Body `{"action": ...}` — see variants below | **Mutating / Destructive — require explicit user confirmation.** Returns `{"ok":true,"status":...}` and publishes `workspace/files-changed`. |

`POST .../git/action` supported request bodies (`SessionGitActionRequest`):
- `{"action":"stage","paths":["<path>"]}` — stages selected changed/untracked paths (`git add -A -- ...`)
- `{"action":"unstage","paths":["<path>"]}` — unstages selected paths (`git reset -q -- ...` or `git rm --cached` on unborn `HEAD`)
- `{"action":"discard","paths":["<path>"]}` — **destructive**: runs `git checkout -- ...` to permanently discard tracked worktree edits (rejects untracked files)
- `{"action":"commit","message":"<non-empty>"}` — creates a commit (`git commit -m ...`)
- `{"action":"checkout","branch":"<localBranch>"}` — switches to an existing local branch from `status.branches`
- `{"action":"pull"}` — runs `git pull --ff-only` (60s timeout)
- `{"action":"push"}` — runs `git push` (60s timeout)
- `{"action":"revert","hash":"<full-oid>"}` — runs `git revert --no-edit <hash>`
- `{"action":"cherry-pick","hash":"<full-oid>"}` — runs `git cherry-pick <hash>`

### `curl` Examples (Custom HTTP Routes)

```bash
# Read Git status (without ASCII graph lines)
curl -s "<origin>/api/plugins/codex-deck.git/routes/sessions/<sessionId>/git/status?graph=none"

# Read staged diff for a file
curl -s "<origin>/api/plugins/codex-deck.git/routes/sessions/<sessionId>/git/file-diff?path=README.md&staged=1"

# Stage a changed file (confirm with user first)
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"action":"stage","paths":["README.md"]}' \
  "<origin>/api/plugins/codex-deck.git/routes/sessions/<sessionId>/git/action"
```

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`).
- **Replaceable**: Yes (`replaceable: true`).
- **HTTP toggle & replacement**:
  - `POST <origin>/api/plugins/codex-deck.git/enabled` with `{"enabled":true|false}`
  - `POST <origin>/api/plugins/codex-deck.git/replacement` with `{"with":"<replacementId>"}` or `{"with":null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.git`
  - `codex-deck plugin disable codex-deck.git`
  - `codex-deck plugin replace codex-deck.git <replacementId>`
  - `codex-deck plugin restore codex-deck.git`

## Verification & Safety

- Verify active state and UI patches via `GET <origin>/api/plugins`, `GET <origin>/api/plugins/codex-deck.git/logs`, `codex-deck plugin list`, or `<origin>/doc/plugins/codex-deck.git`.
- Do not modify plugin registry files directly, do not execute `POST .../git/action` mutations when only checking configuration, and never trigger `fixDanglingTurns` ("Fix dangling") automatically.
