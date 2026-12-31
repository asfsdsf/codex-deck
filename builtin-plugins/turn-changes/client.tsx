import { lazy, Suspense, useState } from "react";
import { FileDiff } from "lucide-react";
import type {
  ClientModule,
  DeckContext,
  IconProps,
  SlotProps,
} from "../../plugin-sdk";
import { useConversationHome } from "../../web/components/conversation-canvas";
import { createPluginApi } from "../../web/deck-plugins-api";
import { shellPiece } from "../client-types";
import { createSelectionStore, createTurnChangesStore } from "./store";
import { TURN_CHANGES_PLUGIN_ID, type TurnChangesSummary } from "./types";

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
    // A floating conversation can belong to a different Codex runtime.
    // Batch its summaries by home and never reuse another home's cached turns.
    const sources = new Map<string, ReturnType<typeof changesForHome>>();
    function changesForHome(homeId: string) {
      const api =
        homeId === ctx.context.get().homeId ? null : createPluginApi(homeId);
      function call<T>(method: string, params: unknown) {
        return api
          ? api.callService<T>(TURN_CHANGES_PLUGIN_ID, method, params, {
              pluginId: TURN_CHANGES_PLUGIN_ID,
            })
          : ctx.server.call<T>(method, params);
      }
      const store = createTurnChangesStore(async (threadId, turnIds) => {
        const result = await call<{ turns: TurnChangesSummary[] }>("turns", {
          threadId,
          turnIds,
        });
        return result.turns;
      });
      return { call, store };
    }
    function source(homeId: string) {
      let value = sources.get(homeId);
      if (!value) {
        value = changesForHome(homeId);
        sources.set(homeId, value);
      }
      return value;
    }
    const selection = createSelectionStore();
    void ctx.effect(() => () => {
      for (const { store } of sources.values()) store.dispose();
      sources.clear();
    });
    ctx.events.onResync(() => {
      for (const { store } of sources.values()) store.clear();
    });

    const show = (
      threadId: string,
      turnId: string | null,
      path: string | null,
    ) => {
      selection.set({ threadId, turnId, path });
      ctx.navigate.pane("right", PANE_ID);
    };

    function TurnEndPiece({
      context,
      threadId,
      turnId,
    }: SlotProps<"session.turn-end">) {
      const embedded = useConversationHome();
      const { call, store } = source(context.homeId);
      const [preview, setPreview] = useState<typeof selection | null>(null);
      return (
        <>
          <Suspense fallback={null}>
            <TurnChangesCard
              threadId={threadId}
              turnId={turnId}
              store={store}
              onOpen={(turn, path) => {
                if (!embedded) return show(threadId, turn, path);
                // The right pane belongs to the conversation behind the assistant.
                const next = preview ?? createSelectionStore();
                next.set({ threadId, turnId: turn, path });
                setPreview(next);
              }}
            />
          </Suspense>
          {preview && (
            <section
              className="right-pane-theme mt-2 flex h-[42cqh] min-h-40 flex-col overflow-hidden rounded-xl border border-[var(--deck-border)]"
              aria-label="Turn changes"
            >
              <button
                type="button"
                className="self-end rounded px-3 py-2 text-xs hover:bg-[var(--right-pane-hover)]"
                onClick={() => setPreview(null)}
              >
                Close changes
              </button>
              <Suspense fallback={null}>
                <TurnChangesPane
                  context={context}
                  active
                  call={call}
                  selection={preview}
                />
              </Suspense>
            </section>
          )}
        </>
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
