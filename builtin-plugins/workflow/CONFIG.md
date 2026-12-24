# Configuring Workflow (`codex-deck.workflow`)

## Where settings live

`codex-deck.workflow` has **no standalone plugin config keys** (`/api/plugins/codex-deck.workflow/config` is unused) and **no `config.toml` keys**.

- **Per-workflow options**: Stored per workflow under `<codex-home>/codex-deck/workflows/` (with `session-index/` and `daemon-state/`) and set at creation or via workflow API routes.
- **List view preferences**: Stored per browser in `localStorage`.
- **Enablement & UI overrides**: Stored in `<home>/codex-deck/plugin-registry.json` and `plugins.patch.jsonc`.

## Supported Options

### Workflow creation parameters (`POST /api/plugins/codex-deck.workflow/routes/workflows/create`)

| Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `title` | `string` (required) | — | Human-readable workflow title |
| `request` | `string` (required) | — | Workflow prompt / goal |
| `projectRoot` | `string \| null` | `null` | Target project directory |
| `workflowId` | `string \| null` | `null` | Optional explicit workflow identifier |
| `targetBranch` | `string \| null` | `null` (falls back to `main`) | Base/target Git branch |
| `taskCount` | `number \| null` | `null` (default suggestion `3`) | Suggested task count |
| `tasksJson` | `string \| null` | `null` | Predefined tasks JSON payload |
| `sequential` | `boolean` | `false` | Run tasks sequentially |
| `maxParallel` | `number \| null` | `null` | Max concurrent task runners |

### Browser `localStorage` keys

| Key | Contents | Defaults |
| --- | --- | --- |
| `codex-deck:workflow-list-view:v1` | JSON `{ groupBy, sortBy, show, density, includeSideChats }` | `groupBy: "project"`, `sortBy: "activity"`, `show: "all"` (`"all"` \| `"running"` \| `"draft"` \| `"failed"`), `density: "compact"` |
| `codex-deck:workflow-list-collapsed:v1` | JSON array of collapsed group keys | `[]` |
| `codex-deck:workflow-pins:v1` | JSON array of pinned workflow keys | `[]` |

### Declarative `plugins.patch.jsonc` addresses

- `ui["pane.left:codex-deck.workflow/workflow"]` — `hidden`, `order`, `priority`, `title`.
- `plugins["codex-deck.workflow"]` — `enabled` (boolean), `replaceWith` (plugin ID or `null`).

## Enable, Disable, and Replacement

- **Can disable (`canDisable: true`)** and **replaceable (`replaceable: true`)**.
- HTTP: `POST /api/plugins/codex-deck.workflow/enabled` (`{"enabled":true|false}`), `POST /api/plugins/codex-deck.workflow/replacement` (`{"with":"<plugin-id>"|null}`).
- CLI: `codex-deck plugin enable|disable codex-deck.workflow`, `codex-deck plugin replace codex-deck.workflow <plugin-id>`.
- Disabling stops serving the Workflow UI and `/api/plugins/codex-deck.workflow/routes/*` (`503`), while running workflow daemons continue in the background.

## Verification & Safety

- Verify status via `/doc/plugins/codex-deck.workflow`, `GET /api/plugins/codex-deck.workflow/routes/workflows/daemon-status`, or `codex-deck plugin list --all`.
- Do not edit `plugin-registry.json` or `<codex-home>/codex-deck/workflows/` files manually.
