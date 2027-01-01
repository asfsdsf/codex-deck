# Running sessions (`codex-deck.running-sessions`)

Choose **Running** on the left or **Running sessions** on the right to see live work across every configured Codex home, agent home and chat provider on this connection. You can open either pane before selecting a session.

- Each group shows the home name, its kind and the number of running sessions. Search by title, project, model, session ID or home. Search is local to each pane.
- Select a row to switch to its home and open the conversation in the usual canvas and composer. A check marks the current conversation. On a narrow screen the drawer closes to reveal it.
- A session leaves the list when its turn ends or pauses for input. Use the home picker's **Waiting for you** shortcut to find requests for approval or input. The conversation stays open after its turn ends.
- Rows use the session ID until a title is available. A missing activity snapshot shows a retry action. **Refresh running sessions** checks both the home list and activity.

The plugin shares the home picker's activity snapshot and live updates. It reads only indexed and in-memory details for running sessions. Opening the list does not launch inactive homes, resume sessions or read transcripts. Local pages receive activity changes over SSE. Remote pages poll through the remote transport. Hidden pages catch up when visible.
