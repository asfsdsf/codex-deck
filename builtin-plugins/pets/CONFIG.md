# Configuring Pets (`codex-deck.pets`)

## Where settings live

`codex-deck.pets` has **no standalone plugin config keys** in `/api/plugins/codex-deck.pets/config` and no plugin secrets. Pet selection and placement are stored in:

- **Codex CLI config**: `tui_pet` top-level key in `<codexHome>/config.toml` (read/written via `GET` and `POST /api/codex/pets`, or the `/pets` picker).
- **Custom pet definitions**: `<codexHome>/avatars/*/avatar.json` and `<codexHome>/pets/*/pet.json` (built-in spritesheets are cached lazily under `<codexHome>/cache/tui-pets/assets/`).
- **Browser-local widget position** (`localStorage`): `codex-deck:pet-position:v1` (`{"x":number,"y":number}`, clamped to viewport edges; defaults to bottom-right).
- **Plugin enablement & UI overrides**: `plugins.patch.jsonc` or plugin manager API/CLI.

## Supported Options

- **Active pet (`tui_pet` in `<codexHome>/config.toml`, via `POST /api/codex/pets` with `{"petId":"..."}`)**:
  - Built-in IDs (`api/pets.ts`): `codex`, `dewey`, `fireball`, `rocky`, `seedy`, `stacky`, `bsod`, `null-signal`.
  - Disable selection: `disabled` (accepted aliases: `disable`, `hide`, `hidden`, `off`, `none`).
  - Custom IDs: `custom:<id>` (discovered from `avatars/` or `pets/` manifests).
- **UI component addresses in `plugins.patch.jsonc` under `"ui"`**:
  - `component:codex-deck.pets/app.pet` (`hidden`, `priority`) — floating companion widget.
  - `component:codex-deck.pets/dialog.pets` (`hidden`, `priority`) — pet picker modal.

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`, `defaultEnabled: true`).
  - HTTP: `POST /api/plugins/codex-deck.pets/enabled` with `{"enabled":false}` (or `true`)
  - CLI: `codex-deck plugin disable codex-deck.pets` / `codex-deck plugin enable codex-deck.pets`
  - Patch (`plugins.patch.jsonc`): `"plugins": { "codex-deck.pets": { "enabled": false } }`
- **Replaceable**: Yes (`replaceable: true`). A package declaring `"replaces": ["codex-deck.pets"]` can replace `app.pet` and/or `dialog.pets`:
  - `codex-deck plugin replace codex-deck.pets <packageId>` / `codex-deck plugin restore codex-deck.pets`
  - `POST /api/plugins/codex-deck.pets/replacement` with `{"with":"<packageId>"|null}`

## Verification & Safety

- Verify active selection via `GET /api/codex/pets` and plugin state via `GET /api/plugins`.
- Selecting a built-in pet downloads its `.webp` spritesheet into `<codexHome>/cache/tui-pets/assets/` if not already cached.
- Never manually edit plugin registry files on disk.
