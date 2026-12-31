# Turn changes (`codex-deck.turn-changes`)

Tracks files changed per conversation turn and lets users inspect each turn's diff in the right pane.

- **ID**: `codex-deck.turn-changes`
- **Required / Optional**: Optional (`canDisable: true`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`
- **Dependencies**: None in manifest (`server.ts` injects core services `sessions` and `bridge`)
- **Source**: `builtin`

## What it does

- Renders a compact summary card (`TurnChangesCard`) at the end of each turn that modified files, showing file paths, `New` / `Deleted` / `Renamed` tags, and per-file `+`/`−` line counts (collapsing lists over 7 files behind `Show N more`).
- Clicking a file or `View changes` opens the `Changes` right pane (`TurnChangesPane`), selects that turn in the turn picker, and scrolls/highlights the clicked file's diff (`data-diff-file`).
- In the floating assistant, the same diff opens below the card. The assistant uses its destination home for both the summary and diff, leaving the workspace’s right pane in place.
- Incrementally parses Codex rollout records (`FileChange` items, falling back to `apply_patch` tool calls for older rollouts) for up to 16 cached Codex threads, or reconstructs turn diffs from `bridge` messages for agent sessions.
- Retries unfinished turns briefly in the browser store (`1.5s`, `3s`, `6s`, `12s`) until the rollout records turn completion, and clears cached summaries on `ctx.events.onResync`.

## UI & Server Surfaces

- **Slot**: `session.turn-end` (`id: "changes"`, `title: "Files changed in the turn"`; patch address `slot.session.turn-end:codex-deck.turn-changes/changes`).
- **Right pane**: `id: "changes"`, `title: "Changes"`, `order: 21`, `requiresSession: true`, AI doc path `/doc/plugins/codex-deck.turn-changes` (patch address `pane.right:codex-deck.turn-changes/changes`).
- **Command**: `id: "changes"`, `title: "Turn changes"`, `requiresSession: true` — opens the `Changes` right pane for the active thread (patch address `command:codex-deck.turn-changes/changes`).
- **Provided server service**: `codex-deck.turn-changes` (read-only methods `turns` and `diff` exposed to browsers via `POST /api/plugins/services/codex-deck.turn-changes/:method`; `turns` accepts up to 500 `turnIds`).
- **Plugin HTTP routes**: None (`/routes/*` is not registered).

## AI Assistant Guidance

- Keep per-turn changes distinct from repository-wide Git working-tree changes (`codex-deck.git`): a turn's diff reflects patches applied during that turn, even if later turns or manual edits modified the working tree.
- Inspect turn summaries or diffs via `POST /api/plugins/services/codex-deck.turn-changes/turns` (`{ threadId, turnIds? }`) and `POST /api/plugins/services/codex-deck.turn-changes/diff` (`{ threadId, turnId }`), or fetch `/doc/plugins/codex-deck.turn-changes`.
- Note built-in truncation limits when reviewing large turns: `approximateLines` is `true` for older rollouts without hunk line numbers, and diffs over `512 KiB` per file or `4 MiB` per turn response are truncated (`truncated: true`).
- Never modify session rollout `.jsonl` files, plugin registry files, or trigger `fixDanglingTurns` ("Fix dangling") automatically.
