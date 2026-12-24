# HTML preview (`codex-deck.html-preview`)

File viewer that renders `.html` and `.htm` workspace files inside a sandboxed preview frame in the Files pane.

- **ID**: `codex-deck.html-preview`
- **Kind**: Optional (`canDisable: true`, replaceable)
- **Default enabled**: `true`
- **Homes**: `codex`, `agent`
- **Dependencies**: `codex-deck.files`
- **Source**: `builtin`

## What it does

- Registers a file viewer (`Preview`) for `.html` and `.htm` files inside the Files pane, alongside `Code` and `Edit` mode buttons.
- Inlines up to 200 (`HTML_PREVIEW_MAX_ASSETS`) relative workspace assets (stylesheets with `url(...)` rewriting, icons, scripts, `img[src]`, `input[type=image][src]`, `video[poster]`, `<style>`, and inline `style="...url(...)"`) as `data:` URLs before rendering via `srcDoc`.
- Strips relative `img[srcset]` and `picture source[srcset]` attributes so uninlined candidates do not override inlined `src` assets.
- Isolates rendered pages inside `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer">` with a strict CSP (`connect-src 'none'; form-action 'none'`) so scripts cannot call Codex Deck's API or submit forms.
- Intercepts anchor clicks via `postMessage` (`codex-deck.html-preview/open`) to scroll `#` fragments in-frame, open workspace files in the Files pane, or open `http:`/`https:`/`mailto:` URLs in a new tab.

## UI & Server Surfaces

- **File viewer**: `id: "html"`, `title: "Preview"`, `extensions: [".html", ".htm"]` (shown in the Files pane toolbar; toggleable with **Code** and **Edit**)
- **Plugin server routes**: None (client-only built-in; uses `readText`, `readDataUrl`, and `openFile` provided by `codex-deck.files`)
- **Provided / injected services**: None

## AI Assistant Guidance

- Inspect `/doc/plugins/codex-deck.html-preview` to verify whether HTML preview is active and whether its dependency `codex-deck.files` is enabled in the current home.
- Remember that `connect-src 'none'` blocks `fetch`, `XHR`, `WebSocket`, and beacons inside previews, and only the first 200 relative assets (`HTML_PREVIEW_MAX_ASSETS`) are inlined; external CDN scripts/styles load only if reachable from the browser.
- Never advise removing `sandbox="allow-scripts"` or weakening the CSP to allow API calls from previewed HTML.
- Never edit `plugin-registry.json` directly and never trigger Fix dangling (`fixDanglingTurns`) automatically.
