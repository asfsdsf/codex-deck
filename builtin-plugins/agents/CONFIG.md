# Configuring Agents (`codex-deck.agents`)

## Where settings live
- **No `config.toml`, plugin `/config`, or plugin secrets**: This plugin does **not** use `config.toml`, `/api/plugins/codex-deck.agents/config`, or plugin secrets.
- **Agent home store on disk**: Global settings are saved atomically (`0600`) under `<main home>/codex-deck/agents/<id>/agent.json`, edited via **Settings → Codex homes → Agent homes**, **Settings → Current agent home**, or the `saveSettings` service method.
- **Browser `localStorage`**:
  - `codex-deck.agents.last-cwd`: JSON map of `{ [agentId]: cwd }` remembering the last chosen project folder per agent home.
  - `codex-deck.agents.unreviewed:<agentId>`: JSON array of session keys with unread activity.
- **`plugins.patch.jsonc`**: Supports plugin enablement and replacement only (no plugin-registered UI contribution addresses).

## Supported Options (`AgentHomeSetting` per home)
| Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `id` | `string` | Required | Unique home ID (`^[A-Za-z0-9_-]{1,40}$`); picker entry is `agent:<id>`. |
| `label` | `string` | `id` | Display name in the home picker and Settings. |
| `type` | `string` | Required | Catalog ID (`claude`, `gemini`, `agy`, `opencode`, `qwen`, `goose`, `kimi`, `dsh`, `copilot`, `cursor`, `kiro`, `droid`, `auggie`, `codebuddy`, `qoder`, `vibe`, `hermes`) or `custom`. |
| `path` | `string` | `""` | Absolute or `~/...` folder for the agent's home env var (empty uses agent default; disallowed if type has no `homeEnv`). |
| `env` | `Record<string, string>` | `{}` | Extra environment variables (`HOME`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH` are rejected). |
| `command` / `args` / `homeEnv` | `string` / `string[]` / `string` | `""` / `[]` / `""` | Used only when `type === "custom"`; `command` is required for `custom`. |
| `authMethod` | `string` | Unset | Last successful ACP auth method ID, re-applied on start (never a secret). |
| `idleMinutes` | `integer` (`0`–`10080`) | `10` (`DEFAULT_AGENT_IDLE_MINUTES`) | Minutes of inactivity before stopping the agent process (`0` keeps it running). |
| `proxyMode` / `proxyUrl` | `"main" \| "custom" \| "off"` / `string` | `"main"` / Unset | Proxy passed to the agent process (`proxyUrl` is kept only for `"custom"`). |

### Declarative `plugins.patch.jsonc` targets
- `plugins["codex-deck.agents"].enabled`: `boolean`
- `plugins["codex-deck.agents"].replaceWith`: `string | null`

## Enable, Disable, and Replacement
- **Can disable**: Yes (`canDisable: true`). Disabling `codex-deck.agents` removes agent homes from the picker and blocks `codex-deck.dsh-addition`.
- **Replaceable**: Yes (`replaceable: true` — not in `PROTECTED_PLUGINS`).
- **HTTP**: `POST /api/plugins/codex-deck.agents/enabled` with `{"enabled":true|false}`
- **CLI**: `codex-deck plugin enable codex-deck.agents` / `codex-deck plugin disable codex-deck.agents`
- **Replace / Restore**: `codex-deck plugin replace codex-deck.agents <replacementId>` / `codex-deck plugin restore codex-deck.agents`

## Verification & Safety
- Verify agent homes and resolved executables via `/doc/homes/agents` or `POST /api/plugins/services/codex-deck.agents/state`.
- Because `agent.json` `env` values may contain API keys, never print raw `agent.json` contents or ask for keys in chat; never hand-edit `plugin-registry.json`.
