# Configuring App state and actions (`codex-deck.state`)

## Where settings live

`codex-deck.state` has **no standalone plugin config keys**, no plugin secrets, no Settings UI page, and no `config.toml` options (`GET /api/plugins/codex-deck.state/config` returns an empty config).

Its layer ordering, visibility, and replacement are controlled via:
- **`plugins.patch.jsonc`** (home: `<home>/codex-deck/plugins.patch.jsonc`; global: `<main home>/codex-deck/global/plugins.patch.jsonc`)
- **Plugin HTTP API** (`/api/plugins/codex-deck.state/replacement`, `/api/plugins/patches`)
- **Plugins UI** (`Plugins` dialog) or **`codex-deck plugin` CLI**

## Supported Options

No plugin-level `config` keys exist. Declarative `plugins.patch.jsonc` targets:

| Address / Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `ui["app:codex-deck.state/controller"].priority` | `number` | `0` | Adjusts controller priority (outermost for `actions`; runs last for `transformState`). |
| `ui["app:codex-deck.state/controller"].hidden` | `boolean` | `false` | Hides this controller entry from composed `sortedAppControllers`. |
| `plugins["codex-deck.state"].replaceWith` | `string \| null` | `null` | Pins a replacement plugin ID (or `null` to keep the built-in). |

Example `plugins.patch.jsonc`:

```jsonc
{
  "plugins": {
    "codex-deck.state": { "replaceWith": "<package-id>" }
  }
}
```

## Enable, Disable, and Replacement

- **Can disable (`canDisable`)**: `false` — required by Codex Deck; `POST /api/plugins/codex-deck.state/enabled` with `{"enabled":false}` and `codex-deck plugin disable codex-deck.state` are rejected.
- **Replaceable (`replaceable`)**: `true` — package plugins can wrap or override actions/state via `ctx.app.register(...)` or `replaces: ["codex-deck.state"]`. Because `codex-deck.state` is a `SHELL_PART_PLUGINS` member, it keeps running under a replacement so un-overridden actions continue delegating to the shell.
- Replace or restore via HTTP or CLI:
  - `POST /api/plugins/codex-deck.state/replacement` with `{"with":"<package-id>"}` (or `{"with":null}` to restore)
  - `codex-deck plugin replace codex-deck.state <package-id>` / `codex-deck plugin restore codex-deck.state`

## Verification & Safety

- Verify active composition and pins with `GET /api/plugins`, `GET /api/plugins/patches`, or `codex-deck plugin list --json`.
- If a replacement controller blocks message sending or navigation, open `?safeMode=1` in the browser to load only shipped built-ins, then run `codex-deck plugin restore codex-deck.state`.
- Never manually edit internal registry files on disk or trigger Fix dangling automatically.
