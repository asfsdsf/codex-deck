# Configuring Pets (`codex-deck.pets`)

In the HTTP examples below, `<origin>` is the dynamic Codex Deck server URL from `/doc` (for secondary Codex homes, append `?codexHome=<id>`).

## Where settings live

`codex-deck.pets` has **no standalone plugin config keys** in `<origin>/api/plugins/codex-deck.pets/config` and no plugin secrets. Pet selection and placement are stored in:

- **Codex CLI config**: `tui_pet` top-level key in `<codexHome>/config.toml` (read/written via `GET` and `POST <origin>/api/codex/pets`, or the `/pets` picker).
- **Custom pet definitions**: `<codexHome>/avatars/*/avatar.json` and `<codexHome>/pets/*/pet.json` (built-in spritesheets are cached lazily under `<codexHome>/cache/tui-pets/assets/`).
- **Browser-local widget position** (`localStorage`): `codex-deck:pet-position:v1` (`{"x":number,"y":number}`, clamped to viewport edges; defaults to bottom-right).
- **Plugin enablement & UI overrides**: `plugins.patch.jsonc` or plugin manager API/CLI.

## Supported Options

- **Active pet (`tui_pet` in `<codexHome>/config.toml`, via `POST <origin>/api/codex/pets` with `{"petId":"..."}`)**:
  - Built-in IDs (`api/pets.ts`): `codex`, `dewey`, `fireball`, `rocky`, `seedy`, `stacky`, `bsod`, `null-signal`.
  - Disable selection: `disabled` (accepted aliases normalized server-side: `disable`, `hide`, `hidden`, `off`, `none`).
  - Custom IDs: `custom:<id>` (discovered from `avatars/*/avatar.json` or `pets/*/pet.json` manifests).
- **UI component addresses in `plugins.patch.jsonc` under `"ui"`**:
  - `component:codex-deck.pets/app.pet` (`hidden`, `priority`) — floating companion widget.
  - `component:codex-deck.pets/dialog.pets` (`hidden`, `priority`) — pet picker modal.

## Core Pet HTTP Routes

Mounted on the core Codex Deck server (`api/server/settings-routes.ts`):

- `GET <origin>/api/codex/pets` — returns `{ currentPetId, disabledPetId, pets }`.
- `POST <origin>/api/codex/pets` (**Mutating** — writes `tui_pet` in `<codexHome>/config.toml` and caches built-in spritesheets if needed; confirm with the user before changing their pet setting if they have not explicitly asked to set it).
- `GET <origin>/api/codex/pets/:petId/spritesheet` — returns the spritesheet image (`image/webp`, `image/png`, `image/jpeg`, or `application/octet-stream`).

```bash
# List available pets and current tui_pet selection:
curl -s "<origin>/api/codex/pets"

# Select a pet (or "disabled" to disable):
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"petId":"codex"}' \
  "<origin>/api/codex/pets"
```

## Enable, Disable, and Replacement

- **Can disable**: Yes (`canDisable: true`, `defaultEnabled: true`).
  - HTTP:
    ```bash
    curl -s -X POST -H "Content-Type: application/json" \
      -d '{"enabled":true}' \
      "<origin>/api/plugins/codex-deck.pets/enabled"
    ```
  - CLI: `codex-deck plugin disable codex-deck.pets` / `codex-deck plugin enable codex-deck.pets`
  - Patch (`plugins.patch.jsonc`): `"plugins": { "codex-deck.pets": { "enabled": false } }`
- **Replaceable**: Yes (`replaceable: true`). A package declaring `"replaces": ["codex-deck.pets"]` can replace `app.pet` and/or `dialog.pets`:
  - `codex-deck plugin replace codex-deck.pets <packageId>` / `codex-deck plugin restore codex-deck.pets`
  - HTTP (`{"with":"<packageId>"}` or `{"with":null}`):
    ```bash
    curl -s -X POST -H "Content-Type: application/json" \
      -d '{"with":null}' \
      "<origin>/api/plugins/codex-deck.pets/replacement"
    ```
- **Declarative patches**:
  ```bash
  curl -s "<origin>/api/plugins/patches"
  # Supply the current rev from GET /api/plugins/patches when calling PUT:
  curl -s -X PUT -H "Content-Type: application/json" \
    -d '{"scope":"home","rev":"<rev>","text":"{\n  \"plugins\": {\n    \"codex-deck.pets\": { \"enabled\": true }\n  }\n}\n"}' \
    "<origin>/api/plugins/patches"
  ```

## AI Assistant Guidance

- **API-first rule**: Prefer calling these documented HTTP endpoints via `curl` (or proposing a registered `deck-action` when one exists) instead of using browser control (`codex-deck-browser` / clicking the UI); only fall back to browser automation when no API or action supports the requested operation.
- **Read-only inspection**:
  ```bash
  curl -s "<origin>/api/codex/pets"
  curl -s "<origin>/api/plugins"
  curl -s "<origin>/api/plugins/codex-deck.pets/logs"
  ```

## Verification & Safety

- Verify active selection via `GET <origin>/api/codex/pets`, plugin status/state via `GET <origin>/api/plugins`, and plugin logs via `GET <origin>/api/plugins/codex-deck.pets/logs`.
- Selecting a built-in pet downloads its `.webp` spritesheet into `<codexHome>/cache/tui-pets/assets/` if not already cached.
- Never manually edit plugin registry files on disk. Never reveal secrets or ask users for API keys/tokens in chat.
