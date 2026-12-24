import { lazy, Suspense } from "react";
import { FileDiff } from "lucide-react";
import type {
  ClientModule,
  DeckContext,
  IconProps,
  SlotProps,
} from "../../plugin-sdk";
import { shellPiece } from "../client-types";
import { createSelectionStore, createTurnChangesStore } from "./store";
import type { TurnChangesSummary } from "./types";

const TurnChangesCard = lazy(() => import("./turn-changes-card"));
const TurnChangesPane = lazy(() => import("./turn-changes-pane"));

const PANE_ID = "changes";

function ChangesIcon({ size, className }: IconProps) {
  return <FileDiff size={size ?? 16} className={className} />;
}

/**
 * Turn changes: after a turn ends, a card under its last message lists the
 * files it changed; a file (or "View changes") opens the turn's diff in the
 * right pane.
 */
const client: ClientModule = {
  apply(ctx) {
    const store = createTurnChangesStore(async (threadId, turnIds) => {
      const result = await ctx.server.call<{ turns: TurnChangesSummary[] }>(
        "turns",
        { threadId, turnIds },
      );
      return result.turns;
    });
    const selection = createSelectionStore();
    void ctx.effect(() => () => store.dispose());
    ctx.events.onResync(() => store.clear());

    const show = (
      threadId: string,
      turnId: string | null,
      path: string | null,
    ) => {
      selection.set({ threadId, turnId, path });
      ctx.navigate.pane("right", PANE_ID);
    };

    function TurnEndPiece({ threadId, turnId }: SlotProps<"session.turn-end">) {
      return (
        <Suspense fallback={null}>
          <TurnChangesCard
            threadId={threadId}
            turnId={turnId}
            store={store}
            onOpen={(turn, path) => show(threadId, turn, path)}
          />
        </Suspense>
      );
    }

    function ChangesPane(props: {
      context: DeckContext | null;
      active: boolean;
    }) {
      return (
        <TurnChangesPane
          context={props.context}
          active={props.active}
          call={(method, params) => ctx.server.call(method, params)}
          selection={selection}
        />
      );
    }

    ctx.slots.register("session.turn-end", {
      id: "changes",
      title: "Files changed in the turn",
      component: TurnEndPiece,
    });
    ctx.panes.register("right", {
      id: PANE_ID,
      title: "Changes",
      description: "Files changed by a turn",
      ai: {
        docPath: "/doc/plugins/codex-deck.turn-changes",
        preset:
          "Help review the files changed in a single conversation turn. Keep that turn separate from unrelated Git changes. Curl the live Changes documentation URL below if you need turn-changes plugin details or workspace diff APIs. Ask for its diff if unavailable. Highlight risks and focused verification steps.",
        suggestions: [
          "Review the changes in this turn",
          "How does this differ from Git?",
        ],
      },
      icon: ChangesIcon,
      order: 21,
      requiresSession: true,
      component: shellPiece(ChangesPane),
    });
    ctx.commands.register({
      id: "changes",
      title: "Turn changes",
      description: "Show the files the latest turn changed",
      requiresSession: true,
      run: ({ context }) => {
        if (context.threadId) show(context.threadId, null, null);
      },
    });
  },
};

export default client;
