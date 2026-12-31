import { ThemeToggleButton as ThemeButton } from "../shell-parts";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Ellipsis,
  FolderOpen,
  Maximize,
  Minimize,
  Moon,
  Search,
  Sun,
  Type,
  X,
} from "lucide-react";
import type { Session } from "@codex-deck/api";
import { AiButton } from "../ai/ai-button";
import type { SessionSearchStatus } from "./session-view";
import type { ResolvedTheme } from "../theme";
import { getPathBaseName } from "../path-utils";
import { formatTime } from "../utils";
import {
  usePageFullscreen,
  type PageFullscreen,
} from "../hooks/use-page-fullscreen";
import {
  filterEntriesForHomeKind,
  useDeckContext,
  useMenuEntries,
  usePluginClients,
} from "../plugin-host/react";
import { DeckSlot } from "../plugin-host/slot";
import { PluginIcon } from "../plugins/plugin-icon";

export interface SessionHeaderProps {
  session: Session;
  copied: boolean;
  isMobilePhone: boolean;
  railCollapsedByDefault: boolean;
  conversationSearchOpen: boolean;
  resolvedTheme: ResolvedTheme;
  onCopySessionId: (sessionId: string) => void;
  onCopyProjectPath?: (projectPath: string) => void;
  onToggleConversationSearch: () => void;
  onToggleRailCollapsedByDefault: () => void;
  onToggleTheme: () => void;
}

interface ThemeToggleButtonProps {
  resolvedTheme: ResolvedTheme;
  onToggleTheme: () => void;
}

interface SessionSearchBarProps {
  query: string;
  status: SessionSearchStatus;
  inputRef: RefObject<HTMLInputElement | null>;
  onChangeQuery: (value: string) => void;
  onClose: () => void;
  onNavigate: (direction: "previous" | "next") => void;
}

export function ThemeToggleButton(props: ThemeToggleButtonProps) {
  const { resolvedTheme, onToggleTheme } = props;
  const switchingTo = resolvedTheme === "dark" ? "light" : "dark";

  return (
    <button
      type="button"
      onClick={onToggleTheme}
      className="group relative h-8 w-8 shrink-0 rounded-lg text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
      title={`Switch to ${switchingTo} theme`}
      aria-label={`Switch to ${switchingTo} theme`}
    >
      <span className="relative mx-auto block h-4 w-4">
        <Sun
          className={`absolute inset-0 h-4 w-4 transition-all duration-200 ${
            resolvedTheme === "dark"
              ? "scale-100 rotate-0 opacity-100"
              : "scale-75 -rotate-90 opacity-0"
          }`}
        />
        <Moon
          className={`absolute inset-0 h-4 w-4 transition-all duration-200 ${
            resolvedTheme === "light"
              ? "scale-100 rotate-0 opacity-100"
              : "scale-75 rotate-90 opacity-0"
          }`}
        />
      </span>
    </button>
  );
}

function FullscreenButton({ fullscreen }: { fullscreen: PageFullscreen }) {
  const label = fullscreen.active ? "Exit full screen" : "Enter full screen";
  return (
    <button
      type="button"
      onClick={fullscreen.toggle}
      className="h-8 w-8 shrink-0 rounded-lg text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
      title={label}
      aria-label={label}
    >
      {fullscreen.active ? (
        <Minimize className="mx-auto h-4 w-4" />
      ) : (
        <Maximize className="mx-auto h-4 w-4" />
      )}
    </button>
  );
}

/** Puts the whole page in full screen; hidden where the browser can't. */
export function FullscreenToggleButton() {
  const fullscreen = usePageFullscreen();
  return fullscreen.supported ? (
    <FullscreenButton fullscreen={fullscreen} />
  ) : null;
}

