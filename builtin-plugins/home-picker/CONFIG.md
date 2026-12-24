# Configuring Home picker (`codex-deck.home-picker`)

## Where settings live

- **Standalone plugin config (`/api/plugins/codex-deck.home-picker/config`)**: None. `codex-deck.home-picker` defines no plugin-level `config` keys (`config` is `null` by default).
- **Configured homes & providers**: The entries shown in the picker come from Codex Deck's configured Codex homes (`/api/codex/homes`), ACP agent homes (`codex-deck.agents`), and LLM chat providers (Settings / main home configuration).
- **UI & replacement (`plugins.patch.jsonc`)**: Controlled via `ui` patch entries or plugin replacement (`replaceWith`).

## Supported Options

`codex-deck.home-picker` exposes no plugin `config` options. Its registered shell component can be addressed in `plugins.patch.jsonc` under `"ui"` (`hidden`, `order`, `priority`, `title`):

| UI Address | Supported `ui` Patch Keys | Effect |
| --- | --- | --- |
| `component.app.home-picker:codex-deck.home-picker/component` | `hidden`, `order`, `priority`, `title` | Controls UI patch properties for the `app.home-picker` component |

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `false` (required built-in). `POST /api/plugins/codex-deck.home-picker/enabled` with `{"enabled":false}` and `codex-deck plugin disable codex-deck.home-picker` are rejected.
- **Replaceable (`replaceable`)**: `true` (member of `SHELL_PART_PLUGINS`, not in `PROTECTED_PLUGINS`). Replace via `POST /api/plugins/codex-deck.home-picker/replacement` (`{"with":"<pkgId>"}`), `codex-deck plugin replace codex-deck.home-picker <pkgId>`, or `"replaceWith"` in `plugins.patch.jsonc`. Restore with `{"with":null}` or `codex-deck plugin restore codex-deck.home-picker`.

## Verification & Safety

- Verify plugin state and active patches via `GET /api/plugins`, `GET /api/plugins/patches`, or `/doc/plugins/codex-deck.home-picker`.
- Verify available homes via `GET /api/codex/homes` or `/doc/homes`.
- Do not edit `plugin-registry.json` manually, and never request or echo chat-provider API keys or agent credentials.
