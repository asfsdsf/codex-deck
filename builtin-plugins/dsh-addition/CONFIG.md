# Configuring DeepSeek harness addition (`codex-deck.dsh-addition`)

In the HTTP examples below, `<origin>` is the dynamic Codex Deck server URL from `/doc` (for secondary Codex homes, append `?codexHome=<id>`).

## Where settings live

- **No standalone plugin config**: This plugin has **no `config.toml` keys**, **no `<origin>/api/plugins/codex-deck.dsh-addition/config` keys**, **no `localStorage` keys**, **no Settings UI page**, and **no plugin secrets**.
- **Target `dsh` home directory**: Determined automatically from each `dsh` agent home configured in `codex-deck.agents` (`DSH_HOME`, defaulting to `~/.dsh`).
- **`plugins.patch.jsonc`**: Supports plugin enablement and replacement only (no UI contribution addresses).

## Supported Options

No plugin-specific configuration keys exist. Behavior depends on the `dsh` agent home's configured directory (`path` / `DSH_HOME`) in `codex-deck.agents` and zstd decompression availability:

- **Session log formats**: `session.v4.jsonl.zstd` or `session.v4.jsonl` under `<DSH_HOME>/sessions/<projectKey>/<sessionId>/`.
- **Session cache formats**: `<DSH_HOME>/storages/session_projcache/sessions/<sessionId>.json` (schema versions `3`–`7`).
- **ACP profile fallback**: `<DSH_HOME>/profiles/acp/cordis.patch.yml` (used for permission preset detection if a session has no log/cache permission rows yet).
- **Decompression**: Uses Node.js built-in `zlib.createZstdDecompress` (`>= 22.15`) or falls back to the `zstd` CLI on `PATH`.

### Declarative `plugins.patch.jsonc` targets

- `plugins["codex-deck.dsh-addition"].enabled`: `boolean`
- `plugins["codex-deck.dsh-addition"].replaceWith`: `string | null`

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`, `defaultEnabled: true`, `scope: "global"`).
- **Replaceable**: Yes (`replaceable: true` — not in `PROTECTED_PLUGINS`).
- **Dependencies**: Requires `codex-deck.agents` to be enabled; disabling `codex-deck.agents` blocks this plugin.
- **HTTP API**:
  - Enable/disable: `POST <origin>/api/plugins/codex-deck.dsh-addition/enabled` with `{"enabled": true | false}`
  - Replace/restore: `POST <origin>/api/plugins/codex-deck.dsh-addition/replacement` with `{"with":"<replacementId>"}` or `{"with":null}`

  ```bash
  curl -s -X POST -H "Content-Type: application/json" \
    -d '{"enabled":true}' \
    "<origin>/api/plugins/codex-deck.dsh-addition/enabled"

  curl -s -X POST -H "Content-Type: application/json" \
    -d '{"with":null}' \
    "<origin>/api/plugins/codex-deck.dsh-addition/replacement"
  ```

- **Declarative patches**:
  ```bash
  curl -s "<origin>/api/plugins/patches"
  # Supply the current rev from GET /api/plugins/patches when calling PUT:
  curl -s -X PUT -H "Content-Type: application/json" \
    -d '{"scope":"home","rev":"<rev>","text":"{\n  \"plugins\": {\n    \"codex-deck.dsh-addition\": { \"enabled\": true }\n  }\n}\n"}' \
    "<origin>/api/plugins/patches"
  ```
- **CLI**:
  - `codex-deck plugin enable codex-deck.dsh-addition` / `codex-deck plugin disable codex-deck.dsh-addition`
  - `codex-deck plugin replace codex-deck.dsh-addition <replacementId>` / `codex-deck plugin restore codex-deck.dsh-addition`

## AI Assistant Guidance

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- **Read-only inspection**:
  ```bash
  curl -s "<origin>/api/plugins"
  curl -s "<origin>/api/plugins/codex-deck.dsh-addition/logs"
  curl -s "<origin>/doc/plugins/codex-deck.dsh-addition"
  curl -s "<origin>/doc/homes/agents"
  ```

## Verification & Safety

- Verify the plugin is active and unblocked via `<origin>/doc/plugins/codex-deck.dsh-addition` or `GET <origin>/api/plugins`, and inspect logs via `GET <origin>/api/plugins/codex-deck.dsh-addition/logs`.
- Confirm `dsh` homes appear and resolve cleanly at `<origin>/doc/homes/agents` (and `<origin>/doc/plugins/codex-deck.agents`).
- Do not modify `plugin-registry.json` or `dsh`'s `sessions/` / `storages/session_projcache/` files directly, and never reveal secrets or ask users for API keys/tokens in chat.
