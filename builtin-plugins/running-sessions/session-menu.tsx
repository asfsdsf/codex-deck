import {
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import type { ThreadReadStatesSnapshot } from "@codex-deck/api";
import { apiCodexHomeId } from "../../web/codex-home-scope";
import {
  getThreadReadStates,
  updateThreadReadState,
} from "../../web/codex-organization-api";
import { buildDeckPluginSessionRowExtensions } from "../../web/components/deck-plugin-contributions";
import { usePinnedListIds } from "../../web/hooks/use-pinned-list-ids";
import {
  createPluginHost,
  errorMessage,
  PluginRegistryProvider,
  usePluginClients,
  usePluginRegistry,
  useSessionToggles,
  type PluginClientRegistry,
} from "../../web/plugin-host";
import { getSessionRowState } from "../../web/session-list-model";
import {
  getSessionStatus,
  readTrackedSessionStatuses,
} from "../../web/session-status";
import {
  EMPTY_READ_STATES,
  getReadReceipt,
  resolveSessionReadStatus,
} from "../../web/thread-read-state";
import { markAgentUnreviewed } from "../agents/read-state";
import { SessionListMenu } from "../sessions/session-interactions";
import type { ListRow } from "./group-model";
import { RunningSessionsContext } from "./sessions";

/** Even when two origins share Main's API, plugin callbacks can check the
 * current origin via ctx.context or ctx.app.state. Give a different origin
 * its own package clients without binding transports or starting streams. */
function useMenuPlugins(item: ListRow) {
  const page = usePluginRegistry();
  const openPluginView = useContext(RunningSessionsContext)?.openPluginView;
  const { home } = item.row;
  const homeId = apiCodexHomeId(home.id);
  const homeKind = item.origin?.kind ?? "chat";
  const sameOrigin = item.local && page?.homeId === homeId;
  const [other, setOther] = useState<PluginClientRegistry | null>(null);
  const running = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (!page || sameOrigin || !home.available || page.safeMode) return;
    const { theme, mobile, connection } = page.context.getSnapshot();
    const registry = createPluginHost({
      homeId,
      connection,
      context: { origin: home.id, homeKind, theme, mobile },
      toasts: page.toasts,
    });
    registry.setAppState({
      ...registry.baseAppState.getSnapshot(),
      homeKind,
      origin: home.id,
      homes: page.appState.getSnapshot().homes,
    });
    const navigate = page.navigator();
    // A menu action may open a private view after an async service call.
    // Keep the host until both the action and any such view have finished.
    let showingView = false;
    const disposeIfUnused = async () => {
      if (running.current) await running.current;
      if (!showingView) await registry.dispose();
    };
    const scope = {
      registry,
      release() {
        showingView = false;
        void disposeIfUnused();
      },
    };
    registry.setNavigator({
      ...navigate,
      session: (id, options) =>
        navigate.session(id, { homeId: home.id, ...options }),
      view(key, args) {
        if (!openPluginView) return;
        showingView = true;
        openPluginView({ key, args, scope });
      },
    });
    setOther(registry);
    void registry.refresh().catch((error) => {
      page.toasts.push({ tone: "error", message: errorMessage(error) });
    });
    return () => void disposeIfUnused();
  }, [
    page,
    sameOrigin,
    homeId,
    homeKind,
    home.id,
    home.available,
    openPluginView,
  ]);
  const registry = !home.available ? null : sameOrigin ? page : other;
  const toggles = useSessionToggles(registry);
  const clients = usePluginClients(registry);
  const extensions = item.local
    ? item.extensions
    : homeKind === "chat"
      ? []
      : buildDeckPluginSessionRowExtensions(
          toggles.filter((entry) =>
            clients.some(
              (p) => p.id === entry.pluginId && p.serves.includes(homeKind),
            ),
          ),
          item.row.threadId,
        );
  return {
    registry,
    extensions,
    onPluginAction: (action: Promise<void>) => {
      running.current = action;
    },
  };
}

function useOtherHomeReceipt(item: ListRow) {
  const page = usePluginRegistry();
  const { home, id } = item.row;
  const enabled = !item.local && !home.kind && home.available;
  const [snapshot, setSnapshot] = useState<ThreadReadStatesSnapshot>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void getThreadReadStates(home.id).then(
      (next) => {
        if (active) setSnapshot(next);
      },
      () => {
        if (active) setSnapshot(EMPTY_READ_STATES);
      },
    );
    return () => {
      active = false;
    };
  }, [enabled, home.id]);
  if (!enabled) return null;
  if (!snapshot) return undefined;
  const readReceipt = getReadReceipt(snapshot, id);
  if (!readReceipt) return null;
  const revision = snapshot.states[id].revision;
  return {
    readReceipt,
    onToggleReadReceipt: (_: string, unread: boolean) => {
      void updateThreadReadState(
        id,
        unread ? "unread" : "read",
        revision,
        home.id,
      ).then(
        ({ status }) => {
          if (status === "conflict")
            page?.toasts.push({
              message: "Read state changed in another Codex client.",
            });
          if (status === "unavailable")
            page?.toasts.push({
              message: "Shared read state is unavailable on this Codex server.",
            });
        },
        (error) =>
          page?.toasts.push({ tone: "error", message: errorMessage(error) }),
      );
    },
  };
}

export function RunningSessionMenu({
  item,
  ...props
}: { item: ListRow } & Pick<
  ComponentProps<typeof SessionListMenu>,
  | "menu"
  | "closeMenu"
  | "onTogglePin"
  | "onRequestRename"
  | "onProjectFilterChange"
  | "onCopyText"
>) {
  const { row, origin, actions } = item;
  const [sourcePins] = usePinnedListIds(item.kind, row.home.id);
  const { registry, extensions, onPluginAction } = useMenuPlugins(item);
  const receipt = useOtherHomeReceipt(item);
  const session = receipt
    ? { ...item.session, readReceipt: receipt.readReceipt }
    : item.session;
  // Only idle Codex rows depend on the receipt for plugin predicates. Keep
  // active and waiting turns ahead of unread, as the source session list does.
  const idleCodex = !item.local && !row.home.kind && item.state.kind === "idle";
  const [tracked] = useState(() =>
    idleCodex
      ? getSessionStatus(
          readTrackedSessionStatuses(undefined, row.home.id),
          row.id,
        )
      : "completed",
  );
  const state = idleCodex
    ? getSessionRowState(
        resolveSessionReadStatus(tracked, session.readReceipt ?? null),
        undefined,
      )
    : item.state;
  return (
    <PluginRegistryProvider registry={registry}>
      <SessionListMenu
        {...props}
        row={{ ...item, session, state, extensions }}
        includePlugins={!idleCodex || receipt !== undefined}
        statusOrigin={
          origin ?? { kind: "chat", homeId: apiCodexHomeId(row.home.id) }
        }
        sourcePinned={sourcePins.includes(row.id)}
        onPluginAction={onPluginAction}
        onToggleReadReceipt={
          origin?.kind === "agent" && row.home.available
            ? (_, unread) =>
                markAgentUnreviewed(origin.agentId, [row.threadId], unread)
            : (receipt?.onToggleReadReceipt ?? actions?.onToggleReadReceipt)
        }
        onArchiveSession={actions?.onArchiveSession}
        onRequestDeleteSession={actions?.onRequestDeleteSession}
      />
    </PluginRegistryProvider>
  );
}
