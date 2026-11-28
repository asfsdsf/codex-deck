# Turn notes

A minimal server-and-client plugin. Turn it on for a session from the
session row's `…` menu; every turn that ends there is noted, and the notes
appear in the **Turn notes** right pane (`/turn-notes`).

| File              | Shows                                                                                                                                                                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plugin.json`     | Package metadata only                                                                                                                                                                                                                           |
| `server.mjs`      | A service with exposed methods (`turn-notes`), `ctx.storage` with `update`, a `ui/status-action` listener, and a child that injects `lease` and `sessions` to record `turn/*` events in the runner only, with `ctx.ui.push` and `ctx.ui.status` |
| `client.mjs`      | A session toggle, the default status tip, a right-pane entry, a settings page with `setDirty`, a command, shadow-root mountables styled with `--deck-*` tokens, `onPush` and `onResync`                                                         |
| `server.test.mjs` | The test kit: fake `sessions`, toggles, published events, exposed calls, pushes, statuses and a passive process                                                                                                                                 |

Install it with **Plugins → Import plugin folder**, or link it while you
change it:

```sh
mkdir -p ~/.codex/codex-deck/plugins
ln -s "$PWD/examples/deck-plugins/turn-notes" ~/.codex/codex-deck/plugins/turn-notes
```

Test it from the Codex Deck checkout:

```sh
pnpm build:server
node --test examples/deck-plugins/turn-notes/*.test.mjs
```

Outside the checkout, set `CODEX_DECK_DIR` to the checkout. See the
[plugin guide](../../../docs/DECK_PLUGINS.md).
