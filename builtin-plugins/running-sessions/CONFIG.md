# Configuring Running sessions

`codex-deck.running-sessions` is an optional built-in plugin, enabled by default for Codex, agent and chat workspaces. It has no separate settings. The plugin manager can disable both entries together. Agent homes and chat providers use the main home's plugins.

The two entries can be hidden, renamed or reordered independently in the `ui` section of `plugins.patch.jsonc`.

| Pane  | UI address                                       | Default order |
| ----- | ------------------------------------------------ | ------------- |
| Left  | `pane.left:codex-deck.running-sessions/running`  | 25            |
| Right | `pane.right:codex-deck.running-sessions/running` | 35            |

The plugin uses the existing `GET /api/codex-homes` catalog and `GET /api/codex-homes/activity?details=running`. The optional `runningDetails` array contains the local session ID and any available title, working directory or chat model. The `running` array determines membership. Omit the query parameter to read activity without these details.

The source and destination must be on the same connected machine. There is no additional server plugin, provider credential or polling interval to configure.
