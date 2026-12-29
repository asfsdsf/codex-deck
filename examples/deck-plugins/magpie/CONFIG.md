# Magpie configuration

## Gateway

Keep Magpie running on the same machine as Codex Deck. The default is `http://127.0.0.1:3425`. The gateway must allow local catalog access. The picker sends no authorization headers, and no API key needs to be entered in Deck. Configure upstream providers in Magpie.

If Magpie listens on another port, merge this example into the global file in **Plugins → Edit patch files** and change `3425` to the gateway's port. A home patch can override the global port. Each port must be an integer from 1 to 65535.

```json
{
  "plugins": {
    "magpie": { "config": { "port": 3425 } }
  }
}
```

**Refresh** reloads the selected home and gateway. The Codex picker reads `/v1/codex/models`. The agent picker reads `/v1/models`. If a proxy is configured for the home, ensure loopback traffic can reach Magpie. A port change leaves previously written provider tables intact. Review any conflict with an existing `magpie_deck` table before changing its endpoint.

## Codex homes

The Deck daemon needs a recent Codex CLI on its path or in `CODEX_CLI_PATH`. The plugin uses the Codex app-server's `config/read` and `config/batchWrite` methods. Settings come from the home selected in Deck. The plugin may add `[model_providers.magpie_deck]` and change the top-level `model`, `model_provider` and `model_reasoning_effort`. The provider uses the public loopback marker `magpie`. The restore record stores only those three defaults before and after a switch.

Refresh after changing a config file externally. When a profile, project or managed policy takes precedence, check **Config diagnostics** for the effective provider. Codex can accept a project model while keeping the home provider. Setting the home default does not migrate existing threads. Explicit composer choices can override defaults. If you switch projects in an open draft, select **Use in this draft** again to check the new project.

## Agent homes

The main Codex home serves agent homes. Each preference is stored under that agent's ID. The plugin recognizes choices prefixed with `magpie/` or `magpie:`, choices labelled Magpie, and DeepSeek Harness provider/model tuples. A choice must also appear in the running gateway's catalog. If no match appears, connect the agent in Magpie, reopen the agent session and refresh. Support depends on the models exposed by the agent's ACP implementation. The plugin never edits agent configuration or starts a turn.
