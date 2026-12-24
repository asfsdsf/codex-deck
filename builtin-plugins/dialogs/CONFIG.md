# Configuring Dialogs (`codex-deck.dialogs`)

## Where settings live

`codex-deck.dialogs` has **no standalone plugin config keys** in `/api/plugins/codex-deck.dialogs/config` and stores no plugin secrets.

- Each dialog acts as a UI presenter for actions and settings owned by Codex Deck or Codex CLI (such as permissions, MCP servers, memories, voice settings, worktrees, or workflows).
- Per-component visibility and replacement overrides are configured via `plugins.patch.jsonc` (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

Each of the 25 components registered by `codex-deck.dialogs` can be addressed in `plugins.patch.jsonc` under `"ui"` using `component:codex-deck.dialogs/<componentName>`:

| Category | Component names (`component:codex-deck.dialogs/<name>`) |
| --- | --- |
| Shell & sessions | `app.dialog-frame`, `app.new-session`, `dialog.attachments`, `dialog.delete-session`, `dialog.rename-session`, `dialog.rewind`, `dialog.session-status` |
| Codex & extensions | `dialog.agents`, `dialog.auto-review`, `dialog.collaboration-mode`, `dialog.diff-skill`, `dialog.extensions`, `dialog.mcp`, `dialog.memories`, `dialog.organization`, `dialog.permissions`, `dialog.review`, `dialog.voice-settings`, `dialog.worktree` |
| Terminal & workflow | `dialog.delete-terminal`, `dialog.terminal-skill`, `dialog.delete-workflow`, `dialog.new-workflow`, `dialog.workflow-confirm`, `dialog.workflow-skill` |

Supported `"ui"` patch keys per component address:
- `hidden` (`boolean`, default `false`) — suppresses rendering that component.
- `priority` (`number`) — adjusts layering order against another plugin registering the same component name.

## Enable, Disable, and Replacement

- **Can disable**: No (`canDisable: false`). `POST /api/plugins/codex-deck.dialogs/enabled` with `{"enabled":false}` and `codex-deck plugin disable codex-deck.dialogs` are rejected.
- **Replaceable**: Yes (`replaceable: true`). A replacement package declaring `"replaces": ["codex-deck.dialogs"]` can override one or more dialog component names:
  - `codex-deck plugin replace codex-deck.dialogs <packageId>` / `codex-deck plugin restore codex-deck.dialogs`
  - `POST /api/plugins/codex-deck.dialogs/replacement` with `{"with":"<packageId>"|null}`
  - Or `"plugins": { "codex-deck.dialogs": { "replaceWith": "<packageId>" } }` in `plugins.patch.jsonc`
  - Shell-part built-ins keep running part-by-part under replacement, so overriding one dialog leaves the rest intact.

## HTTP API Examples

`<origin>` is the dynamic Codex Deck server URL from `/doc` (append `?codexHome=<id>` for secondary Codex homes).

```bash
# Inspect plugin status and current patch files
curl -sS "<origin>/api/plugins"
curl -sS "<origin>/api/plugins/patches"

# Replace or restore codex-deck.dialogs (confirm with user first)
curl -sS -X POST "<origin>/api/plugins/codex-deck.dialogs/replacement" \
  -H "Content-Type: application/json" \
  -d '{"with":"<packageId>"}'
```

## Verification & Safety

- **AI Assistant API-first rule**: Prefer calling the documented HTTP endpoints above via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- Verify active plugins and patches via `GET <origin>/api/plugins` or `GET <origin>/api/plugins/patches`.
- Confirm with the user before submitting destructive dialogs (session/terminal/workflow deletion, rewind, merge-apply, or daemon stop) or changing security-sensitive settings like permissions and MCP servers.
- Never write directly to plugin registry files on disk.
