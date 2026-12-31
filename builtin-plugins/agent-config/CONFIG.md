# Configuring Agent config

Choose **Settings → Current agent home → Agent config**. The label and absolute path identify the file. Review the destination again before pressing **Save changes**. Editing a native file affects other applications or agent homes using that same file. No home settings are written just by opening the page.

## File selection

The Agents service resolves the selected home ID on the Deck machine. The folder chosen for the agent wins, followed by that home's environment, the inherited process environment, and the catalog default. A folder selected in Deck accepts an absolute path or a leading `~/`. Use absolute paths in environment variables. Empty, relative or unresolved overrides do not authorize a fallback write. Neither Deck's current project nor its Codex data directory supplies an agent home.

| Agent              | Native user file                                                                        | Default fields                                                                                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code        | $CLAUDE_CONFIG_DIR/settings.json                                                        | model, settings env, per-model or global effortLevel                                                                                                                             |
| Gemini CLI         | $GEMINI_CLI_HOME/.gemini/settings.json                                                  | model.name and existing thinking settings                                                                                                                                        |
| Antigravity CLI    | $GEMINI_HOME/antigravity-cli/settings.json                                              | model                                                                                                                                                                            |
| Kimi Code          | $KIMI_CODE_HOME/config.toml                                                             | default_model, thinking.enabled and thinking.effort, model tables and overrides                                                                                                  |
| DeepSeek harness   | $DSH_HOME/profiles/acp/cordis.patch.yml                                                 | agent-default-model provider, model and reasoningEffort. An overriding $DSH_HOME/cordis.patch.yml is marked shared.                                                              |
| OpenCode           | OPENCODE_CONFIG or a config in OPENCODE_CONFIG_DIR, otherwise $XDG_CONFIG_HOME/opencode | model, variant and the primary agent's matching variant. Looks for opencode.jsonc, opencode.json, then config.json.                                                              |
| Qwen Code          | $QWEN_HOME/settings.json                                                                | model.name and existing thinking settings                                                                                                                                        |
| Goose              | $XDG_CONFIG_HOME/goose/config.yaml or %APPDATA%/Block/goose/config/config.yaml          | active provider's model or GOOSE_MODEL, GOOSE_THINKING_EFFORT                                                                                                                    |
| GitHub Copilot CLI | $COPILOT_HOME/settings.json                                                             | model and effortLevel                                                                                                                                                            |
| Cursor Agent       | $CURSOR_CONFIG_DIR/cli-config.json or ~/.cursor/cli-config.json                         | model.modelId and associated display fields                                                                                                                                      |
| Kiro CLI           | $KIRO_HOME/settings/cli.json or ~/.kiro/settings/cli.json                               | chat.defaultModel and per-model chat.modelDefaults. See [Kiro settings](https://kiro.dev/docs/reference/settings/) and [reasoning effort](https://kiro.dev/docs/models/effort/). |
| Factory Droid      | $FACTORY_HOME_OVERRIDE/.factory/settings.json                                           | sessionDefaultSettings or the existing top-level model, custom model metadata                                                                                                    |
| Auggie             | ~/.augment/settings.json                                                                | defaultModel and defaultThinkingLevel for [Auggie 1.x](https://docs.augmentcode.com/cli/settings)                                                                                |
| CodeBuddy          | $CODEBUDDY_CONFIG_DIR/settings.json                                                     | model                                                                                                                                                                            |
| Qoder              | $QODER_CONFIG_DIR/settings.json                                                         | model.name, preferences for the selected model and reasoningEffort                                                                                                               |
| Mistral Vibe       | $VIBE_HOME/config.toml                                                                  | active_model                                                                                                                                                                     |
| Hermes             | $HERMES_HOME/config.yaml or the active profile's config.yaml                            | model.default or model.model, agent.reasoning_effort                                                                                                                             |

Home variables shown in the table use the agent's standard user location when unset. `XDG_CONFIG_HOME` defaults to `~/.config`. The plugin only edits the selected home file. It leaves workspace settings, other profiles and separate credential stores alone.

- For DeepSeek, the ACP profile's `acp.config.provider` and `acp.config.model` select the launch model when present. Otherwise the preview reads `agent-default-model`. The profile root, profile patch and shared home patch are composed in order. The editor updates the selected entry, and the version check includes all three files. ACP reasoning defaults come from the selected provider's configuration. The ACP plugin has no persistent effort field, so its effort picker applies to the new session only. A home-level override affects every profile using it. Select the provider and model separately when editing a default. The draft accepts an ACP ID in the form `["provider","model"]`. Model suggestions include providers declared in the patch and individual provider entries added with `insert`.
- For Claude Code, a file-level `env` pin applies across models. The editor uses `env.CLAUDE_CODE_EFFORT_LEVEL` for `max`. For other levels it updates an existing pin or uses the selected model's setting when available.
- Clearing effort removes an override where supported. When Kimi, DeepSeek or Droid inherits an effort from model metadata, the draft shows the effective value and the editor leaves the override blank.

## Custom commands

Custom ACP commands with a recognized native home variable, such as `CLAUDE_CONFIG_DIR` or `KIMI_CODE_HOME`, use that agent's adapter in the selected directory. Other custom commands start with ACP-only discovery. To opt in to native editing, give that home a dedicated home variable and directory in Agents. In **Plugins → Agent config → Configuration** set the plugin's JSON configuration, keyed by the exact agent home ID. An explicit mapping takes precedence over adapter detection. For a home named `work` whose command reads `$WORK_HOME/config.json`, use this shape.

```json
{
  "custom": {
    "work": {
      "homeEnv": "WORK_HOME",
      "file": "config.json",
      "model": "session.model",
      "effort": "session.reasoningEffort"
    }
  }
}
```

Use only fields that contain model and effort identifiers. The plugin sends those values to the browser in the automatic preview. The effort key is optional. The variable must match the one in Agents. Use a config or settings filename directly inside the home with a JSON, JSONC, TOML, YAML or YML extension. Nested keys are dot-separated. Never put credentials in this mapping.

## Review and recovery

- The form edits scalar fields and checks the rest of the parsed document for changes. A malformed file or unsupported layout may require **Edit file**. The file editor validates syntax and top-level shape. Agent-specific schemas, account access and model availability are still checked by the agent.
- Only existing directories and regular, unlinked UTF-8 files up to 1 MiB are supported. Full-file saves must also fit Deck's 1 MiB service request limit after JSON encoding. A missing file in a verified folder is created only after confirmation. A new file is created exclusively. Replacements use a private temporary file in the same directory and atomic rename.
- Saves compare the inspected version with the current home, launch settings, file identity and contents, including both DeepSeek layers. A concurrent edit or a changed destination requires **Reload**. Copy any unsaved work before reloading. Deck clients share a lock and receive a change notification. External programs can write independently of Deck's lock.
- The service exposes `inspect({origin})`, `readFile({origin,version})` and `save({origin,version,changes})` or `save({origin,version,content})` through Deck's plugin transport. The origin is the selected `agent:<id>`. File contents can include secrets. Use the form for routine work and only load full text when explicitly requested. The change event carries the origin alone.
