# Codex Deck Plugin SDK

This package ships self-contained plugin SDK helpers, TypeScript declarations,
the server plugin test kit, documentation, and runnable example plugins.

## Imports

- **Runtime helpers and types**: `codex-deck/plugin-sdk`
  (`dist/plugin-sdk/index.js` and `dist/plugin-sdk/index.d.ts`)
- **Server test harness**: `codex-deck/plugin-sdk/testing`
  (`dist/plugin-testing.js` and `dist/plugin-testing.d.ts`)

If you installed `codex-deck` globally rather than as a local dependency, run:

```sh
codex-deck plugin sdk-path --json
```

to locate the bundled `.d.ts` declarations, test harness, docs, and examples on
disk.

## Documentation and examples

- [Plugin author guide](../docs/DECK_PLUGINS.md)
- [Plugin architecture](../docs/PLUGIN_ARCHITECTURE.md)
- [ACP agents and additions](../docs/ACP_AGENTS.md)
- Example plugins: `examples/deck-plugins/session-context/` and
  `examples/deck-plugins/turn-notes/`

## Quick start

```sh
# Scaffold a new plugin directly into your Codex home (live-reloaded by a running daemon)
codex-deck plugin init my-plugin

# Install a plugin from npm, Git, or a local folder
codex-deck plugin add <npm-spec | git-url | ./folder>

# Inspect what plugins and patches are active
codex-deck plugin list
```
