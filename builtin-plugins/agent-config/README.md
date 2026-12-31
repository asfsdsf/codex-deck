# Agent config (`codex-deck.agent-config`)

Agent config is a built-in plugin for ACP agent homes. It ships enabled with Codex Deck and depends on the **Agents** built-in. It supplies native defaults to the existing model and reasoning pickers below the **New session** composer and a native file editor to **Settings → Current agent home → Agent config**.

## Availability

The server and client are included in the normal `pnpm build`. Updating Deck includes this plugin automatically. No package import, archive or separate installation is needed.

It appears as **Agent config** in **Plugins**, where it can be disabled. It serves agent homes through the main Deck process. Opening a preview or editor does not change native settings.

## Use

1. Pick an agent home, then click **New session**. The preview reads the home config and recognized model or effort environment variables without making an ACP session. The last new session in the matching running process can supply missing choices. A label identifies these sources. If the plugin has no evidence for a value, the agent chooses it.
2. The composer uses the same model and reasoning pickers as an open session. Leave them alone to accept the agent's actual startup settings. If the last new session started with different values, **Use shown defaults** requests the displayed home settings for this session. Search the pickers or enter an ID directly. **Reset** clears the override. Deck checks the model first and the new model's effort options second. If a choice fails, the session stays open and the first message stays in the composer. Check the controls and send again.
3. To change future defaults, use **Edit defaults** or open the Agent config settings page. In an open conversation, the **/agent-config** command also opens the editor. Confirm the agent label and absolute destination before saving. **Edit file** loads the full file, which can contain credentials. Avoid opening it on a shared screen.

The preview describes home settings. A workspace, admin policy, login, provider, or cached process can override them. Some agents need a restart to read saved settings. The plugin does not restart processes, change existing sessions or create empty sessions for discovery. The agent's own controls are authoritative after creation.

See [Configuration](CONFIG.md) for file locations, custom commands, and write safeguards.

## Development

```sh
node --test tests/unit/agent-config/*.test.mjs
pnpm build
pnpm exec playwright test tests/integration/agent-config.spec.ts
```

The native tests also run as part of `pnpm test`. Browser tests start a fresh temporary Deck home and verify the built-in is enabled without installing anything. A mock ACP subprocess covers draft choices and first-message delivery.
