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
- **HTTP API**:
  - Enable/disable: `POST /api/plugins/codex-deck.process/enabled` with `{"enabled":true|false}`
  - Replace/restore: `POST /api/plugins/codex-deck.process/replacement` with `{"with":"<packageId>"}` or `{"with":null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.process` / `codex-deck plugin disable codex-deck.process`
  - `codex-deck plugin replace codex-deck.process <packageId>` / `codex-deck plugin restore codex-deck.process`

## Verification & Safety

- Check the Process pane footer (`Local · Refresh every <N>s` or `Remote · Refresh every <N>s`) or `localStorage.getItem("codex-deck:process-refresh")` to verify interval changes.
- Verify plugin status via `GET /doc/plugins/codex-deck.process` or `codex-deck plugin list --all`.
- Never edit `plugin-registry.json` manually and never terminate processes without confirming with the user.