export function SessionSearchBar(props: SessionSearchBarProps) {
  const { query, status, inputRef, onChangeQuery, onClose, onNavigate } = props;
  const hasMatches = status.totalMatches > 0;
  const hasQuery = query.trim().length > 0;
  const activeLabel =
    hasMatches && status.activeMatchIndex !== null
      ? `${status.activeMatchIndex + 1}/${status.totalMatches}`
      : hasQuery
        ? `0/${status.totalMatches}`
        : "0/0";

  return (
    <div className="rounded-xl border border-zinc-700/60 bg-zinc-950/45 px-3 py-2 shadow-lg shadow-black/20 backdrop-blur-md">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-zinc-700/60 bg-zinc-900/20 px-3 py-2">
          <Search className="h-4 w-4 shrink-0 text-zinc-400" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => onChangeQuery(event.target.value)}
            onKeyDown={(event) => {
              // Enter or Escape that confirms or cancels an IME composition
              // belongs to the IME, not to the search.
              if (event.nativeEvent.isComposing) {
                return;
              }

              if (event.key === "Enter") {
                event.preventDefault();
                onNavigate(event.shiftKey ? "previous" : "next");
                return;
              }

              if (event.key === "Escape") {
                event.preventDefault();
                inputRef.current?.blur();
                onClose();
              }
            }}
            placeholder="Search this conversation view"
            className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 outline-none placeholder:text-zinc-500"
            aria-label="Search conversation"
          />
          <span className="shrink-0 text-[11px] font-mono text-zinc-400">
            {activeLabel}
          </span>
        </div>

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => onNavigate("previous")}
            disabled={!hasMatches}
            className="h-9 w-9 shrink-0 rounded-lg border border-zinc-700/60 bg-zinc-900/30 text-zinc-300 transition-colors hover:bg-zinc-800/55 disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Previous search result"
            title="Previous search result"
          >
            <ChevronUp className="mx-auto h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate("next")}
            disabled={!hasMatches}
            className="h-9 w-9 shrink-0 rounded-lg border border-zinc-700/60 bg-zinc-900/30 text-zinc-300 transition-colors hover:bg-zinc-800/55 disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Next search result"
            title="Next search result"
          >
            <ChevronDown className="mx-auto h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-9 w-9 shrink-0 rounded-lg border border-zinc-700/60 bg-zinc-900/30 text-zinc-300 transition-colors hover:bg-zinc-800/55"
            aria-label="Close search"
            title="Close search"
          >
            <X className="mx-auto h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

// The title keeps at least this much room before the header folds its
// secondary buttons into the "More" menu.
const HEADER_MIN_TITLE_WIDTH = 96;
const HEADER_MENU_WIDTH = 240;

/**
 * Whether the header's spread-out layout (measured off-screen in `measure`)
 * is wider than the room the header has. Neither width depends on which
 * layout is showing, so the answer cannot flip back and forth.
 */
function useHeaderCrowded(
  rootRef: RefObject<HTMLDivElement | null>,
  measureRef: RefObject<HTMLDivElement | null>,
): boolean {
  const [crowded, setCrowded] = useState(false);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const measure = measureRef.current;
    if (!root || !measure) {
      return;
    }
    const update = () => {
      const next = measure.offsetWidth > root.clientWidth + 0.5;
      setCrowded((current) => (current === next ? current : next));
    };
    update();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(update);
    observer.observe(root);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [rootRef, measureRef]);
  return crowded;
}

interface HeaderMenuItem {
  key: string;
  label: string;
  detail?: string;
  icon: ReactNode;
  checked?: boolean;
  danger?: boolean;
  onSelect: () => void;
}

