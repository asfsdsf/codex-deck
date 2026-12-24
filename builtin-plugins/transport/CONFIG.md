# Configuring Transport and connections (`codex-deck.transport`)

## Where settings live

`codex-deck.transport` has **no standalone plugin config keys**, no plugin secrets, no Settings UI page, and no `config.toml` options (`GET /api/plugins/codex-deck.transport/config` returns an empty config).

Its layer ordering, visibility, and replacement are controlled via:
- **`plugins.patch.jsonc`** (home: `<home>/codex-deck/plugins.patch.jsonc`; global: `<main home>/codex-deck/global/plugins.patch.jsonc`)
- **Plugin HTTP API** (`/api/plugins/codex-deck.transport/replacement`, `/api/plugins/patches`)
- **Plugins UI** (`Plugins` dialog) or **`codex-deck plugin` CLI**

## Supported Options

No plugin-level `config` keys exist. Declarative `plugins.patch.jsonc` targets:

| Address / Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `ui["transport:codex-deck.transport/transport"].priority` | `number` | `0` | Adjusts transport layer priority (higher runs outermost; packages win ties). |
| `ui["transport:codex-deck.transport/transport"].hidden` | `boolean` | `false` | Hides this transport entry from composed `sortedTransports`. |
| `plugins["codex-deck.transport"].replaceWith` | `string \| null` | `null` | Pins a replacement plugin ID (or `null` to keep the built-in). |

Example `plugins.patch.jsonc`:

```jsonc
{
  "plugins": {
    "codex-deck.transport": { "replaceWith": "<package-id>" }
  }
}
```

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `false` — required by Codex Deck; `POST /api/plugins/codex-deck.transport/enabled` with `{"enabled":false}` and `codex-deck plugin disable codex-deck.transport` are rejected.
- **Replaceable (`replaceable`)**: `true` — package plugins may wrap `WebTransport` via `ctx.transport.register(...)` or `replaces: ["codex-deck.transport"]`. Because `codex-deck.transport` is a `SHELL_PART_PLUGINS` member, it remains active under a replacement so omitted methods still delegate to the shell.
- Replace or restore via HTTP or CLI:
  - `POST /api/plugins/codex-deck.transport/replacement` with `{"with":"<package-id>"}` (or `{"with":null}` to restore)
  - `codex-deck plugin replace codex-deck.transport <package-id>` / `codex-deck plugin restore codex-deck.transport`

## HTTP API Examples

`<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` for secondary Codex homes).

```bash
# Inspect plugin state, replacement pins, and patch files
curl -sS "<origin>/api/plugins"
curl -sS "<origin>/api/plugins/patches"

# Replace or restore codex-deck.transport (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/codex-deck.transport/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":"<package-id>"}'
```

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify active composition and pins with `GET <origin>/api/plugins`, `GET <origin>/api/plugins/patches`, or `codex-deck plugin list --json`.
- If a custom transport package breaks UI requests, open the app with `?safeMode=1` to run only shipped built-ins, or restore via `codex-deck plugin restore codex-deck.transport`.
- Never manually edit internal registry files on disk or call Fix dangling automatically.
