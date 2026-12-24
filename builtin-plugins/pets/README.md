# Pets (`codex-deck.pets`)

Renders the draggable animated companion widget (`app.pet`) and the pet selection modal (`dialog.pets`).

- **ID**: `codex-deck.pets`
- **Status**: Optional (`canDisable: true`)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: None
- **Source**: `builtin` (scope: `home`)

## What it does

- Displays an animated 92×92 px spritesheet companion (`PetCompanion` in `web/components/pet-companion.tsx`) that can be dragged across the viewport and dismissed via right-click context menu (**Close pet**).
- Provides a searchable picker modal (`PetPicker`) opened from the `/pets` (alias `/pet`) slash command to select a built-in pet, a custom pet, or **Disable terminal pets**.
- Mirrors Codex CLI's `tui_pet` setting in `<codexHome>/config.toml` through core `/api/codex/pets` endpoints (`api/pets.ts`, `api/server/settings-routes.ts`).

## UI & Server Surfaces

- **Registered components** (`ctx.components` in `builtin-plugins/pets/client.tsx`):
  - `app.pet` — `PetCompanion` (`web/components/pet-companion.tsx`)
  - `dialog.pets` — `PetPicker` (`web/components/pet-companion.tsx`)
- **Slash command**: `/pets` (hidden alias `/pet` in `web/slash-commands.ts`).
- **Server routes**: No plugin routes under `/api/plugins/codex-deck.pets/routes/*`; pet state and assets use core routes:
  - `GET /api/codex/pets` — list available pets and current `tui_pet` selection.
  - `POST /api/codex/pets` — persist `petId` to `tui_pet` in `<codexHome>/config.toml`.
  - `GET /api/codex/pets/:petId/spritesheet` — serve cached built-in or custom spritesheet assets.
- **Provided/injected services**: None.

## AI Assistant Guidance

- Inspect plugin status at `/doc/plugins/codex-deck.pets` and `/doc/plugins/codex-deck.pets/config`, or inspect current pet selection via `GET /api/codex/pets`.
- Users can disable pets either by selecting `disabled` via `POST /api/codex/pets` (keeps plugin enabled) or disabling `codex-deck.pets` via `POST /api/plugins/codex-deck.pets/enabled` / `codex-deck plugin disable codex-deck.pets`.
- Never manually modify plugin registry files on disk or trigger Fix dangling automatically.
