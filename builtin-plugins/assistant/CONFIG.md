# Configuring Assistant and toasts (`codex-deck.assistant`)

## Where settings live

`codex-deck.assistant` has **no standalone plugin config keys** in `/api/plugins/codex-deck.assistant/config` and no plugin secrets.

- **Window dimensions & reviewed action state**: kept in-memory per browser page (`AssistantStore` in `web/ai/assistant-store.ts`), not persisted to `localStorage`.
- **Destination choice & session bindings**: stored on the Codex Deck host via the core `ai` service (`destination` / `get`), not cached in browser storage.
- **UI component overrides & replacement**: configured in `plugins.patch.jsonc` (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

`codex-deck.assistant` exposes two component addresses in `plugins.patch.jsonc` under `"ui"`:

| Address | Supported keys | Type / Default | Effect |
| --- | --- | --- | --- |
| `component:codex-deck.assistant/app.assistant` | `hidden` | `boolean` (default `false`) | Hides the floating AI assistant window host |
| `component:codex-deck.assistant/app.assistant` | `priority` | `number` | Controls layering precedence with replacement components |
| `component:codex-deck.assistant/app.toasts` | `hidden` | `boolean` (default `false`) | Hides the plugin toast notification container |
| `component:codex-deck.assistant/app.toasts` | `priority` | `number` | Controls layering precedence with replacement components |

## Enable, Disable, and Replacement

- **Can disable**: No (`canDisable: false`). Calling `POST /api/plugins/codex-deck.assistant/enabled` with `{"enabled":false}` or `codex-deck plugin disable codex-deck.assistant` is rejected.
- **Replaceable**: Yes (`replaceable: true`). A package declaring `"replaces": ["codex-deck.assistant"]` can replace `app.assistant` and/or `app.toasts`:
  - `codex-deck plugin replace codex-deck.assistant <packageId>` / `codex-deck plugin restore codex-deck.assistant`
  - `POST /api/plugins/codex-deck.assistant/replacement` with `{"with":"<packageId>"|null}`
  - Or `"plugins": { "codex-deck.assistant": { "replaceWith": "<packageId>" } }` in `plugins.patch.jsonc`
  - Shell-part built-ins keep running part-by-part under replacement, so replacing one component leaves the other intact.

## HTTP API Examples

`<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` for secondary Codex homes).

```bash
# Inspect plugin status and current patch files
curl -sS "<origin>/api/plugins"
curl -sS "<origin>/api/plugins/patches"

# Replace or restore codex-deck.assistant (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/codex-deck.assistant/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":"<packageId>"}'
```

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify active plugins and patches via `GET <origin>/api/plugins` or `GET <origin>/api/plugins/patches`.
- Never write directly to plugin registry files on disk, and never expose credentials or secrets in assistant prompts or responses.
