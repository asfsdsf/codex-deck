# Git (`codex-deck.git`)

Inspect Git working-tree changes, branch sync state, commit history, and last-turn diffs in the right pane.

- **ID**: `codex-deck.git` (`491744a0-0e74-4c74-9161-21afd5d58742`)
- **Required / Optional**: Optional (`canDisable: true`, `replaceable: true`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`
- **Dependencies**: None
- **Source**: `builtin`

## What it does

- Provides two lenses in the `Git` right-pane tab:
  - **Git**: Shows Merge, Staged, and Unstaged change trees with line counts, commit message box, branch switcher, ahead/behind pull/push sync footer, interactive commit graph, and context actions (`stage`, `unstage`, `discard`, `commit`, `pull --ff-only`, `push`, `checkout`, `revert`, `cherry-pick`).
  - **Session**: Lists files changed in the linked Codex thread's last turn (`GET <origin>/api/sessions/:id/diff?mode=last-turn`).
- Opens selected files, commits, or session changes in a resizable bottom preview pane with `Commit details`, `Content`, and `Diff` tabs.
- Publishes `workspace/files-changed` events after mutating Git actions so open panes refresh.

## UI & Server Surfaces

All HTTP endpoints below use `<origin>`, the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` for secondary Codex homes).

- **Right pane**: `id: "git"`, `title: "Git"`, `order: 20`, AI doc path `/doc/plugins/codex-deck.git` (patch address `pane.right:codex-deck.git/git`).
- **Command**: `id: "diff"`, `title: "Git"`, `requiresSession: true` — navigates to the right `git` pane (patch address `command:codex-deck.git/diff`).
- **Provided server service**: `git` (read-only methods `status({ threadId })`, `diff({ threadId, path, staged? } | { threadId, commit })`, `log({ threadId, branch?, cursor?, count? })` exposed via `POST <origin>/api/plugins/services/git/:method`).
- **Plugin HTTP routes** (mounted at `<origin>/api/plugins/codex-deck.git/routes/*` for `sessions/:id/git` and `workflow-project/:key/git`; `workflow-project` routes return `409` in remote mode):
  - `GET .../git/status` (`?graph=all|current|none`)
  - `GET .../git/graph` (`?branch=...&cursor=...&count=...`)
  - `GET .../git/commit` (`?hash=...`)
  - `GET .../git/file-diff` (`?path=...&staged=1`)
  - `POST .../git/action` (JSON body `{ action, ... }` supporting `commit`, `pull`, `push`, `checkout`, `revert`, `cherry-pick`, `stage`, `unstage`, `discard`)
- **Core endpoints used**: `GET <origin>/api/sessions/:id/diff?mode=last-turn` (Session lens) and `GET <origin>/api/sessions/:id/file-content` / `<origin>/api/workflow-project/:key/file-content` (Preview `Content` tab).

## AI Assistant Guidance

- Prefer calling the documented HTTP / RPC endpoints via `curl` instead of using browser control (`codex-deck-browser` / clicking the UI).
- Use read-only inspection (`GET <origin>/api/plugins/codex-deck.git/routes/sessions/<sessionId>/git/status`, `file-diff`, `graph`, `commit`, or `POST <origin>/api/plugins/services/git/{status,diff,log}`).
- Clearly distinguish staged, unstaged, untracked, and merge-conflict files when reviewing working-tree state.
- **Never** stage, unstage, discard, commit, checkout, revert, cherry-pick, pull, or push without explicit user confirmation (`discard` permanently drops unstaged worktree edits).
- Fetch `<origin>/doc/plugins/codex-deck.git` and `/config` for live reference; never modify plugin registry files or trigger `fixDanglingTurns` ("Fix dangling") automatically.
