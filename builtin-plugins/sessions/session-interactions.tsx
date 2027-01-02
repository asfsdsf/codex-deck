import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  Copy,
  Folder,
  Mail,
  MailOpen,
  PencilLine,
  Pin,
  PinOff,
  Plus,
  Trash2,
} from "lucide-react";
import type { SessionRowMenuContext } from "../../plugin-sdk";
import { copyTextToClipboard } from "../../web/clipboard";
import {
  filterEntriesForHomeKind,
  useDeckContext,
  useMenuEntries,
  usePluginClients,
} from "../../web/plugin-host/react";
import { resolvePluginIcon } from "../../web/plugins/plugin-icon";
import {
  countGroupSessions,
  type SessionListGroup,
  type SessionRowState,
} from "../../web/session-list-model";
import type {
  SessionActions,
  SessionListItem,
  SessionRowExtension,
} from "./types";
import {
  FloatingPanel,
  MenuItem,
  MenuSeparator,
  type PopoverAnchor,
} from "./popover";

const HOVER_CARD_DELAY_MS = 700;
const HOVER_CARD_CLOSE_MS = 120;
const HOVER_CARD_WARM_MS = 400;

type MenuState =
  | {
      kind: "session";
      sessionId: string;
      anchor: PopoverAnchor;
      trigger: HTMLElement | null;
    }
  | {
      kind: "group";
      group: SessionListGroup<SessionListItem>;
      anchor: PopoverAnchor;
      trigger: HTMLElement | null;
    };

/** The identity used for hover, menus and rename belongs to the list. A list
 * spanning several homes can use a different key from the local session ID. */
