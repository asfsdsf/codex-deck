# Configuring SpriteCubby (`codex-deck.spritecubby`)

## Where settings live

- **Office & bridge settings**: Stored globally in the plugin's own storage (`ctx.storage` key `"settings"`), configured via **Settings → SpriteCubby** or service calls (`state` / `saveSettings` / `control` / `checkUpdates` on `/api/plugins/services/codex-deck.spritecubby/*`). `/api/plugins/codex-deck.spritecubby/config` is not used for office settings.
- **Managed secrets**: `office-token`, `embed-key`, and `bridge-token` are auto-generated in plugin secrets (`secrets.json`). Inspect names only via `GET /api/plugins/codex-deck.spritecubby/secrets`; never read or expose secret values.
- **Agent list view & pins**: Stored per browser in `localStorage`.
- **UI & enablement overrides**: `<home>/codex-deck/plugin-registry.json` and `plugins.patch.jsonc`.

## Supported Options

### Global `SpriteCubbySettings` (`saveSettings`)

| Key | Type / Values | Default | Effect |
| --- | --- | --- | --- |
| `source` | `{ kind: "path", path: string }` \| `{ kind: "git", url: string, ref: string }` \| `null` | `null` | Local absolute folder checkout or Git repo (`https://`, `ssh://`, `git@host:…`, `file://`) + branch/tag/commit |
| `dataDir` | `string` (absolute path or `""`) | `""` | Office data directory; `""` uses `<pluginDataDir>/office` |
| `port` | `number` (`0` or `1`–`65535`) | `0` | Office HTTP port; `0` picks `41790` or next free port |
| `network` | `"deck"` \| `"local"` | `"deck"` | Direct office port bind: Codex Deck bind host (`"deck"`) or `127.0.0.1` (`"local"`) |
| `autoStart` | `boolean` | `true` | Start the office automatically when Codex Deck starts |
| `bridgeCodex` | `boolean` | `true` | Route office Codex agent turns through Codex Deck's `codex app-server` |

Changing `source`, `dataDir`, `port`, or `network` restarts a running office; changing `bridgeCodex` reloads the `codex-deck-bridge` office plugin. Control actions (`control`): `"start"`, `"stop"`, `"restart"`, `"rebuild"`, `"update"`, `"cancel"`.

### Browser `localStorage` keys

| Key | Contents | Defaults |
| --- | --- | --- |
| `codex-deck:spritecubby:agent-list-view:v1` | JSON `{ groupBy, sortBy, show, density, town, label }` | `groupBy: "town"` (`"town"` \| `"room"` \| `"status"` \| `"none"`), `sortBy: "activity"` (`"activity"` \| `"created"` \| `"name"` \| `"status"`), `show: "all"` (`"all"` \| `"working"` \| `"waiting"` \| `"error"`), `density: "comfortable"`, `town: null`, `label: null` |
| `codex-deck:spritecubby:agent-list-collapsed:v1` | JSON string array | `[]` |
| `codex-deck:spritecubby:agent-pins:v1` | JSON string array (`"<town>/<id>"`) | `[]` |

### Declarative `plugins.patch.jsonc` addresses

- `ui["pane.left:codex-deck.spritecubby/spritecubby"]` and `ui["settings:codex-deck.spritecubby/spritecubby"]` — `hidden`, `order`, `priority`, `title`.
- `plugins["codex-deck.spritecubby"]` — `enabled` (boolean), `replaceWith` (plugin ID or `null`).

## Exposed RPC Service API & Custom HTTP Routes

`<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` for secondary Codex homes).

### Exposed RPC service (`codex-deck.spritecubby`)

Invoke via `POST <origin>/api/plugins/services/codex-deck.spritecubby/<method>` with `-H "Content-Type: application/json"` and `{"params": {...}}` (`200 {"done":true,"result":...}` or `202 {"done":false,"jobId":"<id>"}` polled via `GET <origin>/api/plugins/jobs/<jobId>`):

| Method | `params` shape | Effect |
| --- | --- | --- |
| `state` | `{}` | Read-only. Returns `{ settings, status, runner, pluginDataDir, updateCheck }`. |
| `saveSettings` | `{"settings":{"source":...,"dataDir":"...","port":0,"network":"deck"\|"local","autoStart":true,"bridgeCodex":true}}` | **Mutating — confirm with user first.** Saves global SpriteCubby settings (restarts running office if source/dataDir/port/network changed). |
| `control` | `{"action":"start"\|"stop"\|"restart"\|"rebuild"\|"update"\|"cancel"}` | **Mutating — confirm with user first.** Sends an office lifecycle control action to the runner. |
| `checkUpdates` | `{}` | Read-only check comparing the running office commit against `settings.source`. |
| `embed` | `{}` | Read-only. Returns `{ port, url, error, embedKey }` when running, or `null` (never print `embedKey` in chat). |
| `agents` | `{}` | Read-only. Lists live office agents and resolved Codex/Agent home IDs. |

### Bridge HTTP routes (`/api/plugins/codex-deck.spritecubby/routes/bridge/...`)

Internal bearer-authenticated routes used by the SpriteCubby office bridge (`bridge-token`): `GET /bridge/hello`, `POST /bridge/threads`, `GET /bridge/threads/<id>`, `POST /bridge/threads/<id>/turns`, `POST /bridge/threads/<id>/interrupt`, `GET /bridge/events`.

```bash
# Read SpriteCubby settings, runner status, and update status
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.spritecubby/state" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

# List office agents
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.spritecubby/agents" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

# Save global settings (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.spritecubby/saveSettings" \
  -H "Content-Type: application/json" \
  -d '{"params":{"settings":{"source":{"kind":"path","path":"/path/to/spritecubby"},"dataDir":"","port":0,"network":"deck","autoStart":true,"bridgeCodex":true}}}'

# Control office lifecycle (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.spritecubby/control" \
  -H "Content-Type: application/json" \
  -d '{"params":{"action":"restart"}}'
```

## Enable, Disable, and Replacement

- **Can disable (`canDisable: true`)** and **replaceable (`replaceable: true`)**; `scope: "global"` (state is shared, while each home can toggle enablement).
- HTTP: `POST <origin>/api/plugins/codex-deck.spritecubby/enabled` (`{"enabled":true|false}`), `POST <origin>/api/plugins/codex-deck.spritecubby/replacement` (`{"with":"<plugin-id>"|null}`).
- CLI: `codex-deck plugin enable|disable codex-deck.spritecubby`, `codex-deck plugin replace codex-deck.spritecubby <plugin-id>`.

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP / RPC endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify status via `GET <origin>/api/plugins`, `POST <origin>/api/plugins/services/codex-deck.spritecubby/state`, or `/doc/plugins/codex-deck.spritecubby`.
- Never reveal secret values (`office-token`, `embed-key`, `bridge-token`) or `connection.json` tokens, and never edit `plugin-registry.json` or `secrets.json` manually.
