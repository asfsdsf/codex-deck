# Performance (`codex-deck.performance`)

Measure the active browser tab's page load, conversation rendering, long main-thread tasks, heap usage, and remote request timings entirely in browser memory.

- **ID**: `codex-deck.performance` (UUID: `7b4457cc-fb54-4e83-85d5-afc66a944cc0`)
- **Required / Optional**: Optional (`canDisable: true`, replaceable)
- **Default enabled**: `true` (inherits disabled state if `codex-deck.diagnostics` was disabled via `splitFrom: "codex-deck.diagnostics"` without an explicit entry)
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None in manifest (`dependsOn` unset)
- **Source**: builtin (`hasClient: true`, client-only — no server definition)

## What it does

- Collects up to 120 recent numeric samples per metric in-memory (`PerformanceSamples` in `builtin-plugins/performance/performance.ts`) without recording API paths, prompts, or session IDs.
- Captures startup timings before optional plugins finish loading (`takeStartupSamples`), and discards early samples if disabled or failed (`finishPerformanceStartup`).
- Measures 8 metrics:
  - `load` ("Page load") and `paint` ("First contentful paint") from browser Navigation/Paint timing APIs.
  - `conversation` ("Open conversation") and `render` ("Render messages") recorded by `web/components/session-view.tsx`.
  - `remote` ("Remote request") and `sync` ("Remote conversation sync"), plus failure counts (`recordRemoteFailure`), recorded by `web/remote-client.ts`.
  - `longTask` ("Long main thread task") via `PerformanceObserver` when `longtask` entries are supported.
  - `heap` ("JavaScript heap", in MiB) sampled every 10 seconds while the tab is visible when `performance.memory` is exposed.
- Renders Latest, Median, P95, sample count, and remote failure count in Settings → Performance (`performance-view.tsx`), polling every 1.5 seconds while active and unpaused, with **Pause/Resume** and **Clear samples** buttons.

## UI & Server Surfaces

- **Settings page**: `Performance` (`order: 30`; runtime settings ID defaults to `codex-deck.performance`, patch address `settings:codex-deck.performance/codex-deck.performance`; cataloged in `/doc/plugins/codex-deck.performance`)
- **Command**: `/performance` (`id: "performance"`, "Performance") — opens Settings (`ctx.navigate.settings()`)
- **Services & HTTP routes**: None (no exposed RPC services, no `/routes/*` endpoints; all data remains in the browser tab and clears on page reload)

## AI Assistant Guidance

All HTTP URLs below use `<origin>` (the dynamic Codex Deck server URL from `/doc`); append `?codexHome=<id>` for secondary Codex homes.

- Explain that `codex-deck.performance` is strictly per-tab and client-side: there is no backend API endpoint to read samples, and reloading the tab clears all collected metrics.
- Point users to **Settings → Performance** (or `/performance`) to inspect `Latest`, `Median`, `P95`, and `Remote request failures since reset`, or to **Pause**/**Clear samples** while reproducing slowdowns.
- Inspect plugin state and docs via `GET <origin>/api/plugins`, `GET <origin>/doc/plugins/codex-deck.performance`, and `GET <origin>/doc/plugins/codex-deck.performance/config`.
- Note browser support caveats: `Long main thread task` and `JavaScript heap` only appear in browsers that expose `PerformanceObserver` `longtask` entries and `performance.memory`.
- **Safety guardrails**: Never edit `<home>/codex-deck/plugin-registry.json` directly, and never trigger `fixDanglingTurns` automatically.
