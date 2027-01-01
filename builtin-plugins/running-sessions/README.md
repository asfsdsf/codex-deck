# Running sessions (`codex-deck.running-sessions`)

Choose **Running** on the left or **Running sessions** on the right to see live work across Codex homes, agent homes and chat providers on this connection. You can open either pane before selecting a conversation.

**Running** is the default. Choose **All open** beside the count to include sessions that are still open after a turn finishes. Choose **Running** to switch back.

| Show            | Sessions included                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Running         | Active turns and chat replies. A turn that needs input moves to **Waiting for you**.                                   |
| All open        | Every session the backend holds, including sessions waiting for input, idle sessions and sessions opening or stopping. |
| Waiting for you | Sessions with a pending approval, permission request or question.                                                      |
| Idle            | Sessions with no pending work that can be stopped without interrupting a turn.                                         |

Chat providers hold a conversation only while generating a reply. Closed sessions stay in their home’s history.

## Search and filter

- Type in **Search** to match a title, session ID, home, project path, source or chat model. Press Escape to clear the search.
- Choose **View options** beside Search. The four **Show** counts reflect your current search and filters. Narrow the list by **Source**, **Home** or **Project**. Changing the source resets the home and project. Changing the home resets the project.
- Group by home, status or project. Choose **Compact** for single-line titles. Remove a filter with its × button or choose **Reset view** to return to the defaults.
- Each pane, including a split right pane, keeps its own view as you switch homes. These choices last until you reload or change connections. The Codex list and home picker have separate filters.

Select a row to open its home, conversation and composer. A check marks the current conversation. On a phone the drawer closes to reveal it. A session ID stands in for a missing title. **Refresh running sessions** checks both the home list and activity.

The plugin shares the home picker's activity snapshot and live updates. It reads indexed and in-memory details. Opening the list does not launch inactive homes, resume sessions or read transcripts. Local pages receive activity changes over SSE. Remote pages poll through the remote transport. Hidden pages catch up when visible.
