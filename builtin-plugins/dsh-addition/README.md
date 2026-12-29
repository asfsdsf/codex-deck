# DeepSeek harness addition (`codex-deck.dsh-addition`)

Fill ACP gaps for DeepSeek harness (`dsh`) agent homes by reading `dsh` session logs, session cache metadata, and provider-grouped model names.

- **ID**: `codex-deck.dsh-addition`
- **Required**: Optional (`canDisable: true`)
- **Default enabled**: Yes
- **Homes**: `codex`, `agent`, `chat`
- **Dependencies**: `codex-deck.agents`
- **Scope**: `global`
- **Source**: `builtin` (`version: 1.3.0`)

## What it does

- Registers an `AgentExtension` (`agentTypes: ["dsh"]`) with `codex-deck.agents` via `extend(...)` (tied to `ctx.signal`, so disabling or restarting either plugin cleanly removes or re-registers the addition).
- **`loadHistory`**: Because `dsh --profile acp` resumes sessions without replaying earlier messages, reads `<DSH_HOME>/sessions/<projectKey>/<sessionId>/session.v4.jsonl.zstd` (or `session.v4.jsonl`), decompressing with Node's `zlib.createZstdDecompress` (Node 22.15+) or the `zstd` CLI. Keeps user prompts (`source.kind === "user"`), assistant reasoning/text, tool calls/results, turn endings, and titles while skipping compaction rewrites (`surfaceOp`). Images over 8 MiB become placeholders and raster images over 3 KiB stay on disk for lazy loading.
- **`describeSessions`**: Fills missing `title` and `updatedAt` in `dsh`'s `session/list` output from `<DSH_HOME>/storages/session_projcache/sessions/<sessionId>.json` (cache versions `3`–`7`, verified against `cwd`), falling back to the session log's `mtimeMs`.
- **`describeSession`**: Reads each new or resumed session's effective permission preset (`permission/preset`, `sandbox/mode`, `approval/policy`) from fresh `session_projcache`, else `<DSH_HOME>/sessions/.../session.v4.jsonl(.zstd)`, else `<DSH_HOME>/profiles/acp/cordis.patch.yml`. Sessions configured with `approval: "never"` (such as `danger-full-access`) surface their real permission label (e.g. **Full Access**) and aligned `autoApprove` state instead of falling back to "Ask for approval".
- **`labelChoices`**: Appends `(<provider>)` to `model` option choices whose name appears under multiple providers (e.g. `deepseek-v4.1-flash (pxy)`), leaving single-provider model names unchanged.

## UI & Server Surfaces

- **Client UI**: None (`hasClient: false`).
- **Injected services**: `codex-deck.agents`.
- **Provided services**: None.
- **Plugin HTTP routes** (`/api/plugins/codex-deck.dsh-addition/routes/*`): None.

## AI Assistant Guidance

- Inspect plugin status at `/doc/plugins/codex-deck.dsh-addition` and `dsh` agent homes at `/doc/homes/agents`.
- If resumed `dsh` sessions show missing history on Node < 22.15, check whether the `zstd` binary is installed on `PATH` (or common user bin directories such as `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`).
- Never edit `dsh`'s session files, `session_projcache`, or `plugin-registry.json`, and never trigger Fix dangling automatically.
