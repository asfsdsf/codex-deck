# Agent config

Agent config is an optional Codex Deck package for ACP agent homes. It adds a model and reasoning preview to **New session** and a native file editor to **Settings → Current agent home → Agent config**. It requires the **Agents** built-in version 1.1.0 or later.

## Install

From the Deck checkout, run `pnpm install` and `pnpm build` to build the updated host. Restart Deck with that build. Build the plugin separately and install it in the **main Codex home** that serves agent homes. Supply the same main directory you use to start Deck.

```sh
pnpm build:agent-config
node dist/index.js plugin add ./plugins/agent-config --dir "/absolute/path/to/main-codex-home"
```

Or choose **Plugins → Import from npm, Git or path** in that main home and select the built package directory. Make sure **Works in → Agent homes** is enabled. To transfer a self-contained archive to a different Deck machine, run `pnpm --dir plugins/agent-config pack` and import the resulting .tgz. All parsers are bundled. Installing the package does not change any native settings.

## Use

1. Pick an agent home, then click **New session**. The preview reads the home config and recognized model or effort environment variables without making an ACP session. The last new session in the matching running process can supply missing choices. A label identifies these sources. If the plugin has no evidence for a value, the agent chooses it.
2. Leave the choices alone to accept the agent's actual startup settings. If the last new session started with different values, **Use shown defaults** requests the displayed home settings for this session. You can also use the pickers or **Enter IDs**. **Reset** clears the override. Deck checks the model first and the new model's effort options second. If a choice fails, the session stays open and the first message stays in the composer. Check the controls and send again.
3. To change future defaults, use **Edit defaults** or open the Agent config settings page. In an open conversation, the **/agent-config** command also opens the editor. Confirm the agent label and absolute destination before saving. **Edit file** loads the full file, which can contain credentials. Avoid opening it on a shared screen.

The preview describes home settings. A workspace, admin policy, login, provider, or cached process can override them. Some agents need a restart to read saved settings. The plugin does not restart processes, change existing sessions or create empty sessions for discovery. The agent's own controls are authoritative after creation.

See [Configuration](CONFIG.md) for file locations, custom commands, and write safeguards.

## Development

```sh
pnpm --dir plugins/agent-config test
pnpm build:agent-config
pnpm exec playwright test tests/integration/agent-config.spec.ts
```

Run the browser tests from a built Deck checkout. They install the package under a temporary Deck home and use a mock ACP subprocess. The generated server.mjs includes the parser licenses and is rebuilt by the pack command.
