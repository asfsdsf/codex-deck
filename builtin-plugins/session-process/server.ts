import { PluginError, toPluginError } from "../../api/plugins/errors";
import type {
  Json,
  PluginDefinition,
  ServiceObject,
} from "../../api/plugins/types";
import { requiredText, serviceInput } from "../panes/service-input";
import {
  HELD_SESSIONS_CHANGED,
  SESSION_PROCESS_PLUGIN_ID,
  type HeldSession,
  type HeldSessionList,
  type SessionProcessService,
} from "./types";

/** A held session as the app-server client reports it. */
export interface HeldThread {
  threadId: string;
  status: HeldSession["status"];
}

/** This home's Codex app-server, as create-server hands it to the plugin. */
export interface SessionProcessDeps {
  /** Ask the app-server (never starts it). */
  list(): Promise<HeldThread[]>;
  /** As last reported, without asking. */
  snapshot(): HeldThread[];
  start(threadId: string): Promise<void>;
  stop(threadId: string): Promise<void>;
  onChange(listener: () => void): () => void;
}

/** Changes within this window go out as one push. */
const PUSH_DELAY_MS = 50;

function listOf(threads: readonly HeldThread[] | null): HeldSessionList {
  return {
    supported: threads !== null,
    sessions: (threads ?? []).map(({ threadId, status }) => ({
      sessionId: threadId,
      status,
    })),
  };
}

/**
 * The Session process built-in: which sessions this Codex home's app-server
 * holds, pushed to browsers as they change, and Start/Stop for one session.
 * Without `deps` (no app-server integration) it reports `supported: false`.
 */
export function sessionProcessServer(
  deps?: SessionProcessDeps,
): PluginDefinition {
  return {
    provides: [SESSION_PROCESS_PLUGIN_ID],
    apply(ctx) {
      if (deps) {
        let timer: (() => void) | null = null;
        void ctx.effect(() => {
          const unsubscribe = deps.onChange(() => {
            if (timer) return;
            timer = ctx.setTimeout(() => {
              timer = null;
              ctx.ui.push(
                HELD_SESSIONS_CHANGED,
                listOf(deps.snapshot()) as unknown as Json,
              );
            }, PUSH_DELAY_MS);
          });
          return () => {
            unsubscribe();
            timer?.();
            timer = null;
          };
        });
      }

      const act = async (
        params: unknown,
        action: (threadId: string) => Promise<void>,
      ): Promise<HeldSessionList> => {
        const sessionId = requiredText(serviceInput(params), "sessionId", 256);
        if (!deps)
          throw new PluginError(
            "service-unavailable",
            "This Codex Deck cannot start or stop sessions.",
          );
        try {
          await action(sessionId);
        } catch (error) {
          // Codex refusing (another app has the session open) is a conflict.
          throw toPluginError(
            error,
            error instanceof Error &&
              (error.name === "CodexInputError" ||
                error.name === "CodexThreadHeldElsewhereError")
              ? "conflict"
              : "upstream",
          );
        }
        return listOf(deps.snapshot());
      };

      const service: SessionProcessService = {
        async list() {
          if (!deps) return listOf(null);
          try {
            return listOf(await deps.list());
          } catch {
            // The app-server is starting or gone: report what it last said.
            return listOf(deps.snapshot());
          }
        },
        start: (params) => act(params, (id) => deps!.start(id)),
        stop: (params) => act(params, (id) => deps!.stop(id)),
      };
      ctx.provide(
        SESSION_PROCESS_PLUGIN_ID,
        service as unknown as ServiceObject,
        { expose: ["list", "start", "stop"] },
      );
    },
  };
}
