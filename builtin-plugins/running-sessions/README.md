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
- Group by home, status or project. **Compact** uses the same single-line rows as the default Codex list. Choose **Comfortable** for more room. Remove a filter with its × button or choose **Reset view** to clear the search, expand groups and restore the defaults.
- Each pane, including a split right pane, keeps its own view as you switch homes. These choices last until you reload or change connections. The Codex list and home picker have separate filters.

## Groups and session controls

Select a group heading to collapse or expand it. A collapsed group still shows its count and indicators for running, waiting, failed or unread sessions. Searching reveals matches in collapsed groups. Clearing the search restores the previous groups. In **All open**, large project groups have **Show more** and **Show less** controls.

- Select a session title to open its home, conversation and composer. The current row is highlighted. On a phone the drawer closes to reveal the conversation. A session ID stands in for a missing title.
- Pause the pointer over a row to preview its title, project, status and available times. The preview opens beside the pane when there is room.
- Select the icon on the left to open **Session process** without switching conversations. **Stop** closes the held session and ends any running turn. For a chat it interrupts the reply. The conversation stays in history.
- Open **More actions** (…) or right-click a row to use the same actions offered in that session’s home. You can **Rename**, **Archive** or **Delete session** for a Codex session even while viewing a different home. Read controls and plugin actions depend on the home and session. **Show only this project** filters just this pane.
- **Pin** and **Unpin** apply only to Running. Pinned sessions appear first in their groups across both Running panes. Each home’s own list keeps its pins separately.
- A project belonging only to the selected Codex home also has a **+** button for a new draft.

On a keyboard, focus a heading or button and press Enter. Use the arrow keys in a menu and press Escape to return to its button. **Refresh running sessions** checks both the home list and activity.

The plugin shares the home picker's activity snapshot and live updates. It reads indexed and in-memory details. Opening the list does not launch inactive homes, resume sessions or read transcripts. Local pages receive activity changes over SSE. Remote pages poll through the remote transport. Hidden pages catch up when visible.
