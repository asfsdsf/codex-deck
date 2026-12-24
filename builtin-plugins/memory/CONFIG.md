# Configuring Memory insights (`codex-deck.memory`)

## Where settings live

- **No standalone plugin config keys or secrets**: `codex-deck.memory` defines no options in `/api/plugins/codex-deck.memory/config`, no `localStorage` settings, and no plugin secrets.
- **Codex Memory settings (CLI config / Memories modal)**: Whether Codex uses and generates memories is stored in Codex CLI config (`memories.use_memories` and `memories.generate_memories`), managed via the **Memories** modal (`web/components/memories-modal.tsx`) or `GET`/`POST /api/codex/memories`.
- **Plugin enablement & UI overrides**: Managed via the plugin registry (`POST /api/plugins/codex-deck.memory/enabled` or `codex-deck plugin`) and declarative patch files (`<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`).

## Supported Options

### Codex Memory Settings (`/api/codex/memories`)

| Key / Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `useMemories` (`memories.use_memories`) | `boolean` | `false` | Use stored memories in subsequent threads. |
| `generateMemories` (`memories.generate_memories`) | `boolean` | `false` | Generate memories from subsequent threads (also updates the active thread's memory mode when changed via `POST /api/codex/memories` with `threadId`). |

### Plugin & UI Patch Keys (`plugins.patch.jsonc`)

| Surface / Patch Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `plugins["codex-deck.memory"].enabled` | `boolean` | `true` | Enables or disables the plugin. |
| `plugins["codex-deck.memory"].replaceWith` | `string \| null` | `null` | Selects a replacement plugin ID (must declare `replaces: ["codex-deck.memory"]`). |
| `ui["slot.memory.settings:codex-deck.memory/insights-inline"]` | `{ hidden?, order?, title? }` | Shown (`"Memory insights"`) | Hides, reorders, or renames the inline panel inside the Memories modal. |
| `ui["view:codex-deck.memory/memory-insights"]` | `{ hidden?, title? }` | Shown (`"Memory insights"`) | Hides or renames the standalone dialog view. |
| `ui["command:codex-deck.memory/memory-insights"]` | `{ hidden?, title? }` | Shown (`"Memory insights"`) | Hides or renames the `/memory-insights` command. |

## Enable, Disable, and Replacement

- `canDisable`: `true` | `replaceable`: `true`
- **HTTP API**:
  - Enable/disable: `POST /api/plugins/codex-deck.memory/enabled` with `{"enabled": true | false}`
  - Replace/restore: `POST /api/plugins/codex-deck.memory/replacement` with `{"replaceWith": "<pluginId>" | null}`
- **CLI**:
  - `codex-deck plugin enable codex-deck.memory` / `codex-deck plugin disable codex-deck.memory`
  - `codex-deck plugin replace codex-deck.memory <withId>` / `codex-deck plugin restore codex-deck.memory`

## Verification & Safety

- Verify plugin state via `GET /api/plugins` or `GET /doc/plugins/codex-deck.memory`.
- Verify read-only endpoints: `GET /api/plugins/codex-deck.memory/routes/memories/status`, `GET /api/plugins/codex-deck.memory/routes/threads/<id>/memory`, and `GET /api/codex/memories`.
- **Do not** call `POST /api/codex/memories/reset` without explicit user confirmation — it permanently deletes local memory files and rollout summaries.
- **Do not** manually edit `<home>/codex-deck/plugin-registry.json`, and always supply the current `rev` from `GET /api/plugins/patches` before calling `PUT /api/plugins/patches`.
