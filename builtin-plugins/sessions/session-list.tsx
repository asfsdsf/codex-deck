import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { SessionListActivity } from "../../web/home-activity";
import { Folder, Search, X } from "lucide-react";
import type { SessionContentSearchResponse } from "@codex-deck/api";
import {
  SESSION_GROUP_INITIAL_LIMIT,
  SESSION_LIST_KINDS,
  SESSION_GROUP_SHOW_MORE_STEP,
  buildSessionListGroups,
  countGroupSessions,
  formatAbsoluteSessionTime,
  formatCompactRelativeTime,
  getDefaultSessionListViewOptions,
  getGroupVisibleCount,
  getSessionRowState,
  getSessionSortTime,
  matchesSessionListShow,
  persistCollapsedSessionGroups,
  persistSessionListViewOptions,
  readCollapsedSessionGroups,
  readSessionListViewOptions,
  type SessionListGroup,
  type SessionListKind,
  type SessionListShow,
  type SessionListViewOptions,
  type SessionPendingRequests,
  type SessionRowState,
} from "../../web/session-list-model";
import {
  SessionGroupHeader,
  SessionRow,
  ShowMoreRow,
  Spinner,
  type GroupAggregate,
} from "./session-row";
import { SessionHoverCard } from "./session-hover-card";
import { SessionListViewOptionsButton } from "./view-options";
import { useDeckContext, useSlotEntries } from "../../web/plugin-host/react";
import {
  SessionListMenu,
  useSessionInteractions,
} from "./session-interactions";
import { DeckSlot } from "../../web/plugin-host/slot";
import type {
  OpenSearchResult,
  SessionActions,
  SessionListItem,
  SessionRowExtension,
  SessionSearchTarget,
  SessionStatusOrigin,
} from "./types";

export type { SessionListItem, SessionRowExtension } from "./types";
export { NewSessionPopover } from "./new-session-popover";

/**
 * Under a row a deep search found: what plugins of the
 * `session-list.search-result` slot show (the Deep search built-in lists the
 * matching messages).
 */
const SearchResultSlot = memo(function SearchResultSlot({
  sessionId,
  query,
  includeAttached,
  open,
}: {
  sessionId: string;
  query: string;
  includeAttached: boolean;
  open: OpenSearchResult;
}) {
  const context = useDeckContext();
  const props = useMemo(
    () => ({
      sessionId,
      query,
      includeAttached,
      open: (target?: SessionSearchTarget) => open(sessionId, query, target),
    }),
    [sessionId, query, includeAttached, open],
  );
  if (!context) return null;
  return (
    <DeckSlot
      name="session-list.search-result"
      context={context}
      props={props}
    />
  );
});

const NO_EXTENSIONS: SessionRowExtension[] = [];

const SHOW_FILTER_LABELS: Record<Exclude<SessionListShow, "all">, string> = {
  unread: "Unread",
  running: "Running",
  waiting: "Waiting for you",
  draft: "Draft",
  failed: "Failed",
};

interface SessionListProps extends SessionActions {
  /**
   * Which list this is; it picks the stored view options, collapsed groups
   * and offered filters. Read once, so give each kind its own instance.
   */
  kind?: SessionListKind;
  sessions: SessionListItem[];
  selectedSession: string | null;
  onSelectSession: (sessionId: string) => void;
  onVisibleSessionIdsChange?: (ids: string[]) => void;
  loading?: boolean;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  emptyLabel?: string;
  noMatchLabel?: string;
  countLabel?: string;
  deleteButtonLabel?: string;
  copyIdLabel?: string;
  searchPlaceholder?: string;
  onOpenSearchResult?: OpenSearchResult;
  onDeepSearch?: (
    query: string,
    includeAttachedThreads: boolean,
    signal?: AbortSignal,
  ) => Promise<SessionContentSearchResponse>;
  /** Grouping, sorting, filters and pins; off keeps the given order. */
  enableViewOptions?: boolean;
  listActivity?: SessionListActivity;
  toolbarActions?: ReactNode;
  pinnedSessionIds?: readonly string[];
  onRenameSession?: (sessionId: string, name: string) => Promise<boolean>;
  pendingRequests?: Readonly<Record<string, SessionPendingRequests>>;
  getRowExtensions?: (sessionId: string) => SessionRowExtension[];
  /**
   * Whose sessions these are. While a plugin fills the `session-list.status`
   * slot, it draws each row's status mark (Session process: who holds it).
   */
  statusOrigin?: SessionStatusOrigin;
  projectOptions?: readonly string[];
  projectFilter?: string | null;
  onProjectFilterChange?: (project: string | null) => void;
}

