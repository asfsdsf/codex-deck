import type { BridgeMessage } from "../../api/plugins/core/types";
import { PluginError } from "../../api/plugins/errors";
import type { PluginDefinition, ServiceObject } from "../../api/plugins/types";
import { requiredText, serviceInput } from "../panes/service-input";
import { TURN_CHANGES_RECORD_TYPES, TurnChangesIndex } from "./extract";
import { TURN_CHANGES_PLUGIN_ID, type TurnChangesService } from "./types";

/** Sessions whose index stays in memory (least recently used go first). */
const MAX_THREADS = 16;
/** Turn ids one `turns` call may name. */
const MAX_TURN_IDS = 500;
/** Rollout bytes read per `sessions.items` page. */
const PAGE_BYTES = 8 * 1024 * 1024;
/** Pages read per refresh; a longer rollout continues on the next call. */
const MAX_PAGES = 64;
/** Bridge messages read per page of an agent session. */
const BRIDGE_PAGE = 1000;

interface ThreadIndex {
  index: TurnChangesIndex;
  cursor: string | null;
  /** Refreshes of one thread run one after another. */
  queue: Promise<unknown>;
}

function turnIdsOf(input: Record<string, unknown>): string[] | undefined {
  const value = input.turnIds;
  if (value === undefined || value === null) return undefined;
  if (
    !Array.isArray(value) ||
    value.length > MAX_TURN_IDS ||
    value.some((id) => typeof id !== "string" || !id || id.length > 256)
  )
    throw new PluginError(
      "invalid-input",
      `turnIds must be a list of at most ${MAX_TURN_IDS} turn ids.`,
    );
  return [...new Set(value as string[])];
}

const NUMBERED_HUNK = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;

/**
 * One file section of a Codex-format patch (`*** Update File: ...` and its
 * hunks) as a `FileChange` item entry, or null when its hunks carry no line
 * numbers (an `apply_patch` call is then the only record of it).
 */
export function fileChangeOf(section: string): Record<string, unknown> | null {
  const [header = "", ...rest] = section.replace(/\r\n/g, "\n").split("\n");
  const match = /^\*\*\* (Add|Delete|Update) File: (.+)$/.exec(header);
  if (!match) return null;
  const path = match[2]!.trim();
  if (match[1] === "Add")
    return {
      path,
      kind: { type: "add" },
      diff:
        rest
          .map((line) => (line.startsWith("+") ? line.slice(1) : line))
          .join("\n") + "\n",
    };
  if (match[1] === "Delete")
    return { path, kind: { type: "delete" }, diff: "" };
  const move = rest.find((line) => line.startsWith("*** Move to: "));
  const lines = rest.filter((line) => !line.startsWith("*** "));
  const hunks = lines.filter((line) => line.startsWith("@@"));
  if (hunks.length ? !hunks.every((line) => NUMBERED_HUNK.test(line)) : !move)
    return null;
  return {
    path,
    kind: {
      type: "update",
      move_path: move ? move.slice("*** Move to: ".length).trim() : null,
    },
    diff: lines.join("\n"),
  };
}

/** An agent session's key (`<agent home>/<session>`); Codex thread ids have no `/`. */
function isAgentSession(threadId: string): boolean {
  return threadId.includes("/") && !threadId.startsWith("llm:");
}

/**
 * The records the index reads, rebuilt from an agent session's bridge
 * messages: each turn's start and prompt, and its edits. Agents report edits
 * as diffs with line numbers, which the bridge passes on as `apply_patch`
 * file changes; a successful one becomes a `FileChange` item, as Codex
 * records applied patches. Sections without line numbers stay patches.
 */
