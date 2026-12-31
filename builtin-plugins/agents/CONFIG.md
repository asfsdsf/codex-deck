# Configuring Agents (`codex-deck.agents`)

## Where settings live

- **No `config.toml`, plugin `/config`, or plugin secrets**: This plugin does **not** use `config.toml`, `/api/plugins/codex-deck.agents/config`, or plugin secrets.
- **Agent home store on disk**: Global settings are saved atomically (`0600`) under `<main home>/codex-deck/agents/<id>/agent.json`, edited via **Settings → Codex homes → Agent homes**, **Settings → Current agent home**, or the `saveSettings` service method.
- **Browser `localStorage`**:
  - `codex-deck.agents.last-cwd`: JSON map of `{ [agentId]: cwd }` remembering the last chosen project folder per agent home.
  - `codex-deck.agents.unreviewed:<agentId>`: JSON array of session keys with unread activity.
- **`plugins.patch.jsonc`**: Supports plugin enablement and replacement only (no plugin-registered UI contribution addresses).

## Supported Options (`AgentHomeSetting` per home)

| Field                          | Type                                     | Default                             | Effect                                                                                                                                                                                  |
| ------------------------------ | ---------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                           | `string`                                 | Required                            | Unique home ID (`^[A-Za-z0-9_-]{1,40}$`); picker entry is `agent:<id>`.                                                                                                                 |
| `label`                        | `string`                                 | `id`                                | Display name in the home picker and Settings.                                                                                                                                           |
| `type`                         | `string`                                 | Required                            | Catalog ID (`claude`, `gemini`, `agy`, `opencode`, `qwen`, `goose`, `kimi`, `dsh`, `copilot`, `cursor`, `kiro`, `droid`, `auggie`, `codebuddy`, `qoder`, `vibe`, `hermes`) or `custom`. |
| `path`                         | `string`                                 | `""`                                | Absolute or `~/...` folder for the agent's home env var (empty uses agent default; disallowed if type has no `homeEnv`).                                                                |
| `env`                          | `Record<string, string>`                 | `{}`                                | Extra environment variables (`HOME`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH` are rejected).                                                                                              |
| `command` / `args` / `homeEnv` | `string` / `string[]` / `string`         | `""` / `[]` / `""`                  | Used only when `type === "custom"`; `command` is required for `custom`.                                                                                                                 |
| `authMethod`                   | `string`                                 | Unset                               | Last successful ACP auth method ID, re-applied on start (never a secret).                                                                                                               |
| `idleMinutes`                  | `integer` (`0`–`10080`)                  | `10` (`DEFAULT_AGENT_IDLE_MINUTES`) | Minutes of inactivity before stopping the agent process (`0` keeps it running).                                                                                                         |
| `proxyMode` / `proxyUrl`       | `"main" \| "custom" \| "off"` / `string` | `"main"` / Unset                    | Proxy passed to the agent process (`proxyUrl` is kept only for `"custom"`).                                                                                                             |

The folder in `path` wins over the agent home variable in `env`. An unset variable inherits the environment of the Deck process, then the agent uses its own default. Use absolute paths for environment variables. Only the folder field expands a leading `~/`. Native agent settings remain separate from `agent.json`.

### Declarative `plugins.patch.jsonc` targets

- `plugins["codex-deck.agents"].enabled`: `boolean`
- `plugins["codex-deck.agents"].replaceWith`: `string | null`

## Exposed RPC Service API (HTTP)

`codex-deck.agents` exposes service `codex-deck.agents` via `POST <origin>/api/plugins/services/codex-deck.agents/<method>` with `-H "Content-Type: application/json"` and JSON body `{"params": {...}}` (`<origin>` is the dynamic Codex Deck server URL from `/doc`; append `?codexHome=<id>` for secondary Codex homes). Synchronous calls return HTTP `200` `{"done":true,"result":...}`; long-running calls return HTTP `202` `{"done":false,"jobId":"<id>"}` (poll `GET <origin>/api/plugins/jobs/<jobId>`, cancel with `DELETE`).

### Exposed methods

- **Settings & connection**:
  - `state` (`{}`): read current `settings` (`{ homes: AgentHomeSetting[] }`) and resolved `agents` status.
  - `saveSettings` (`{"settings":{"homes":[...]}}`): **mutating — confirm with user first**; validates and writes all agent home settings atomically (`agent.json`) and notifies the runtime.
  - `status` (`{"agentId":"<id>"}`): read-only run status (never starts the agent).
  - `connect` (`{"agentId":"<id>"}`) / `authenticate` (`{"agentId":"<id>","methodId":"<method>"}`): connect or sign in an agent home.
- **Sessions & history**:
  - `listSessions` (`{"agentId":"<id>","cwd"?:"<path>","cursor"?:"<cursor>"}`)
  - `newSession` (`{"agentId":"<id>","cwd":"<path>","checkout"?:SessionCheckout}`) / `openSession` (`{"agentId":"<id>","sessionId":"<id>","cwd":"<path>"}`) / `closeSession` (`{"key":"agent:<id>:<sessionId>"}`)
  - `listWorktrees` (`{"agentId":"<id>","sessionId"?:"<id>","cwd"?:"<path>"}`) / `startWorktree` (`{"agentId":"<id>","sessionId":"<id>","currentCwd"?:"<path>"}`) / `removeWorktree` (`{"agentId":"<id>","sessionId"?:"<id>","root":"<path>","currentCwd"?:"<path>"}`)
  - `watch` (`{"key":"...","epoch"?:"...","revision"?:number,"version"?:number,"waitMs"?:number}`) / `history` (`{"key":"...","before"?:number}`) / `watchSessions` (`{"agentId":"<id>","revision"?:number,"waitMs"?:number}`)
- **Session controls & turns** _(mutating — confirm with user before sending prompts, changing permissions, or closing sessions)_:
  - `stopIdleSessions` (`{"agentId":"<id>"}`) closes idle sessions in one agent home. Sessions with work in progress, queued prompts or pending permissions stay open.
  - `prompt` / `steer` (`{"key":"...","text":"...","images"?:[{"data":"...","mimeType":"..."}]}`)
  - `cancel` (`{"key":"..."}`) / `respondPermission` (`{"key":"...","requestId":"...","optionId":"..."}`)
  - `setMode` (`{"key":"...","modeId":"..."}`) / `setModel` (`{"key":"...","modelId":"..."}`) / `setConfigOption` (`{"key":"...","configId":"...","value":string|boolean}`) / `setAutoApprove` (`{"key":"...","on":boolean}`)
  - Queue management: `cancelQueued` (`{"key":"...","id":"..."}`), `editQueued` (`{"key":"...","id":"...","text":"..."}`), `moveQueued` (`{"key":"...","id":"...","direction":"up"|"down"}`), `sendQueuedNow` (`{"key":"...","id":"..."}`).

```bash
# Read current agent homes and resolved executables
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.agents/state" \
  -H "Content-Type: application/json" \
  -d '{"params":{}}'

# Read non-mutating run status of one agent home
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.agents/status" \
  -H "Content-Type: application/json" \
  -d '{"params":{"agentId":"claude"}}'

# Save updated agent home settings (confirm with user first; pass the full homes array)
curl -sS -X POST "<origin>/api/plugins/services/codex-deck.agents/saveSettings" \
  -H "Content-Type: application/json" \
  -d '{"params":{"settings":{"homes":[{"id":"claude","label":"Claude","type":"claude","idleMinutes":10,"proxyMode":"main"}]}}}'
```

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`). Disabling `codex-deck.agents` removes agent homes from the picker and blocks `codex-deck.dsh-addition`.
- **Replaceable**: Yes (`replaceable: true` — not in `PROTECTED_PLUGINS`).
- **HTTP**:
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.agents/enabled` with `{"enabled":true|false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.agents/replacement` with `{"with":"<replacementId>"|null}`
- **CLI**: `codex-deck plugin enable codex-deck.agents` / `codex-deck plugin disable codex-deck.agents`
- **Replace / Restore**: `codex-deck plugin replace codex-deck.agents <replacementId>` / `codex-deck plugin restore codex-deck.agents`

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP / RPC endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify plugin enablement via `GET <origin>/api/plugins`, and verify agent homes and resolved executables via `/doc/homes/agents` or `POST <origin>/api/plugins/services/codex-deck.agents/state`.
- Because `agent.json` `env` values may contain API keys, never print raw `agent.json` contents or ask for keys in chat; never hand-edit `plugin-registry.json`.
