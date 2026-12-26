# Magpie

This package connects Codex Deck to a running [Magpie](https://github.com/yetone/magpie)
gateway. It discovers Magpie's Codex model catalog and writes the selected
provider and model to the active Codex home's `config.toml`.

The plugin is intended to be installed globally. Its Magpie URL and gateway
key are shared by all Codex homes, while each home keeps its own selected model
and provider configuration.

## Install globally

From the Codex Deck checkout:

```sh
codex-deck plugin init magpie --global
```

For development, import this folder from **Plugins → Import plugin folder** and
choose **Import for all Codex homes**, or link it into:

```sh
mkdir -p ~/.codex/codex-deck/global/plugins
ln -s "$PWD/examples/deck-plugins/magpie" ~/.codex/codex-deck/global/plugins/magpie
```

Start Magpie first, then open the **Magpie** pane or its Settings page in Codex
Deck. Set the gateway URL if needed, save the gateway key when Magpie requires
one, refresh the model list, and choose **Use this model**.

The default gateway URL is `http://127.0.0.1:3425`. The plugin never returns
the saved gateway key to the browser. It writes `env_key = "MAGPIE_API_KEY"`
when a key is configured and places that key in the running Codex Deck process
environment for subsequently started Codex processes. Existing Codex turns
must finish before Codex reloads the changed configuration.

## What it changes

Selecting a model updates the active home’s `config.toml` with a `magpie`
model provider using Magpie’s `/v1` gateway and `/v1/codex/models` catalog.
The file is updated atomically and a lock prevents concurrent plugin requests
from overwriting each other.

The plugin does not start or stop Magpie. Run `magpie serve` or the Magpie
desktop application separately.
