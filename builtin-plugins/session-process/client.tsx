import type { ClientModule, SlotProps } from "../../plugin-sdk";
import { sessionKey, type AgentSessionResult } from "../agents/types";
import { createHeldSessionsStore } from "./store";
import { SessionStatusMark, type AgentSessionControl } from "./status-mark";
import {
  HELD_SESSIONS_CHANGED,
  SESSION_STATUS_SLOT,
  type HeldSessionList,
} from "./types";

const AGENTS_SERVICE = "codex-deck.agents";

/**
 * Session process: a mark left of each session row tells whether Codex Deck
 * has the session open (grey: no; green: yes; the spinner: its turn runs),
 * and its menu starts or stops it.
 */
const client: ClientModule = {
  apply(ctx) {
    const codex = createHeldSessionsStore({
      list: () => ctx.server.call<HeldSessionList>("list"),
      start: (sessionId) =>
        ctx.server.call<HeldSessionList>("start", { sessionId }),
      stop: (sessionId) =>
        ctx.server.call<HeldSessionList>("stop", { sessionId }),
    });
    ctx.events.onPush<HeldSessionList>(HELD_SESSIONS_CHANGED, (list) =>
      codex.apply(list),
    );
    ctx.events.onResync(() => codex.refresh());
    // Pushes may not reach a hidden page; ask again when it is back.
    void ctx.effect(() => {
      if (typeof document === "undefined") return;
      const onVisible = () => {
        if (document.visibilityState === "visible") codex.refresh();
      };
      document.addEventListener("visibilitychange", onVisible);
      return () => document.removeEventListener("visibilitychange", onVisible);
    });

    const agents: AgentSessionControl = {
      async start(agentId, sessionId, cwd) {
        const result = (await ctx.services.call(AGENTS_SERVICE, "openSession", {
          agentId,
          sessionId,
          cwd,
        })) as AgentSessionResult;
        if ("needsSignIn" in result) throw new Error(result.error);
      },
      async stop(agentId, sessionId) {
        await ctx.services.call(AGENTS_SERVICE, "closeSession", {
          key: sessionKey(agentId, sessionId),
        });
      },
    };
    const reportError = (message: string) =>
      void ctx.notify.toast({ tone: "error", message });

    function StatusPiece({
      context: _context,
      slot: _slot,
      setDirty: _setDirty,
      ...props
    }: SlotProps<"session-list.status">) {
      return (
        <SessionStatusMark
          {...props}
          codex={codex}
          agents={agents}
          reportError={reportError}
        />
      );
    }

    ctx.slots.register(SESSION_STATUS_SLOT, {
      id: "process",
      title: "Session process",
      component: StatusPiece,
    });
  },
};

export default client;
