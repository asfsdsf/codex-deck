# Configuring Experimental settings (`codex-deck.experimental`)

## Where settings live

- **Plugin config (`/api/plugins/codex-deck.experimental/config`)**: None; this plugin defines no standalone plugin config keys and stores no plugin secrets.
- **Codex CLI user config (`features.<name>`)**: Saved updates call Codex app-server `config/batchWrite` with `mergeStrategy: "replace"` and `reloadUserConfig: true` on `features.<name>`. When setting a flag to `false`, `writeExperimentalFeatures` writes `null` (clearing the override) unless `feature.defaultEnabled` is `true` or `name === "daemon_auto_start"`.
- **Plugin & UI overrides (`plugins.patch.jsonc`)**: Controls plugin enablement, replacement, and UI visibility/labels in `<home>/codex-deck/plugins.patch.jsonc` or `<main home>/codex-deck/global/plugins.patch.jsonc`.

## Supported Options

| Setting / Address | Where | Type / Values | Default / Effect |
| --- | --- | --- | --- |
| `updates.<featureName>` | `POST .../experimental` -> Codex `features.*` | `boolean` (<= 100 keys) | Enables/disables non-`removed`, non-`deprecated` flags from `experimentalFeature/list` |
| `plugins["codex-deck.experimental"]` | `plugins.patch.jsonc` | `{ enabled?, replaceWith? }` | Enable/disable or replace plugin |
| `view:codex-deck.experimental/experimental` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the Experimental features dialog view |
| `command:codex-deck.experimental/experimental` | `plugins.patch.jsonc` (`ui`) | `{ hidden?, title?, order?, priority? }` | Patch the `/experimental` command |

Example `plugins.patch.jsonc` override:

```jsonc
{
  "plugins": { "codex-deck.experimental": { "enabled": true } },
  "ui": { "command:codex-deck.experimental/experimental": { "hidden": false } }
}
```

## Enable, Disable, and Replacement

- `canDisable: true` and `replaceable: true` (applies to `codex` homes only; `scope: "home"`).
- HTTP: `POST /api/plugins/codex-deck.experimental/enabled` with `{"enabled":true|false}`; `POST /api/plugins/codex-deck.experimental/replacement` with `{"with":"<pluginId>"|null}`.
- CLI: `codex-deck plugin enable codex-deck.experimental` / `codex-deck plugin disable codex-deck.experimental` / `codex-deck plugin replace codex-deck.experimental <withId>` / `codex-deck plugin restore codex-deck.experimental`.

## Verification & Safety

- Verify effective flags via `GET /api/plugins/codex-deck.experimental/routes/experimental` or `/doc/plugins/codex-deck.experimental/config`.
- Verify patch state via `GET /api/plugins/patches` or `codex-deck plugin patch show`.
- Never write `~/.codex/config.toml` directly without explicit user confirmation, never submit more than 100 keys in `updates` (server rejects with HTTP 400), and never modify plugin registry files directly.
