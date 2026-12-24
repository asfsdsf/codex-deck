# Transcript export (`codex-deck.export`)

Download the complete available conversation transcript, including tool calls and results, as Markdown.

- **ID**: `codex-deck.export` (`uuid`: `ee77258c-d057-4eb3-ab60-b86329193acf`)
- **Type**: Optional (`canDisable: true`, `replaceable: true`)
- **Default enabled**: `true`
- **Homes**: `codex` (scope: `home`)
- **Dependencies**: None
- **Source**: `builtin`

## What it does

- Loads the active session's messages via `getConversation(threadId)` (`GET /api/conversation/:id`) and formats them in the browser with `transcriptMarkdown()` (`web/transcript-export.ts`).
- Formats `# Conversation transcript`, `Session: <threadId>`, per-message role headings (`## User`, `## Assistant`, etc.) separated by `---`, metadata (`timestamp`, `model`, `phase`, `contentTokenCount`, `In progress` when streaming), `### Reasoning`, `### Tool: ...`, `### Tool result`, attached/generated images (`### Generated image (<status>)`), `threadGoal`, and moderation restrictions (`getAnswerRestriction`).
- Displays total message count, UTF-8 byte size, an editable export file name, and a read-only Markdown preview, then downloads via a client-side `text/markdown` Blob (`downloadMarkdown`).
- Supports **Refresh transcript** to re-fetch newly streamed turns after the dialog opens.

## UI & Server Surfaces

- **Dialog view**: `export` ("Export transcript") — patch address `view:codex-deck.export/export`.
- **Command**: `/export` (`id: "export"`, `supportsInlineArgs: true`, `requiresSession: true`) — opens `export` view with optional inline filename argument; patch address `command:codex-deck.export/export`.
- **Server routes / services**: None (`hasClient: true`, client-only built-in plugin).

## AI Assistant Guidance

- Tell users they can run `/export` or `/export <filename>` in any selected Codex session to preview and download a `.md` transcript.
- Running turns are captured at export/refresh time (`In progress`); advise users to click **Refresh transcript** after a turn completes if they opened `/export` mid-stream.
- To inspect transcript data from the API directly, read `GET /api/conversation/<sessionId>` (or `/doc/plugins/codex-deck.export`) rather than reading or editing raw rollout `.jsonl` files.
- Never modify plugin registry files directly and never trigger Fix dangling automatically.