function HeaderOverflowMenu(props: {
  title: string;
  subtitle: string | null;
  copied: boolean;
  items: HeaderMenuItem[];
}) {
  const { title, subtitle, copied, items } = props;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();
  const [position, setPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);

  useEffect(() => {
    if (!position) {
      return;
    }
    menuRef.current
      ?.querySelector<HTMLButtonElement>('[role^="menuitem"]')
      ?.focus();
    const close = () => setPosition(null);
    const dismiss = (event: PointerEvent | FocusEvent) => {
      const target = event.target as Node | null;
      if (
        !menuRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        close();
      }
    };
    window.addEventListener("resize", close);
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      window.removeEventListener("resize", close);
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [position]);

  const open = position !== null;
  const toggle = () => {
    if (open) {
      setPosition(null);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    const width = Math.min(HEADER_MENU_WIDTH, window.innerWidth - 8);
    setPosition({
      left: Math.max(
        4,
        Math.min(rect.right - width, window.innerWidth - width - 4),
      ),
      top: rect.bottom + 4,
    });
  };
  const select = (item: HeaderMenuItem) => {
    setPosition(null);
    triggerRef.current?.focus();
    item.onSelect();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
          open
            ? "bg-zinc-800 text-zinc-100"
            : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
        }`}
        title="More"
        aria-label="More conversation actions"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
      >
        {copied ? (
          <Check className="h-4 w-4 text-green-500" />
        ) : (
          <Ellipsis className="h-4 w-4" />
        )}
      </button>
      {position &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label="Conversation actions"
            className="fixed z-[90] max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-xl border border-zinc-700/70 bg-zinc-900 p-1.5 shadow-xl"
            style={{
              zIndex: triggerRef.current?.closest(".deck-ai-window")
                ? 160
                : undefined,
              left: position.left,
              top: position.top,
              width: Math.min(HEADER_MENU_WIDTH, window.innerWidth - 8),
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setPosition(null);
                triggerRef.current?.focus();
                return;
              }
              if (
                !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
              ) {
                return;
              }
              event.preventDefault();
              const buttons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  '[role^="menuitem"]',
                ),
              );
              const index = buttons.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? buttons.length - 1
                    : (index +
                        (event.key === "ArrowDown" ? 1 : -1) +
                        buttons.length) %
                      buttons.length;
              buttons[next]?.focus();
            }}
          >
            <div className="border-b border-zinc-800 px-2.5 pb-2 pt-1">
              <div className="line-clamp-2 break-words text-xs font-medium text-zinc-100">
                {title}
              </div>
              {subtitle ? (
                <div className="mt-0.5 truncate text-[11px] text-zinc-500">
                  {subtitle}
                </div>
              ) : null}
            </div>
            <div className="pt-1">
              {items.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role={
                    item.checked === undefined ? "menuitem" : "menuitemcheckbox"
                  }
                  aria-checked={item.checked}
                  onClick={() => select(item)}
                  className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors focus:outline-none ${
                    item.danger
                      ? "text-red-400 hover:bg-red-500/10 focus:bg-red-500/10"
                      : "text-zinc-200 hover:bg-zinc-800 focus:bg-zinc-800"
                  }`}
                >
                  <span
                    className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center ${
                      item.danger ? "text-red-400" : "text-zinc-400"
                    }`}
                  >
                    {item.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{item.label}</span>
                    {item.detail ? (
                      <span className="block truncate text-[11px] text-zinc-500">
                        {item.detail}
                      </span>
                    ) : null}
                  </span>
                  {item.checked ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                  ) : null}
                </button>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export function ConversationSearchButton({
  conversationSearchOpen,
  onToggleConversationSearch,
}: Pick<
  SessionHeaderProps,
  "conversationSearchOpen" | "onToggleConversationSearch"
>) {
  return (
    <button
      type="button"
      onClick={onToggleConversationSearch}
      className={`h-8 w-8 shrink-0 rounded-lg transition-colors cursor-pointer ${
        conversationSearchOpen
          ? "bg-zinc-800 text-zinc-100 hover:bg-zinc-700/80"
          : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
      }`}
      title={
        conversationSearchOpen
          ? "Hide conversation search"
          : "Search this conversation"
      }
      aria-label={
        conversationSearchOpen
          ? "Hide conversation search"
          : "Search this conversation"
      }
    >
      <Search className="mx-auto h-3.5 w-3.5" />
    </button>
  );
}

export type ConversationActions = Omit<
  SessionHeaderProps,
  | "session"
  | "isMobilePhone"
  | "conversationSearchOpen"
  | "onToggleConversationSearch"
>;

export function ConversationMenu({
  session,
  subtitle,
  fullscreen,
  copied,
  railCollapsedByDefault,
  resolvedTheme,
  onCopySessionId,
  onCopyProjectPath,
  onToggleRailCollapsedByDefault,
  onToggleTheme,
}: ConversationActions & {
  session: Pick<Session, "id" | "display" | "project"> & {
    projectName?: string;
  };
  subtitle: string | null;
  fullscreen: PageFullscreen;
}) {
  const deckContext = useDeckContext();
  const pluginClients = usePluginClients();
  const pluginHeaderMenuEntries = useMenuEntries("conversation-header");
  const headerMenuCtx = useMemo(
    () => ({
      session: {
        id: session.id,
        display: session.display,
        project: session.project,
        ...(session.projectName ? { projectName: session.projectName } : {}),
      },
      railCollapsedByDefault,
      resolvedTheme,
    }),
    [
      session.id,
      session.display,
      session.project,
      session.projectName,
      railCollapsedByDefault,
      resolvedTheme,
    ],
  );
  const pluginMenuItems = useMemo<HeaderMenuItem[]>(() => {
    const served = filterEntriesForHomeKind(
      pluginHeaderMenuEntries,
      pluginClients,
      deckContext?.homeKind,
    );
    return served
      .filter((entry) => !entry.when || entry.when(headerMenuCtx))
      .map((entry) => ({
        key: `plugin:${entry.key}`,
        label: entry.label,
        ...(entry.detail ? { detail: entry.detail } : {}),
        icon: <PluginIcon icon={entry.icon} size={14} />,
        ...(entry.checked === undefined
          ? {}
          : {
              checked:
                typeof entry.checked === "function"
                  ? Boolean(entry.checked(headerMenuCtx))
                  : entry.checked,
            }),
        ...(entry.danger ? { danger: true } : {}),
        onSelect: () => {
          void entry.run(headerMenuCtx);
        },
      }));
  }, [
    pluginHeaderMenuEntries,
    pluginClients,
    deckContext?.homeKind,
    headerMenuCtx,
  ]);
  const switchingThemeTo = resolvedTheme === "dark" ? "light" : "dark";
  const menuItems: HeaderMenuItem[] = [
    {
      key: "rail-mode",
      label: "Text mode",
      detail: "Collapse rails into text",
      icon: <Type className="h-3.5 w-3.5" />,
      checked: railCollapsedByDefault,
      onSelect: onToggleRailCollapsedByDefault,
    },
    {
      key: "theme",
      label: `Switch to ${switchingThemeTo} theme`,
      icon:
        resolvedTheme === "dark" ? (
          <Sun className="h-3.5 w-3.5" />
        ) : (
          <Moon className="h-3.5 w-3.5" />
        ),
      onSelect: onToggleTheme,
    },
  ];
  if (session.id) {
    menuItems.push({
      key: "copy-id",
      label: "Copy session ID",
      icon: <Copy className="h-3.5 w-3.5" />,
      onSelect: () => onCopySessionId(session.id),
    });
  }
  if (session.project && onCopyProjectPath) {
    menuItems.push({
      key: "copy-project",
      label: "Copy project path",
      detail: session.project,
      icon: <FolderOpen className="h-3.5 w-3.5" />,
      onSelect: () => onCopyProjectPath(session.project),
    });
  }
  if (fullscreen.supported) {
    menuItems.push({
      key: "full-screen",
      label: "Full screen",
      icon: <Maximize className="h-3.5 w-3.5" />,
      checked: fullscreen.active,
      onSelect: fullscreen.toggle,
    });
  }
  if (pluginMenuItems.length > 0) {
    menuItems.push(...pluginMenuItems);
  }

  return (
    <HeaderOverflowMenu
      title={session.display}
      subtitle={subtitle}
      copied={copied}
      items={menuItems}
    />
  );
}

/** The floating assistant and narrow workspace expose the same controls. */
export function CompactConversationActions(
  props: Parameters<typeof ConversationMenu>[0] &
    Pick<
      SessionHeaderProps,
      "conversationSearchOpen" | "onToggleConversationSearch"
    >,
) {
  return (
    <>
      <ConversationSearchButton {...props} />
      <ConversationMenu {...props} />
    </>
  );
}

export function SessionHeader(props: SessionHeaderProps) {
  const {
    session,
    copied,
    isMobilePhone,
    railCollapsedByDefault,
    conversationSearchOpen,
    resolvedTheme,
    onCopySessionId,
    onCopyProjectPath,
    onToggleConversationSearch,
    onToggleRailCollapsedByDefault,
    onToggleTheme,
  } = props;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const crowded = useHeaderCrowded(rootRef, measureRef);
  const fullscreen = usePageFullscreen();
  const deckContext = useDeckContext();
  const pluginClients = usePluginClients();
  const pluginHeaderMenuEntries = useMenuEntries("conversation-header");
  const hasPluginHeaderMenu = useMemo(() => {
    const served = filterEntriesForHomeKind(
      pluginHeaderMenuEntries,
      pluginClients,
      deckContext?.homeKind,
    );
    if (served.length === 0) return false;
    const menuCtx = {
      session: {
        id: session.id,
        display: session.display,
        project: session.project,
        ...(session.projectName ? { projectName: session.projectName } : {}),
      },
      railCollapsedByDefault,
      resolvedTheme,
    };
    return served.some((entry) => !entry.when || entry.when(menuCtx));
  }, [
    pluginHeaderMenuEntries,
    pluginClients,
    deckContext?.homeKind,
    session.id,
    session.display,
    session.project,
    session.projectName,
    railCollapsedByDefault,
    resolvedTheme,
  ]);
  const headerSlotProps = useMemo(
    () => ({
      session: {
        id: session.id,
        display: session.display,
        project: session.project,
        ...(session.projectName ? { projectName: session.projectName } : {}),
      },
      crowded,
    }),
    [
      session.id,
      session.display,
      session.project,
      session.projectName,
      crowded,
    ],
  );

  const projectLabel = session.project
    ? session.projectName || getPathBaseName(session.project)
    : session.projectName;
  const timeLabel = session.timestamp ? formatTime(session.timestamp) : null;
  const railModeLabel = railCollapsedByDefault ? "Text Mode" : "Block Mode";

  const railModeButtonClassName = `h-7 shrink-0 rounded-lg px-2.5 text-[11px] font-medium transition-colors ${
    railCollapsedByDefault
      ? "bg-zinc-800 text-zinc-100 hover:bg-zinc-700/80"
      : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
  }`;
  const projectChipClassName =
    "inline-flex h-6 min-w-0 shrink items-center gap-1 rounded-md bg-zinc-800/60 px-2 text-left text-[11px] text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200";
  const copyIdButtonClassName =
    "flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100 cursor-pointer shrink-0";
  const copyIdContent = copied ? (
    <>
      <Check className="w-3.5 h-3.5 text-green-500" />
      {!isMobilePhone && <span className="text-green-500">Copied!</span>}
    </>
  ) : (
    <>
      <Copy className="w-3.5 h-3.5" />
      {!isMobilePhone && <span>Copy ID</span>}
    </>
  );

  const searchButton = (
    <ConversationSearchButton
      conversationSearchOpen={conversationSearchOpen}
      onToggleConversationSearch={onToggleConversationSearch}
    />
  );
  const assistant = (
    <AiButton
      id="conversation"
      title="Conversation"
      docPath="/doc/conversation"
      preset="Help the user understand the source conversation and plan next steps. This is a separate session. Only use history they shared and ask for context if needed. Curl the live conversation documentation URL below if you need Codex Deck conversation APIs, workspace tools, or extension hooks."
      suggestions={["Summarize the recent work", "What should I do next?"]}
    />
  );
  return (
    <div
      ref={rootRef}
      data-ai-surface=""
      className="relative flex min-w-0 flex-1 items-center gap-3"
    >
      {/* The spread-out layout at its narrowest comfortable width, measured
          to decide whether the header has room for it. */}
      <div
        aria-hidden="true"
        className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden"
      >
        <div
          ref={measureRef}
          inert
          className="flex w-max items-center gap-2 whitespace-nowrap"
        >
          <span className={railModeButtonClassName}>{railModeLabel}</span>
          <span
            className="truncate text-[14px] font-medium"
            style={{ maxWidth: HEADER_MIN_TITLE_WIDTH }}
          >
            {session.display}
          </span>
          {session.project ? (
            <span className={`${projectChipClassName} max-w-[8rem]`}>
              <span className="min-w-0 truncate">{projectLabel}</span>
              <Copy className="h-3 w-3 shrink-0" />
            </span>
          ) : projectLabel ? (
            <span className="text-xs">{projectLabel}</span>
          ) : null}
          {timeLabel ? <span className="text-xs">{timeLabel}</span> : null}
          <span className="ml-1 h-8 w-8 shrink-0" />
          <span className="w-7 shrink-0" />
          <span className="h-8 w-8 shrink-0" />
          {session.id ? (
            <span className={copyIdButtonClassName}>{copyIdContent}</span>
          ) : null}
          {fullscreen.supported ? <span className="h-8 w-8 shrink-0" /> : null}
        </div>
      </div>

      {crowded ? (
        <>
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-zinc-100">
            {session.display}
          </span>
          <DeckSlot
            name="conversation.header.leading"
            props={headerSlotProps}
            className="contents"
          />
          <div className="flex shrink-0 items-center gap-1">
            <DeckSlot
              name="conversation.header.actions"
              props={headerSlotProps}
              className="contents"
            />
            {assistant}
            <CompactConversationActions
              {...props}
              fullscreen={fullscreen}
              subtitle={
                [projectLabel, timeLabel].filter(Boolean).join(" · ") || null
              }
            />
          </div>
        </>
      ) : (
        <>
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            <button
              type="button"
              onClick={onToggleRailCollapsedByDefault}
              className={railModeButtonClassName}
              title={
                railCollapsedByDefault
                  ? "Switch all rails to block mode"
                  : "Switch all rails to collapsed text mode"
              }
            >
              {railModeLabel}
            </button>
            <span className="min-w-0 truncate text-[14px] font-medium text-zinc-100 max-w-md">
              {session.display}
            </span>
            {session.project ? (
              <button
                type="button"
                onClick={() => onCopyProjectPath?.(session.project)}
                className={`${projectChipClassName} max-w-[14rem]`}
                title={`Copy project path: ${session.project}`}
                aria-label="Copy project path"
              >
                <span className="min-w-0 truncate">{projectLabel}</span>
                <Copy aria-hidden="true" className="h-3 w-3 shrink-0" />
              </button>
            ) : (
              <span className="text-xs text-zinc-600 shrink-0">
                {session.projectName}
              </span>
            )}
            <span className="text-xs text-zinc-600 shrink-0">{timeLabel}</span>
            <DeckSlot
              name="conversation.header.leading"
              props={headerSlotProps}
              className="contents"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <DeckSlot
              name="conversation.header.actions"
              props={headerSlotProps}
              className="contents"
            />
            {assistant}
            {searchButton}
            <ThemeButton
              resolvedTheme={resolvedTheme}
              onToggleTheme={onToggleTheme}
            />
            {session.id && (
              <button
                onClick={() => onCopySessionId(session.id)}
                className={copyIdButtonClassName}
                title="Copy session ID to clipboard"
                aria-label={copied ? "Copied!" : "Copy ID"}
              >
                {copyIdContent}
              </button>
            )}
            {fullscreen.supported && (
              <FullscreenButton fullscreen={fullscreen} />
            )}
            {hasPluginHeaderMenu && (
              <ConversationMenu
                {...props}
                fullscreen={fullscreen}
                subtitle={
                  [projectLabel, timeLabel].filter(Boolean).join(" · ") || null
                }
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
