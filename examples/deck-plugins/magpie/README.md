# Magpie for Codex Deck

Pick a model from a running [Magpie](https://github.com/yetone/magpie) gateway for the home selected in Codex Deck. The plugin adds the **Magpie** right pane and the `/magpie` command. Installation leaves all model choices unchanged.

## Install globally

In a Codex Deck checkout with dependencies installed, run the following from the repository root. Substitute the daemon's main home if it differs from `~/.codex`.

```sh
pnpm build:server
node dist/index.js plugin add ./examples/deck-plugins/magpie --global --dir "$HOME/.codex"
node dist/index.js plugin list --dir "$HOME/.codex"
```

Alternatively, use **Plugins → Import plugin folder** and choose **Import for all Codex homes**. A global install copies the package into `<main home>/codex-deck/global/plugins/magpie/`. Run the add command again to update the copy. For development, add `--link` to follow changes to the source directory.

## Choose a Codex model

1. Start Magpie on the Deck machine and choose a Codex home in Deck's sidebar. Open **Magpie** from the right pane or enter `/magpie`.
2. Filter by name, provider or ID. Check the model ID, context window and available reasoning levels.
3. Select **Set home default**, review the home and model, then choose **Apply default**. The change applies to new sessions using that Codex home, including Codex CLI. The plugin reuses an active Magpie route or adds a separate `magpie_deck` provider. If the previous reasoning effort is unsupported it uses a compatible value.
4. Once connected, **New session with this model** opens an empty session with the selected model. It uses the current session's project folder or an absolute path you enter on the Deck machine. The picker checks that the project's effective provider goes through Magpie.
5. If Deck already shows a **New session** draft, choose a project in the center pane. **Use in this draft** changes the composer's model while keeping your text, branch and worktree selection. Neither session action changes the home default.

**Restore defaults** restores the model, provider and reasoning effort recorded before the first switch. It works with the gateway offline. It is available while the corresponding defaults still match a saved selection. The provider entry stays so earlier threads can resume. Restore before uninstalling if you want the previous defaults back.

## Choose an agent model

Enable the **Agents** plugin in the main home and connect the relevant agent in Magpie. Select the agent home in Deck, then open the Magpie pane.

- **Save preference** remembers a model in this home's picker. **Clear preference** forgets it. These actions leave the agent's own configuration alone.
- **Use in this session** requests a model switch through the Agent Client Protocol (ACP) in an idle session. The agent must advertise a matching Magpie model. Available choices appear first. The session label follows changes made in the agent toolbar or another tab.
- **New session with this model** opens a blank agent session and requests its advertised model. If the agent cannot confirm the choice, the pane warns you. Check the session's model before sending a message.

## How it works

The server requests the two catalogs from the loopback gateway on the Deck machine. It validates each selection again, scopes changes to the current home and broadcasts updates to other tabs. A version-checked Codex `config/batchWrite` edits the user layer of `config.toml`. The client uses Deck's normal session action and composer controls to carry the model into the first turn. It never submits a prompt.

See [configuration and troubleshooting](CONFIG.md) for port settings and compatibility details.

## Test

Run these commands from the checkout. The second test command includes an isolated round trip with the real Codex CLI. Both use temporary homes and a local test catalog.

```sh
pnpm build:server
node --test examples/deck-plugins/magpie/*.test.mjs
MAGPIE_TEST_CODEX=1 node --test examples/deck-plugins/magpie/*.test.mjs
```

Outside a checkout, set `CODEX_DECK_DIR` to the built Codex Deck directory.