export function useSessionInteractions() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setNow(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Hover card: opens after a dwell, then follows the pointer between rows.
  const [hoverCard, setHoverCard] = useState<{
    id: string;
    rect: DOMRect;
  } | null>(null);
  const hoverOpenTimerRef = useRef<number | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);
  const hoverWarmUntilRef = useRef(0);
  const hoverCardOpenRef = useRef(false);
  hoverCardOpenRef.current = hoverCard !== null;
  const clearHoverTimers = useCallback(() => {
    if (hoverOpenTimerRef.current !== null) {
      window.clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);
  const closeHoverCard = useCallback(() => {
    clearHoverTimers();
    if (hoverCardOpenRef.current)
      hoverWarmUntilRef.current = Date.now() + HOVER_CARD_WARM_MS;
    setHoverCard(null);
  }, [clearHoverTimers]);
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menu !== null;
  const renamingRef = useRef(false);
  renamingRef.current = renamingId !== null;
  const handleHoverStart = useCallback(
    (sessionId: string, element: HTMLElement) => {
      clearHoverTimers();
      if (
        menuOpenRef.current ||
        renamingRef.current ||
        !window.matchMedia("(hover: hover)").matches
      )
        return;
      const show = () => {
        if (
          element.isConnected &&
          !element.querySelector('[aria-haspopup="menu"][aria-expanded="true"]')
        )
          setHoverCard({
            id: sessionId,
            rect: element.getBoundingClientRect(),
          });
      };
      if (hoverCardOpenRef.current || Date.now() < hoverWarmUntilRef.current) {
        show();
      } else {
        hoverOpenTimerRef.current = window.setTimeout(
          show,
          HOVER_CARD_DELAY_MS,
        );
      }
    },
    [clearHoverTimers],
  );
  const handleHoverEnd = useCallback(() => {
    if (hoverOpenTimerRef.current !== null) {
      window.clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
    if (hoverCloseTimerRef.current !== null)
      window.clearTimeout(hoverCloseTimerRef.current);
    hoverCloseTimerRef.current = window.setTimeout(() => {
      hoverCloseTimerRef.current = null;
      closeHoverCard();
    }, HOVER_CARD_CLOSE_MS);
  }, [closeHoverCard]);
  useEffect(() => clearHoverTimers, [clearHoverTimers]);

  const openSessionMenu = useCallback(
    (sessionId: string, anchor: PopoverAnchor, trigger: HTMLElement | null) => {
      closeHoverCard();
      setMenu({ kind: "session", sessionId, anchor, trigger });
    },
    [closeHoverCard],
  );
  const openGroupMenu = useCallback(
    (
      group: SessionListGroup<SessionListItem>,
      anchor: PopoverAnchor,
      trigger: HTMLElement | null,
    ) => {
      closeHoverCard();
      setMenu({ kind: "group", group, anchor, trigger });
    },
    [closeHoverCard],
  );
  const closeMenu = useCallback(() => setMenu(null), []);

  const requestRename = useCallback(
    (sessionId: string) => {
      closeHoverCard();
      setRenamingId(sessionId);
    },
    [closeHoverCard],
  );
  const cancelRename = useCallback(() => setRenamingId(null), []);

  return {
    now,
    menu,
    openSessionMenu,
    openGroupMenu,
    closeMenu,
    renamingId,
    requestRename,
    cancelRename,
    hoverCard,
    closeHoverCard,
    handleHoverStart,
    handleHoverEnd,
  };
}

function copyWithFallback(text: string): void {
  // Also where the Clipboard API is missing (a page over plain HTTP).
  void copyTextToClipboard(text).catch(() => undefined);
}

interface SessionListMenuProps extends SessionActions {
  menu: MenuState;
  closeMenu(): void;
  row?: {
    session: SessionListItem;
    state: SessionRowState;
    pinned: boolean;
    selected: boolean;
    extensions: SessionRowExtension[];
  };
  statusOrigin?: SessionRowMenuContext["origin"];
  /** Mixed lists have their own pins. Plugins still see the source list's pin. */
  sourcePinned?: boolean;
  onPluginAction?: (action: Promise<void>) => void;
  /** A plugin registered in the active home must never act on a foreign ID. */
  includePlugins?: boolean;
  countLabel?: string;
  copyIdLabel?: string;
  deleteButtonLabel?: string;
  onRequestRename?: (key: string) => void;
  onProjectFilterChange?: (project: string) => void;
}

export function SessionListMenu({
  menu,
  row,
  closeMenu,
  includePlugins = true,
  statusOrigin,
  sourcePinned,
  onPluginAction,
  countLabel = "session",
  copyIdLabel = "Copy session ID",
  deleteButtonLabel = "Delete session",
  onTogglePin,
  onRequestRename,
  onToggleReadReceipt,
  onArchiveSession,
  onRequestDeleteSession,
  onCreateSessionInProject,
  onProjectFilterChange,
  onCopyText,
}: SessionListMenuProps) {
  const menuTriggerRef = useRef<HTMLElement | null>(menu.trigger);
  menuTriggerRef.current = menu.trigger;
  const copyText = onCopyText ?? copyWithFallback;
  const registry = includePlugins ? undefined : null;
  const deckContext = useDeckContext(registry);
  const pluginClients = usePluginClients(registry);
  const pluginSessionRowMenuEntries = useMenuEntries("session-row", registry);
  const pluginProjectGroupMenuEntries = useMenuEntries(
    "project-group",
    registry,
  );
  if (menu.kind === "group") {
    const project = menu.group.project;
    if (!project) return null;
    const groupMenuCtx = {
      project,
      label: menu.group.label,
      count: countGroupSessions(menu.group),
      noun: countLabel,
    };
    const pluginGroupItems = filterEntriesForHomeKind(
      pluginProjectGroupMenuEntries,
      pluginClients,
      deckContext?.homeKind,
    )
      .filter((entry) => !entry.when || entry.when(groupMenuCtx))
      .map((entry) => (
        <MenuItem
          key={`plugin-menu:${entry.key}`}
          icon={entry.icon ? resolvePluginIcon(entry.icon) : undefined}
          label={entry.label}
          danger={entry.danger}
          checked={
            entry.checked === undefined
              ? undefined
              : typeof entry.checked === "function"
                ? Boolean(entry.checked(groupMenuCtx))
                : entry.checked
          }
          onSelect={() => {
            closeMenu();
            void entry.run(groupMenuCtx);
          }}
        />
      ));
    return (
      <FloatingPanel
        anchor={menu.anchor}
        role="menu"
        label={`Project actions ${menu.group.label}`}
        triggerRef={menuTriggerRef}
        onClose={closeMenu}
        className="w-[224px]"
      >
        {onCreateSessionInProject ? (
          <MenuItem
            icon={Plus}
            label={`New ${countLabel} here`}
            onSelect={() => {
              closeMenu();
              onCreateSessionInProject(project);
            }}
          />
        ) : null}
        <MenuItem
          icon={Copy}
          label="Copy project path"
          onSelect={() => {
            closeMenu();
            copyText(project, "project path");
          }}
        />
        {onProjectFilterChange ? (
          <MenuItem
            icon={Folder}
            label="Show only this project"
            onSelect={() => {
              closeMenu();
              onProjectFilterChange(project);
            }}
          />
        ) : null}
        {pluginGroupItems.length ? <MenuSeparator /> : null}
        {pluginGroupItems}
      </FloatingPanel>
    );
  }
  if (!row) return null;
  const { session, pinned, selected, state } = row;
  const extensions = row.extensions.filter((extension) => extension.onToggle);
  const readToggle =
    onToggleReadReceipt && session.readReceipt ? session.readReceipt : null;
  const primaryItems = [
    onTogglePin ? (
      <MenuItem
        key="pin"
        icon={pinned ? PinOff : Pin}
        label={pinned ? "Unpin" : "Pin"}
        onSelect={() => {
          closeMenu();
          onTogglePin(session.id);
        }}
      />
    ) : null,
    onRequestRename ? (
      <MenuItem
        key="rename"
        icon={PencilLine}
        label="Rename"
        onSelect={() => {
          closeMenu();
          onRequestRename(menu.sessionId);
        }}
      />
    ) : null,
    readToggle ? (
      <MenuItem
        key="read"
        icon={readToggle === "read" ? Mail : MailOpen}
        label={readToggle === "read" ? "Mark as unread" : "Mark as read"}
        onSelect={() => {
          closeMenu();
          onToggleReadReceipt?.(session.id, readToggle === "read");
        }}
      />
    ) : null,
    ...extensions.map((extension) => (
      <MenuItem
        key={`extension:${extension.id}`}
        icon={extension.icon}
        label={extension.label}
        checked={extension.active}
        onSelect={() => {
          closeMenu();
          const action = extension.onToggle?.();
          if (action) onPluginAction?.(action);
        }}
      />
    )),
  ].filter(Boolean);
  const rowMenuCtx = {
    origin:
      statusOrigin ??
      (deckContext?.homeKind === "chat"
        ? { kind: "chat" as const, homeId: deckContext.homeId }
        : {
            kind: "other" as const,
            homeId: deckContext?.homeId ?? "main",
          }),
    sessionId: session.id,
    title: session.display,
    cwd: session.project ?? "",
    pinned: sourcePinned ?? pinned,
    selected,
    state: state.kind,
  };
  const pluginRowItems = filterEntriesForHomeKind(
    pluginSessionRowMenuEntries,
    pluginClients,
    statusOrigin && statusOrigin.kind !== "other"
      ? statusOrigin.kind
      : deckContext?.homeKind,
  )
    .filter((entry) => !entry.when || entry.when(rowMenuCtx))
    .map((entry) => (
      <MenuItem
        key={`plugin-menu:${entry.key}`}
        icon={entry.icon ? resolvePluginIcon(entry.icon) : undefined}
        label={entry.label}
        danger={entry.danger}
        checked={
          entry.checked === undefined
            ? undefined
            : typeof entry.checked === "function"
              ? Boolean(entry.checked(rowMenuCtx))
              : entry.checked
        }
        onSelect={() => {
          closeMenu();
          const action = entry.run(rowMenuCtx);
          onPluginAction?.(action);
        }}
      />
    ));
  const destructiveItems = [
    onArchiveSession ? (
      <MenuItem
        key="archive"
        icon={Archive}
        label="Archive"
        onSelect={() => {
          closeMenu();
          onArchiveSession(session.id);
        }}
      />
    ) : null,
    onRequestDeleteSession ? (
      <MenuItem
        key="delete"
        icon={Trash2}
        label={deleteButtonLabel}
        danger
        onSelect={() => {
          closeMenu();
          onRequestDeleteSession(session.id);
        }}
      />
    ) : null,
  ].filter(Boolean);
  return (
    <FloatingPanel
      anchor={menu.anchor}
      role="menu"
      label={`Actions for ${session.display}`}
      triggerRef={menuTriggerRef}
      onClose={closeMenu}
      className="w-[224px]"
    >
      {primaryItems}
      {primaryItems.length ? <MenuSeparator /> : null}
      <MenuItem
        icon={Copy}
        label={copyIdLabel}
        onSelect={() => {
          closeMenu();
          copyText(session.id, "ID");
        }}
      />
      {session.project ? (
        <MenuItem
          icon={Copy}
          label="Copy project path"
          onSelect={() => {
            closeMenu();
            copyText(session.project!, "project path");
          }}
        />
      ) : null}
      {onProjectFilterChange && session.project ? (
        <MenuItem
          icon={Folder}
          label="Show only this project"
          onSelect={() => {
            closeMenu();
            onProjectFilterChange(session.project!);
          }}
        />
      ) : null}
      {pluginRowItems.length ? <MenuSeparator /> : null}
      {pluginRowItems}
      {destructiveItems.length ? <MenuSeparator /> : null}
      {destructiveItems}
    </FloatingPanel>
  );
}
