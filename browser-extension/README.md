# Codex Deck Browser (Chrome and Edge extension)

Lets Codex read and operate pages in the user's browser and adds a Codex chat
to the browser's side panel. See [docs/COMPUTER_USE.md](../docs/COMPUTER_USE.md).

```sh
pnpm build:extension     # type-check and build into dist/browser-extension
```

Load `dist/browser-extension` with **Load unpacked** on `chrome://extensions`
or `edge://extensions` (Developer mode on). The `key` in `manifest.json` pins
the extension id to `chmieadiakpljdbkbfhibpiojminjidg`; the bridge only
accepts that origin.

| Source                | What it does                                                                                                                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/background.ts`   | Service worker: connects to the bridge (`ws://127.0.0.1:17860/extension`), runs the browser tools, tracks the current tab and the "Codex" tab group, enforces Stop                            |
| `src/content.ts`      | Injected on demand: the page outline with `[ref=eN]`, actions (click, type, keys, select, hover, scroll, wait), and the overlay (pointer, ripple, highlight, glow, "Codex is working · Stop") |
| `src/sidepanel/`      | The side panel: Codex Deck itself in a frame (`Root.tsx`), or the compact chat (`App.tsx`) on Codex Deck's session API with steps, approvals and answers                                      |
| `src/shared.ts`       | Constants and message types                                                                                                                                                                   |
| `src/page-context.ts` | The `<browser_context>` format and the panel ⇄ Codex Deck messages, shared with the Codex Deck web app                                                                                        |
| `src/chrome.d.ts`     | The Chrome API typings this extension uses                                                                                                                                                    |

The bridge port is baked in when building: `node browser-extension/build.mjs
--port <n> --out <folder>` makes a copy for another port (17860 by default).

Tests (Chromium; each run builds its own copy of the extension for a free
port, so a copy loaded in your browser is never involved; the Codex spec needs
`pnpm build` first):

| Spec                                          | What it covers                                                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/integration/browser-extension.spec.ts` | The real bridge and MCP server driving a page: snapshot, typing, clicks, tabs, the overlay, Stop, origin checks                                |
| `tests/integration/browser-sidepanel.spec.ts` | The side panel against a scripted Codex Deck API: steps, an approval card, the markdown answer                                                 |
| `tests/integration/browser-codex.spec.ts`     | The whole chain with a real `codex app-server` and only the model scripted: the side panel asks, Codex calls the browser MCP, the page changes |

`CODEX_DECK_TEST_SHOTS=<folder>` saves screenshots of each.
