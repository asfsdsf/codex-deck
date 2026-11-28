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

/**
 * The Turn changes built-in: the files each turn of a session changed, read
 * incrementally from its rollout through the core `sessions.items` service.
 * Completed turns never change, so each session's rollout is read once and
 * then only from where the last read stopped.
 */
export function turnChangesServer(): PluginDefinition {
  return {
    inject: ["sessions"],
    provides: [TURN_CHANGES_PLUGIN_ID],
    apply(ctx) {
      const threads = new Map<string, ThreadIndex>();

      const refresh = (threadId: string): Promise<TurnChangesIndex> => {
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
