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

## Enable, Disable, and Replacement

- **Can disable (`canDisable: true`)** and **replaceable (`replaceable: true`)**; `scope: "global"` (state is shared, while each home can toggle enablement).
- HTTP: `POST /api/plugins/codex-deck.spritecubby/enabled` (`{"enabled":true|false}`), `POST /api/plugins/codex-deck.spritecubby/replacement` (`{"with":"<plugin-id>"|null}`).
- CLI: `codex-deck plugin enable|disable codex-deck.spritecubby`, `codex-deck plugin replace codex-deck.spritecubby <plugin-id>`.

## Verification & Safety

- Verify status via `POST /api/plugins/services/codex-deck.spritecubby/state` or `/doc/plugins/codex-deck.spritecubby`.
- Never reveal secret names' values or `connection.json` tokens, and never edit `plugin-registry.json` or `secrets.json` manually.