type ListEntry =
  | {
      type: "header";
      key: string;
      group: SessionListGroup<SessionListItem>;
      collapsed: boolean;
      aggregate: GroupAggregate;
      count: number;
      depth: 0 | 1;
    }
  | {
      type: "row";
      key: string;
      session: SessionListItem;
      depth: 0 | 1;
    }
  | {
      type: "more";
      key: string;
      groupKey: string;
      remaining: number;
      canShowLess: boolean;
      depth: 0 | 1;
    };

function matchesQuery(session: SessionListItem, query: string): boolean {
  return [
    session.display,
    session.projectName,
    session.project,
    session.worktreeParent,
    session.id,
    session.organizationLabel,
    session.workflowRoleLabel,
  ].some((value) => value?.toLowerCase().includes(query));
}

const SessionList = memo(function SessionList(props: SessionListProps) {
  const {
    kind = "session",
    sessions,
    selectedSession,
    onSelectSession,
    onRequestDeleteSession,
    onToggleReadReceipt,
    onVisibleSessionIdsChange,
    loading,
    searchInputRef,
    emptyLabel = "No sessions found",
    noMatchLabel = "No sessions match",
    countLabel = "session",
    deleteButtonLabel = "Delete session",
    copyIdLabel = "Copy session ID",
    searchPlaceholder = "Search...",
    onOpenSearchResult,
    onDeepSearch,
    enableViewOptions = false,
    listActivity,
    toolbarActions,
    pinnedSessionIds,
    onTogglePin,
    onRenameSession,
    onArchiveSession,
    onCreateSessionInProject,
    pendingRequests,
    getRowExtensions,
    statusOrigin,
    projectOptions,
    projectFilter,
    onProjectFilterChange,
    onCopyText,
  } = props;

  const [search, setSearch] = useState("");
  const [deepSearchResult, setDeepSearchResult] = useState<{
    query: string;
    sessionIds: Set<string>;
    command: SessionContentSearchResponse["command"];
  } | null>(null);
  const [deepSearchLoading, setDeepSearchLoading] = useState(false);
  const [deepSearchError, setDeepSearchError] = useState<string | null>(null);
  const searchAbort = useRef<AbortController | null>(null);

  const spec = SESSION_LIST_KINDS[kind];
  const [storedViewOptions, setStoredViewOptions] =
    useState<SessionListViewOptions>(() =>
      readSessionListViewOptions(undefined, kind),
    );
  const activityRequest = listActivity?.request;
  const viewOptions: SessionListViewOptions = enableViewOptions
    ? activityRequest
      ? { ...storedViewOptions, show: activityRequest.show }
      : storedViewOptions
    : {
        ...getDefaultSessionListViewOptions(kind),
        groupBy: "none",
        density: storedViewOptions.density,
      };
  const updateViewOptions = useCallback(
    (next: SessionListViewOptions) => {
      if (activityRequest) {
        if (next.show === activityRequest.show)
          next = { ...next, show: storedViewOptions.show };
        else listActivity?.clear();
      }
      setStoredViewOptions(next);
      persistSessionListViewOptions(next, undefined, kind);
    },
    [kind, activityRequest, listActivity, storedViewOptions.show],
  );

  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(
    () => new Set(readCollapsedSessionGroups(undefined, kind)),
  );
  const [groupLimits, setGroupLimits] = useState<Record<string, number>>({});
  const {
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
  } = useSessionInteractions();
  const parentRef = useRef<HTMLDivElement>(null);

  const query = search.trim().toLowerCase();
  const searching = query.length > 0;
  const includeAttached =
    enableViewOptions && (viewOptions.includeSideChats || !!activityRequest);
  const hasAttached = useMemo(
    () => sessions.some((session) => session.origin?.attached),
    [sessions],
  );

  useEffect(() => {
    setDeepSearchResult(null);
    setDeepSearchError(null);
    setDeepSearchLoading(false);
    return () => searchAbort.current?.abort();
  }, [includeAttached]);

  const handleSearchChange = (value: string) => {
    searchAbort.current?.abort();
    setSearch(value);
    setDeepSearchResult(null);
    setDeepSearchError(null);
    setDeepSearchLoading(false);
  };

  // A home-wide shortcut must reveal results hidden by the previous search,
  // selected project, collapsed groups or side-chat preference.
  useEffect(() => {
    if (!activityRequest) return;
    handleSearchChange("");
    if (projectFilter) onProjectFilterChange?.(null);
    if (parentRef.current) parentRef.current.scrollTop = 0;
  }, [activityRequest]);

  const handleDeepSearch = async () => {
    const trimmed = search.trim();
    if (!trimmed || !onDeepSearch || deepSearchLoading) return;
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    setDeepSearchLoading(true);
    setDeepSearchError(null);
    try {
      const result = await onDeepSearch(
        trimmed,
        includeAttached,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setDeepSearchResult({
        query: trimmed,
        sessionIds: new Set(result.sessionIds),
        command: result.command,
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      setDeepSearchResult(null);
      setDeepSearchError(
        error instanceof Error ? error.message : "Deep search failed.",
      );
    } finally {
      if (!controller.signal.aborted) {
        setDeepSearchLoading(false);
      }
    }
  };

  const pinnedSet = useMemo(
    () => new Set(enableViewOptions ? (pinnedSessionIds ?? []) : []),
    [enableViewOptions, pinnedSessionIds],
  );

  const activityIds = useMemo(() => {
    const summary = listActivity?.summary;
    return (
      summary && {
        running: new Set(summary.running),
        waiting: new Set(summary.waiting),
      }
    );
  }, [listActivity?.summary]);
  // The callers already have the row. Resolve live activity without building
  // a second index of every session whenever the summary changes.
  const stateOf = useCallback(
    (session: SessionListItem): SessionRowState => {
      if (session.rowState) return session.rowState;
      const state = getSessionRowState(
        session.status,
        pendingRequests?.[session.id],
      );
      if (state.kind === "waiting") return state;
      if (activityIds?.waiting.has(session.id))
        return { kind: "waiting", label: "Answer", title: "Waiting for you" };
      if (activityIds?.running.has(session.id))
        return getSessionRowState("running", undefined);
      return state;
    },
    [pendingRequests, activityIds],
  );

  const listedSessions = useMemo(
    () =>
      includeAttached || !hasAttached
        ? sessions
        : sessions.filter((session) => !session.origin?.attached),
    [hasAttached, includeAttached, sessions],
  );
  const visibleSessions = useMemo(() => {
    const matchingIds = activityRequest && activityIds?.[activityRequest.show];
    if (!matchingIds && !searching && viewOptions.show === "all")
      return listedSessions;
    const deepMatches =
      onDeepSearch && deepSearchResult?.query === search.trim()
        ? deepSearchResult.sessionIds
        : null;
    return listedSessions.filter(
      (session) =>
        (!searching ||
          (deepMatches
            ? deepMatches.has(session.id)
            : matchesQuery(session, query))) &&
        (matchingIds
          ? matchingIds.has(session.id)
          : matchesSessionListShow(stateOf(session), viewOptions.show)),
    );
  }, [
    deepSearchResult,
    activityRequest,
    activityIds,
    listedSessions,
    onDeepSearch,
    query,
    search,
    searching,
    stateOf,
    viewOptions.show,
  ]);

  const groups = useMemo((): SessionListGroup<SessionListItem>[] => {
    if (!enableViewOptions) {
      return visibleSessions.length
        ? [
            {
              key: "all",
              kind: "all",
              label: "",
              time: 0,
              sessions: visibleSessions,
            },
          ]
        : [];
    }
    return buildSessionListGroups(visibleSessions, {
      groupBy: searching || activityRequest ? "none" : viewOptions.groupBy,
      sortBy: viewOptions.sortBy,
      pinnedIds: searching || activityRequest ? undefined : pinnedSet,
      now,
    });
  }, [
    enableViewOptions,
    now,
    pinnedSet,
    activityRequest,
    searching,
    viewOptions.groupBy,
    viewOptions.sortBy,
    visibleSessions,
  ]);

  const entries = useMemo((): ListEntry[] => {
    const list: ListEntry[] = [];
    const limitGroups =
      enableViewOptions && !searching && viewOptions.show === "all";

    const collectAggregate = (
      group: SessionListGroup<SessionListItem>,
      aggregate: GroupAggregate,
    ) => {
      for (const session of group.sessions) {
        const state = stateOf(session).kind;
        if (state === "running") aggregate.running += 1;
        else if (state === "waiting") aggregate.waiting += 1;
        else if (state === "unread") aggregate.unread += 1;
        else if (state === "failed") aggregate.failed += 1;
      }
      if (group.children) {
        for (const child of group.children) {
          collectAggregate(child, aggregate);
        }
      }
    };

    const appendGroup = (
      group: SessionListGroup<SessionListItem>,
      depth: 0 | 1,
    ) => {
      const collapsed = Boolean(group.label) && collapsedGroups.has(group.key);
      if (group.label) {
        const aggregate: GroupAggregate = {
          running: 0,
          waiting: 0,
          unread: 0,
          failed: 0,
        };
        collectAggregate(group, aggregate);
        list.push({
          type: "header",
          key: `header:${group.key}`,
          group,
          collapsed,
          aggregate,
          count: countGroupSessions(group),
          depth,
        });
      }
      if (collapsed) return;

      let visibleCount = group.sessions.length;
      const limit = groupLimits[group.key] ?? SESSION_GROUP_INITIAL_LIMIT;
      if (limitGroups && group.kind === "project" && group.sessions.length) {
        visibleCount = getGroupVisibleCount(
          group.sessions,
          limit,
          (session) =>
            session.id === selectedSession || stateOf(session).kind !== "idle",
        );
        const selectedIndex = selectedSession
          ? group.sessions.findIndex(
              (session) => session.id === selectedSession,
            )
          : -1;
        visibleCount = Math.max(visibleCount, selectedIndex + 1);
      }
      for (const session of group.sessions.slice(0, visibleCount)) {
        list.push({ type: "row", key: `row:${session.id}`, session, depth });
      }
      const remaining = group.sessions.length - visibleCount;
      const canShowLess =
        group.sessions.length > 0 && limit > SESSION_GROUP_INITIAL_LIMIT;
      if (
        limitGroups &&
        group.kind === "project" &&
        (remaining > 0 || canShowLess)
      ) {
        list.push({
          type: "more",
          key: `more:${group.key}`,
          groupKey: group.key,
          remaining,
          canShowLess,
          depth,
        });
      }
      if (group.children) {
        for (const child of group.children) {
          appendGroup(child, 1);
        }
      }
    };

    for (const group of groups) {
      appendGroup(group, 0);
    }
    return list;
  }, [
    collapsedGroups,
    enableViewOptions,
    groupLimits,
    groups,
    searching,
    selectedSession,
    stateOf,
    viewOptions.show,
  ]);

  const compact = viewOptions.density === "compact";
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => {
      const entry = entries[index];
      if (entry?.type === "header")
        return entry.depth > 0 ? 30 : index === 0 ? 28 : 36;
      if (entry?.type === "more") return 28;
      return compact ? 34 : 58;
    },
    getItemKey: (index) => entries[index]?.key ?? index,
    overscan: 10,
    measureElement: (element) => element.getBoundingClientRect().height,
  });
  const virtualItems = virtualizer.getVirtualItems();

  const visibleSessionIds = onVisibleSessionIdsChange
    ? virtualItems
        .map(({ index }) => {
          const entry = entries[index];
          return entry?.type === "row" ? entry.session.id : null;
        })
        .filter((id): id is string => Boolean(id))
        .sort()
        .join("\n")
    : "";
  const deepQuery = onOpenSearchResult ? (deepSearchResult?.query ?? "") : "";
  const selectResult = useCallback(
    (id: string) => {
      if (deepQuery && onOpenSearchResult) onOpenSearchResult(id, deepQuery);
      else onSelectSession(id);
    },
    [deepQuery, onOpenSearchResult, onSelectSession],
  );
  useEffect(() => {
    onVisibleSessionIdsChange?.(
      visibleSessionIds ? visibleSessionIds.split("\n") : [],
    );
  }, [onVisibleSessionIdsChange, visibleSessionIds]);

  // Bring a newly selected session into view, also when it was selected
  // elsewhere (a new session, a notification, a workflow shortcut).
  const pendingRevealRef = useRef<string | null>(selectedSession);
  useEffect(() => {
    pendingRevealRef.current = selectedSession;
  }, [selectedSession]);
  useEffect(() => {
    const target = pendingRevealRef.current;
    if (!target) return;
    const index = entries.findIndex(
      (entry) => entry.type === "row" && entry.session.id === target,
    );
    if (index < 0) return;
    pendingRevealRef.current = null;
    virtualizer.scrollToIndex(index, { align: "auto" });
  }, [entries, selectedSession, virtualizer]);

  const toggleGroup = useCallback(
    (key: string) => {
      setCollapsedGroups((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        persistCollapsedSessionGroups([...next], undefined, kind);
        return next;
      });
      setGroupLimits((current) => {
        if (!(key in current)) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
    },
    [kind],
  );

  const submitRename = useCallback(
    (sessionId: string, name: string) => {
      cancelRename();
      void onRenameSession?.(sessionId, name);
    },
    [onRenameSession, cancelRename],
  );
  const statusPieces = useSlotEntries("session-list.status");
  const rowStatusOrigin =
    statusOrigin && statusPieces.length > 0 ? statusOrigin : undefined;

  const extensionsFor = useCallback(
    (sessionId: string) => getRowExtensions?.(sessionId) ?? NO_EXTENSIONS,
    [getRowExtensions],
  );

  const showProjectOnRows =
    !enableViewOptions ||
    searching ||
    !!activityRequest ||
    viewOptions.groupBy !== "project";
  const hasRowMenu = true;
  const filtersActive =
    viewOptions.show !== "all" || Boolean(projectFilter) || searching;
  const restoreShow =
    activityRequest && activityRequest.show !== storedViewOptions.show;

  const menuSession =
    menu?.kind === "session"
      ? sessions.find((session) => session.id === menu.sessionId)
      : undefined;
  const hoveredSession = hoverCard
    ? sessions.find((item) => item.id === hoverCard.id)
    : undefined;
  const total = listedSessions.length;
  const shown = visibleSessions.length;
  const plural = (count: number) => (count === 1 ? "" : "s");

  return (
    <div className="session-list-surface @container flex h-full flex-col overflow-hidden bg-zinc-950">
      <div className="space-y-1.5 px-2 pb-1.5">
        <div className="flex min-w-0 items-center gap-1">
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-zinc-800/40 px-2 text-zinc-500 transition-colors focus-within:bg-zinc-800/70 hover:bg-zinc-800/60 pointer-coarse:h-9">
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(event) => handleSearchChange(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  onDeepSearch
                ) {
                  event.preventDefault();
                  void handleDeepSearch();
                }
                if (event.key === "Escape" && search) {
                  event.preventDefault();
                  handleSearchChange("");
                }
              }}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder.replace(/\.+$/, "")}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-zinc-200 placeholder-zinc-500 focus:outline-none pointer-coarse:text-base"
            />
            {search ? (
              <button
                type="button"
                onClick={() => handleSearchChange("")}
                className="inline-flex shrink-0 text-zinc-500 transition-colors hover:text-zinc-300"
                aria-label="Clear search"
                title="Clear search"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : null}
            {search.trim() && onDeepSearch ? (
              <button
                type="button"
                onClick={() => void handleDeepSearch()}
                disabled={deepSearchLoading}
                className="inline-flex h-5 shrink-0 items-center gap-1 rounded bg-zinc-800 px-1.5 text-[11px] font-medium text-zinc-200 transition-colors hover:bg-zinc-700 disabled:cursor-wait disabled:opacity-60"
                aria-label="Deep search all session content"
                title="Search all session history files"
              >
                {deepSearchLoading ? <Spinner className="h-3 w-3" /> : null}
                Deep
              </button>
            ) : null}
          </div>
          {enableViewOptions ? (
            <SessionListViewOptionsButton
              options={viewOptions}
              onChange={updateViewOptions}
              projectOptions={projectOptions}
              projectFilter={projectFilter}
              onProjectFilterChange={onProjectFilterChange}
              showSideChatOption={
                !activityRequest &&
                spec.sideChats &&
                (hasAttached || viewOptions.includeSideChats)
              }
              kind={kind}
            />
          ) : null}
          {toolbarActions}
        </div>
        {enableViewOptions && (projectFilter || viewOptions.show !== "all") ? (
          <div className="flex flex-wrap gap-1">
            {projectFilter && onProjectFilterChange ? (
              <button
                type="button"
                onClick={() => onProjectFilterChange(null)}
                title={`Showing ${projectFilter}. Click to show all projects.`}
                className="inline-flex h-6 max-w-full items-center gap-1 rounded-full border border-zinc-700 pr-1.5 pl-2 text-[11px] text-zinc-300 transition-colors hover:border-zinc-500 hover:text-zinc-100"
              >
                <Folder
                  className="h-3 w-3 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span className="truncate">
                  {projectFilter
                    .split(/[\\/]+/)
                    .filter(Boolean)
                    .at(-1) ?? projectFilter}
                </span>
                <X
                  className="h-3 w-3 shrink-0"
                  aria-label="Clear project filter"
                />
              </button>
            ) : null}
            {viewOptions.show !== "all" ? (
              <button
                type="button"
                onClick={() =>
                  restoreShow
                    ? listActivity?.clear()
                    : updateViewOptions({ ...viewOptions, show: "all" })
                }
                className="inline-flex h-6 items-center gap-1 rounded-full border border-zinc-700 pr-1.5 pl-2 text-[11px] text-zinc-300 transition-colors hover:border-zinc-500 hover:text-zinc-100"
              >
                {SHOW_FILTER_LABELS[viewOptions.show]}
                <X
                  className="h-3 w-3 shrink-0"
                  aria-label={
                    restoreShow && storedViewOptions.show !== "all"
                      ? `Restore ${SHOW_FILTER_LABELS[storedViewOptions.show]} filter`
                      : `Show all ${countLabel}s`
                  }
                />
              </button>
            ) : null}
          </div>
        ) : null}
        {onDeepSearch && deepSearchError ? (
          <p className="px-0.5 text-[10px] text-red-400" role="alert">
            {deepSearchError}
          </p>
        ) : onDeepSearch && deepSearchResult ? (
          <p className="px-0.5 text-[10px] text-zinc-500" aria-live="polite">
            {shown} deep search match{shown === 1 ? "" : "es"} via{" "}
            {deepSearchResult.command}
          </p>
        ) : null}
      </div>

      <div
        ref={parentRef}
        className="flex-1 overflow-y-auto"
        onScroll={closeHoverCard}
      >
        {loading ? (
          <div className="flex items-center justify-center py-8 text-zinc-600">
            <Spinner className="h-5 w-5" />
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center text-xs text-zinc-600">
            <p>
              {filtersActive && sessions.length ? noMatchLabel : emptyLabel}
            </p>
            {enableViewOptions && filtersActive && sessions.length ? (
              <button
                type="button"
                onClick={() => {
                  handleSearchChange("");
                  if (viewOptions.show !== "all")
                    updateViewOptions({ ...viewOptions, show: "all" });
                  onProjectFilterChange?.(null);
                }}
                className="rounded px-2 py-1 text-zinc-400 underline-offset-2 hover:text-zinc-200 hover:underline"
              >
                Clear search and filters
              </button>
            ) : null}
          </div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualItems.map((virtualItem) => {
              const entry = entries[virtualItem.index];
              if (!entry) return null;
              const isNested = entry.depth > 0;
              const itemPadding =
                entry.type === "row"
                  ? "py-px"
                  : entry.type === "header"
                    ? isNested
                      ? "pt-0.5"
                      : virtualItem.index > 0
                        ? "pt-2"
                        : ""
                    : "";
              const content =
                entry.type === "header" ? (
                  <SessionGroupHeader
                    group={entry.group}
                    collapsed={entry.collapsed}
                    count={entry.count}
                    aggregate={entry.aggregate}
                    noun={countLabel}
                    timeLabel={formatCompactRelativeTime(entry.group.time, now)}
                    timeTitle={`${viewOptions.sortBy === "created" ? `Newest ${countLabel} created` : "Last activity"}: ${formatAbsoluteSessionTime(entry.group.time)}`}
                    onToggle={toggleGroup}
                    onCreateSession={onCreateSessionInProject}
                    onOpenMenu={openGroupMenu}
                  />
                ) : entry.type === "more" ? (
                  <ShowMoreRow
                    remaining={entry.remaining}
                    canShowLess={entry.canShowLess}
                    onShowMore={() =>
                      setGroupLimits((current) => ({
                        ...current,
                        [entry.groupKey]:
                          (current[entry.groupKey] ??
                            SESSION_GROUP_INITIAL_LIMIT) +
                          SESSION_GROUP_SHOW_MORE_STEP,
                      }))
                    }
                    onShowLess={() =>
                      setGroupLimits((current) => {
                        const next = { ...current };
                        delete next[entry.groupKey];
                        return next;
                      })
                    }
                  />
                ) : (
                  <>
                    <SessionRow
                      kind={kind}
                      session={entry.session}
                      state={stateOf(entry.session)}
                      selected={selectedSession === entry.session.id}
                      density={viewOptions.density}
                      showProject={showProjectOnRows}
                      timeLabel={formatCompactRelativeTime(
                        getSessionSortTime(entry.session, viewOptions.sortBy),
                        now,
                      )}
                      timeTitle={`${viewOptions.sortBy === "created" ? "Created" : "Last activity"}: ${formatAbsoluteSessionTime(getSessionSortTime(entry.session, viewOptions.sortBy))}`}
                      pinned={pinnedSet.has(entry.session.id)}
                      extensions={extensionsFor(entry.session.id)}
                      renaming={renamingId === entry.session.id}
                      menuOpen={
                        menu?.kind === "session" &&
                        menu.sessionId === entry.session.id
                      }
                      hasMenu={hasRowMenu}
                      noun={countLabel}
                      statusOrigin={rowStatusOrigin}
                      onSelect={selectResult}
                      onOpenMenu={openSessionMenu}
                      onRequestRename={
                        onRenameSession ? requestRename : undefined
                      }
                      onSubmitRename={submitRename}
                      onCancelRename={cancelRename}
                      onHoverStart={handleHoverStart}
                      onHoverEnd={handleHoverEnd}
                    />
                    {deepQuery && onOpenSearchResult && (
                      <SearchResultSlot
                        sessionId={entry.session.id}
                        query={deepQuery}
                        includeAttached={includeAttached}
                        open={onOpenSearchResult}
                      />
                    )}
                  </>
                );
              return (
                <div
                  key={entry.key}
                  data-index={virtualItem.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                  className={isNested ? "px-2" : `px-2 ${itemPadding}`}
                >
                  {isNested ? (
                    <div
                      data-worktree-nested
                      className={`ml-2.5 border-l border-[var(--app-border-composer)] pl-1.5 ${itemPadding}`}
                    >
                      {content}
                    </div>
                  ) : (
                    content
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="px-3 py-1.5">
        <div className="text-center text-[10px] text-zinc-600 tabular-nums">
          {shown === total
            ? `${total} ${countLabel}${plural(total)}`
            : `${shown} of ${total} ${countLabel}${plural(total)}`}
        </div>
      </div>
      {menu && (
        <SessionListMenu
          menu={menu}
          closeMenu={closeMenu}
          row={
            menuSession && {
              session: menuSession,
              state: stateOf(menuSession),
              extensions: extensionsFor(menuSession.id),
              pinned: pinnedSet.has(menuSession.id),
              selected: menuSession.id === selectedSession,
            }
          }
          statusOrigin={statusOrigin}
          countLabel={countLabel}
          copyIdLabel={copyIdLabel}
          deleteButtonLabel={deleteButtonLabel}
          onTogglePin={enableViewOptions ? onTogglePin : undefined}
          onRequestRename={onRenameSession ? requestRename : undefined}
          onToggleReadReceipt={onToggleReadReceipt}
          onRequestDeleteSession={onRequestDeleteSession}
          onArchiveSession={onArchiveSession}
          onCreateSessionInProject={onCreateSessionInProject}
          onProjectFilterChange={
            enableViewOptions || menu.kind === "group"
              ? onProjectFilterChange
              : undefined
          }
          onCopyText={onCopyText}
        />
      )}
      {hoveredSession && hoverCard ? (
        <SessionHoverCard
          session={hoveredSession}
          state={stateOf(hoveredSession)}
          anchor={hoverCard.rect}
          pinned={pinnedSet.has(hoveredSession.id)}
          extensions={extensionsFor(hoveredSession.id)}
          now={now}
          showActivityTime={spec.sortBy.includes("activity")}
        />
      ) : null}
    </div>
  );
});

export default SessionList;
