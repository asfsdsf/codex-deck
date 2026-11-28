# Session context

A server-only plugin with a `session/before-first-message` transform: every new
session gets one block of developer instructions, and the message stays as
typed. While it runs, the composer shows "Adding session context…".

The text comes from the plugin's configuration, validated by `config.parse`:

```sh
curl -X PUT http://localhost:12001/api/plugins/session-context/config \
  -H 'Content-Type: application/json' \
  -d '{"config":{"text":"Answer in British English."}}'
```

A changed configuration restarts the plugin; an invalid one marks it failed
(see its **Logs** in the plugin manager).

Test it from the Codex Deck checkout:

```sh
pnpm build:server
node --test examples/deck-plugins/session-context/*.test.mjs
```

Outside the checkout, set `CODEX_DECK_DIR` to the checkout. See
[First-message transforms](../../../docs/DECK_PLUGINS.md#first-message-transforms).
