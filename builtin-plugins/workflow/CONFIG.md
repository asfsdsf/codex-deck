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

## Exposed RPC Service API & Custom HTTP Routes

`<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` for secondary Codex homes).

### Exposed RPC service (`workflow`)

Invoke via `POST <origin>/api/plugins/services/workflow/<method>` with `-H "Content-Type: application/json"` and `{"params": {...}}` (`200 {"done":true,"result":...}` or `202 {"done":false,"jobId":"<id>"}` polled via `GET <origin>/api/plugins/jobs/<jobId>`). *(Note: exposed to local HTTP/browser callers; hidden when workflow routes are unavailable in remote mode.)*

| Method | `params` shape | Effect |
| --- | --- | --- |
| `list` | `{"project"?:"<projectPath>"}` | Read-only. Lists workflows (optionally filtered by project). |
| `get` | `{"key":"<workflowKey>"}` | Read-only. Returns full detail for one workflow. |

### Custom HTTP routes (`/api/plugins/codex-deck.workflow/routes/...`)

- Read: `GET /workflows`, `GET /workflows/stream` (SSE), `GET /workflows/daemon-status`, `GET /workflows/by-session/<sessionId>`, `POST /workflows/session-roles`, `GET /workflows/<key>`, `GET /workflows/<key>/log`, `POST /workflows/<key>/validate`, `POST /workflows/<key>/merge-preview`.
- Mutating *(confirm with user before creating, deleting, triggering, stopping, or merging workflows)*: `POST /workflows/create`, `DELETE /workflows/<key>`, `POST /workflows/daemon-start`, `POST /workflows/daemon-stop`, `POST /workflows/<key>/reconcile`, `POST /workflows/<key>/trigger`, `POST /workflows/<key>/stop-processes`, `POST /workflows/<key>/launch-task`, `POST /workflows/<key>/merge-apply`, `POST /workflows/<key>/bound-session`, `POST /workflows/<key>/control-message`.

```bash
# List workflows via RPC or HTTP route
curl -sS -X POST "<origin>/api/plugins/services/workflow/list" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

curl -sS "<origin>/api/plugins/codex-deck.workflow/routes/workflows/daemon-status"

# Inspect one workflow
curl -sS -X POST "<origin>/api/plugins/services/workflow/get" \
  -H "Content-Type: application/json" \
  -d '{"params":{"key":"<workflowKey>"}}'
```

## Enable, Disable, and Replacement

- **Can disable (`canDisable: true`)** and **replaceable (`replaceable: true`)**.
- HTTP: `POST <origin>/api/plugins/codex-deck.workflow/enabled` (`{"enabled":true|false}`), `POST <origin>/api/plugins/codex-deck.workflow/replacement` (`{"with":"<plugin-id>"|null}`).
- CLI: `codex-deck plugin enable|disable codex-deck.workflow`, `codex-deck plugin replace codex-deck.workflow <plugin-id>`.
- Disabling stops serving the Workflow UI and `/api/plugins/codex-deck.workflow/routes/*` (`503`), while running workflow daemons continue in the background.

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP / RPC endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify status via `GET <origin>/api/plugins`, `/doc/plugins/codex-deck.workflow`, `GET <origin>/api/plugins/codex-deck.workflow/routes/workflows/daemon-status`, or `codex-deck plugin list --all`.
- Do not edit `plugin-registry.json` or `<codex-home>/codex-deck/workflows/` files manually.
