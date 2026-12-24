# Configuring Process (`codex-deck.process`)

## Where settings live

- **Plugin config (`/api/plugins/codex-deck.process/config`)**: No standalone plugin config keys exist; `codex-deck.process` uses no `config.toml` keys or plugin secrets.
- **Browser `localStorage` & Settings UI**: Refresh intervals are saved per browser under `localStorage` key `codex-deck:process-refresh` and edited in **Settings → General → Process refresh** or via the pane AI action `refresh-interval`.
- **Declarative plugin & UI overrides**: Controlled via `plugins.patch.jsonc` or `/api/plugins/patches`.

## Supported Options

### Browser refresh settings (`localStorage["codex-deck:process-refresh"]`)

| Key | Type | Default | Valid range | Effect |
| --- | --- | --- | --- | --- |
| `local` | `number` (ms) | `500` (0.5 s) | `100`–`60000` (0.1–60 s) | Polling interval in `local` mode when tab is visible |
| `remote` | `number` (ms) | `2000` (2 s) | `100`–`60000` (0.1–60 s) | Polling interval in `remote` mode when tab is visible |

### `plugins.patch.jsonc` targets

| Address | Supported keys | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.process"]` | `enabled` (`boolean`), `replaceWith` (`string \| null`) | `enabled: true` | Enable/disable or replace the built-in |
| `ui["pane.right:codex-deck.process/process"]` | `hidden`, `order`, `priority`, `title` | `order: 60`, `title: "Process"` | Hide, reorder, or rename the right-pane tab |
| `ui["command:codex-deck.process/ps"]` | `hidden`, `order`, `priority`, `title` | `title: "Process"` | Hide or rename the `ps` command |

## Enable, Disable, and Replacement

- `codex-deck.process` is optional (`canDisable: true`) and replaceable (not in `PROTECTED_PLUGINS`).
- **HTTP API** (mutating — confirm with the user first):
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.process/enabled` with `{"enabled":true|false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.process/replacement` with `{"with":"<replacementId>"}` or `{"with":null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.process` / `codex-deck plugin disable codex-deck.process`
  - `codex-deck plugin replace codex-deck.process <replacementId>` / `codex-deck plugin restore codex-deck.process`

## HTTP API & `curl` Examples

`codex-deck.process` is client-only: it registers **no** exposed RPC services (`ctx.provide`) and **no** custom plugin HTTP routes (`/api/plugins/codex-deck.process/routes/*`). Use `<origin>` (the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes):

```bash
# Check plugin status/state, logs, and active patches (read-only)
curl -s "<origin>/api/plugins"
curl -s "<origin>/api/plugins/codex-deck.process/logs"
curl -s "<origin>/api/plugins/patches"

# Inspect persisted runs, live background terminals, and process output (read-only)
curl -s "<origin>/api/sessions/<sessionId>/terminal-runs"
curl -s "<origin>/api/sessions/<sessionId>/terminal-runs/<processId>"
curl -s "<origin>/api/codex/threads/<threadId>/background-terminals"

# Mutating — require explicit user confirmation before running:
curl -s -X POST "<origin>/api/codex/threads/<threadId>/background-terminals/<processId>/terminate"
curl -s -X POST "<origin>/api/sessions/<sessionId>/terminal-runs/clean"
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"enabled":true}' "<origin>/api/plugins/codex-deck.process/enabled"
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"with":null}' "<origin>/api/plugins/codex-deck.process/replacement"
```

## AI Assistant Guidance & Safety

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` for inspecting runs/processes or managing plugin state, or proposing the registered `deck-action` `refresh-interval` (`{"mode":"local"|"remote","seconds":0.1..60}`) to update browser polling intervals, instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- **Confirm mutations**: Never terminate processes, clean terminal runs, toggle plugin enablement/replacement, or modify `plugins.patch.jsonc` without explicit user confirmation.
- Check the Process pane footer (`Local · Refresh every <N>s` or `Remote · Refresh every <N>s`) or `localStorage.getItem("codex-deck:process-refresh")` to verify interval changes.
- Verify plugin status via `GET <origin>/api/plugins`, `<origin>/doc/plugins/codex-deck.process`, or `codex-deck plugin list --all`.
- Never edit `plugin-registry.json` manually, never expose secrets or ask for API keys/tokens in chat, and never trigger `fixDanglingTurns` ("Fix dangling") automatically.