export function bridgeRecords(
  messages: readonly BridgeMessage[],
  cwd: string | null,
  activeTurnId: string | null,
): unknown[] {
  const records: unknown[] = [{ type: "session_meta", payload: { cwd } }];
  const turns: string[] = [];
  for (const message of messages) {
    const turnId = message.turnId;
    if (!turnId) continue;
    const timestamp =
      message.at === null ? undefined : new Date(message.at).toISOString();
    if (!turns.includes(turnId)) {
      turns.push(turnId);
      records.push({
        type: "event_msg",
        payload: { type: "task_started", turn_id: turnId },
      });
    }
    if (message.kind === "user") {
      records.push({
        type: "event_msg",
        payload: { type: "user_message", message: message.text },
      });
      continue;
    }
    const tool = message.tool;
    const sections = (tool?.changes ?? [])
      .map((change) => change.diff)
      .filter((diff): diff is string => !!diff);
    if (!tool || message.kind !== "tool" || !sections.length) continue;
    const changes = sections.map(fileChangeOf);
    if (changes.every(Boolean)) {
      if (tool.output !== null && !tool.isError)
        records.push({
          type: "event_msg",
          timestamp,
          payload: {
            type: "item_completed",
            turn_id: turnId,
            item: { type: "FileChange", status: "completed", changes },
          },
        });
      continue;
    }
    const callId = tool.callId ?? message.id;
    records.push({
      type: "response_item",
      payload: {
        type: "custom_tool_call",
        name: "apply_patch",
        call_id: callId,
        input: ["*** Begin Patch", ...sections, "*** End Patch"].join("\n"),
      },
    });
    if (tool.output !== null)
      records.push({
        type: "response_item",
        timestamp,
        payload: {
          type: "custom_tool_call_output",
          call_id: callId,
          output: { success: !tool.isError },
        },
      });
  }
  for (const turnId of turns)
    if (turnId !== activeTurnId)
      records.push({
        type: "event_msg",
        payload: { type: "task_complete", turn_id: turnId },
      });
  return records;
}

/**
 * The Turn changes built-in: the files each turn of a session changed, read
 * incrementally from its rollout through the core `sessions.items` service.
 * Completed turns never change, so each session's rollout is read once and
 * then only from where the last read stopped. An agent session has no
 * rollout: its open transcript is read through the `bridge` on each call.
 */
export function turnChangesServer(): PluginDefinition {
  return {
    inject: ["sessions", "bridge"],
    provides: [TURN_CHANGES_PLUGIN_ID],
    apply(ctx) {
      const threads = new Map<string, ThreadIndex>();

      const agentIndex = async (
        threadId: string,
      ): Promise<TurnChangesIndex> => {
        const bridge = ctx.use("bridge");
        const state = await bridge.state({ session: threadId });
        const messages: BridgeMessage[] = [];
        let afterId: string | undefined;
        for (let page = 0; page < MAX_PAGES; page += 1) {
          if (ctx.signal.aborted)
            throw new PluginError("canceled", "Turn changes stopped.");
          const result = await bridge.messages({
            session: threadId,
            kinds: ["user", "tool"],
            limit: BRIDGE_PAGE,
            ...(afterId ? { afterId } : {}),
          });
          messages.push(...result.messages);
          if (!result.next) break;
          afterId = result.next;
        }
        const index = new TurnChangesIndex();
        for (const record of bridgeRecords(
          messages,
          state.cwd,
          state.running ? state.activeTurnId : null,
        ))
          index.ingest(record);
        return index;
      };

      const refresh = (threadId: string): Promise<TurnChangesIndex> => {
        if (isAgentSession(threadId)) return agentIndex(threadId);
        let entry = threads.get(threadId);
        if (entry) threads.delete(threadId);
        else
          entry = {
            index: new TurnChangesIndex(),
            cursor: null,
            queue: Promise.resolve(),
          };
        threads.set(threadId, entry);
        while (threads.size > MAX_THREADS)
          threads.delete(threads.keys().next().value!);
        const current = entry;
        const run = current.queue.then(async () => {
          const sessions = ctx.use("sessions");
          for (let page = 0; page < MAX_PAGES; page += 1) {
            if (ctx.signal.aborted)
              throw new PluginError("canceled", "Turn changes stopped.");
            const result = await sessions.items({
              threadId,
              cursor: current.cursor,
              types: TURN_CHANGES_RECORD_TYPES,
              maxBytes: PAGE_BYTES,
            });
            if (result.reset) current.index.reset();
            for (const item of result.items) current.index.ingest(item.record);
            current.cursor = result.cursor;
            if (result.done) break;
          }
          return current.index;
        });
        current.queue = run.catch(() => undefined);
        return run;
      };

      const service: TurnChangesService = {
        async turns(params) {
          const input = serviceInput(params);
          const threadId = requiredText(input, "threadId", 256);
          const turnIds = turnIdsOf(input);
          const index = await refresh(threadId);
          return {
            turns: turnIds
              ? turnIds.map((turnId) => index.summary(turnId))
              : index.summaries(),
          };
        },
        async diff(params) {
          const input = serviceInput(params);
          const threadId = requiredText(input, "threadId", 256);
          const turnId = requiredText(input, "turnId", 256);
          return (await refresh(threadId)).diff(turnId);
        },
      };
      ctx.provide(TURN_CHANGES_PLUGIN_ID, service as unknown as ServiceObject, {
        expose: ["turns", "diff"],
      });
    },
  };
}
