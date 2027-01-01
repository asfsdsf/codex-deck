# Configuring Running sessions

`codex-deck.running-sessions` is an optional built-in plugin, enabled by default for Codex, agent and chat workspaces. It has no separate settings. The plugin manager can disable both entries together. Agent homes and chat providers use the main home's plugins.

The two entries can be hidden, renamed or reordered independently in the `ui` section of `plugins.patch.jsonc`.

| Pane  | UI address                                       | Default order |
| ----- | ------------------------------------------------ | ------------- |
| Left  | `pane.left:codex-deck.running-sessions/running`  | 25            |
| Right | `pane.right:codex-deck.running-sessions/running` | 35            |

Search, status, source, home, project, grouping and density are local to each pane on this page. Use **View options** to change them. **Reset view** clears the search and restores the Running view grouped by home.

While a pane is visible the plugin shares the existing `GET /api/codex-homes` catalog and `GET /api/codex-homes/activity?details=open` snapshot. Each home's optional `openDetails` array lists the local session ID, status and any available title, working directory or chat model. Status can be `running`, `waiting`, `idle`, `opening`, `stopping`, `error` or `open`. A queued agent session can remain open without being safe to stop.

Omit the query parameter for the home picker’s counts and running and waiting IDs. The earlier `?details=running` option still returns only `runningDetails` alongside that summary.

The source and destination must be on the same connected machine. There is no additional server plugin, provider credential or polling interval to configure.
