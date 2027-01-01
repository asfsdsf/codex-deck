import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  CalendarDays,
  ChevronRight,
  Ellipsis,
  FileDiff,
  Folder,
  GitFork,
  MessagesSquare,
  Pin,
  Plus,
  ScanSearch,
} from "lucide-react";
import type {
  SessionListDensity,
  SessionListGroup,
  SessionListKind,
  SessionRowState,
} from "../../web/session-list-model";
import { DraftMark } from "../drafts/drafts";
import { useDeckContext, useSlotEntries } from "../../web/plugin-host/react";
import { DeckSlot } from "../../web/plugin-host/slot";
import { anchorBelow, type PopoverAnchor } from "./popover";
import type {
  SessionListItem,
  SessionRowExtension,
  SessionStatusOrigin,
} from "./types";

export function Spinner({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg
      className={`${className} animate-spin`}
      fill="none"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="9"
        stroke="currentColor"
        strokeWidth="3"
      />
      <path
        className="opacity-90"
        d="M12 3a9 9 0 018.5 6"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="3"
      />
    </svg>
  );
}

export function getRowStateLabel(state: SessionRowState): string | null {
  switch (state.kind) {
    case "waiting":
      return state.title;
    case "running":
      return "Running";
    case "unread":
      return "Unread";
    case "failed":
      return "Failed";
    case "draft":
      return "Draft";
    case "idle":
      return null;
  }
}

/** The dot or ring for a state that is not running, sized `h-2 w-2`. */
export function StateDot({ state }: { state: SessionRowState }) {
  switch (state.kind) {
    case "unread":
      return (
        <span className="h-2 w-2 rounded-full bg-cyan-400" aria-hidden="true" />
      );
    case "failed":
      return (
        <span className="h-2 w-2 rounded-full bg-red-400" aria-hidden="true" />
      );
    case "draft":
      return (
        <span
          className="h-2 w-2 rounded-full border border-zinc-500"
          aria-hidden="true"
        />
      );
    case "waiting":
      return (
        <span
          className="h-2 w-2 rounded-full bg-amber-400"
          aria-hidden="true"
        />
      );
    default:
      return null;
  }
}

/**
 * Status mark for active rows; idle rows show nothing or a plugin mark. A
 * running session shows nothing here: its spinner belongs to the plugin of
 * the `session-list.status` slot (Session process). Workflows keep theirs.
 */
function StatusSlot({
  state,
  leading,
  showRunning,
}: {
  state: SessionRowState;
  leading?: SessionRowExtension;
  showRunning: boolean;
}) {
  const label =
    state.kind === "running" && !showRunning ? null : getRowStateLabel(state);
  return (
    <span
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
      role={label ? "img" : undefined}
      aria-label={label ?? undefined}
      title={label ?? undefined}
    >
      {state.kind === "running" ? (
        showRunning ? (
          <Spinner className="h-3 w-3 text-cyan-400" />
        ) : null
      ) : state.kind === "waiting" ? (
        <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400/60 motion-reduce:animate-none" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-amber-400" />
        </span>
      ) : state.kind !== "idle" ? (
        <StateDot state={state} />
      ) : leading ? (
        <span title={leading.label} className="inline-flex text-cyan-400/80">
          <leading.icon
            className="h-3.5 w-3.5"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </span>
      ) : null}
    </span>
  );
}

/**
 * Where the `session-list.status` pieces sit: over the row's status position
 * but outside its button, so they can be buttons themselves. The box is
 * centred on that position and wider on touch screens.
 */
const ROW_STATUS_BOX = {
  compact:
    "absolute top-0 left-1.5 flex h-8 w-5 items-center justify-center pointer-coarse:left-0.5 pointer-coarse:h-10 pointer-coarse:w-7",
  comfortable:
    "absolute top-1.5 left-1.5 flex h-[18px] w-5 items-center justify-center pointer-coarse:top-0 pointer-coarse:left-0.5 pointer-coarse:h-[30px] pointer-coarse:w-7",
} satisfies Record<SessionListDensity, string>;

const RowStatusSlot = memo(function RowStatusSlot({
  origin,
  sessionId,
  cwd,
  held,
  state,
  density,
}: {
  origin: SessionStatusOrigin;
  sessionId: string;
  cwd: string;
  held: boolean | undefined;
  state: SessionRowState;
  density: SessionListDensity;
}) {
  const context = useDeckContext();
  const kind =
    state.kind === "running" ||
    state.kind === "waiting" ||
    state.kind === "unread"
      ? state.kind
      : "idle";
  const stateLabel = getRowStateLabel(state);
  const props = useMemo(
    () => ({
      origin,
      sessionId,
      cwd,
      state: kind,
      stateLabel,
      ...(held === undefined ? {} : { held }),
    }),
    [origin, sessionId, cwd, kind, stateLabel, held],
  );
  if (!context) return null;
  return (
    <span className={ROW_STATUS_BOX[density]}>
      <DeckSlot name="session-list.status" context={context} props={props} />
    </span>
  );
});

const SESSION_TYPE_META = {
  "diff-guide": { icon: FileDiff, title: "Diff guide session" },
  review: { icon: ScanSearch, title: "Review session" },
  side: { icon: MessagesSquare, title: "Side session" },
} as const;

function SessionTypeIcon({ type }: { type: SessionListItem["sessionType"] }) {
  if (!type) return null;
  const meta = SESSION_TYPE_META[type];
  return (
    <span
      role="img"
      aria-label={meta.title}
      title={meta.title}
      className="inline-flex shrink-0 text-zinc-500"
    >
      <meta.icon
        className="h-3.5 w-3.5"
        strokeWidth={1.75}
        aria-hidden="true"
      />
    </span>
  );
}

function RoleChip({ label, title }: { label: string; title?: string }) {
  return (
    <span
      className="shrink-0 rounded border border-zinc-700 px-1 text-[10px] leading-4 font-medium text-zinc-400"
      title={title}
    >
      {label}
    </span>
  );
}

/** Plugin switches shown beside the time ("leading" ones too when a plugin draws the status). */
function trailingExtensions(
  extensions: SessionRowExtension[],
  includeLeading: boolean,
): SessionRowExtension[] {
  return extensions.filter(
    (extension) =>
      extension.active &&
      (extension.indicator === "trailing" ||
        (includeLeading && extension.indicator === "leading")),
  );
}

function TrailingMarks({
  pinned,
  extensions,
  unread = false,
}: {
  pinned: boolean;
  extensions: SessionRowExtension[];
  /** A finished turn not yet read, when the status position is a plugin's. */
  unread?: boolean;
}) {
  const trailing = extensions;
  if (!pinned && !trailing.length && !unread) return null;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {unread ? (
        <span
          role="img"
          aria-label="Unread"
          title="Unread"
          className="inline-flex h-3.5 w-3.5 items-center justify-center"
        >
          <span className="h-2 w-2 rounded-full bg-cyan-400" />
        </span>
      ) : null}
      {trailing.map((extension) => (
        <span
          key={extension.id}
          role="img"
          aria-label={`${extension.label} on`}
          title={`${extension.label} on`}
          className="inline-flex text-cyan-400/80"
        >
          <extension.icon
            className="h-3.5 w-3.5"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </span>
      ))}
      {pinned ? (
        <span
          role="img"
          aria-label="Pinned"
          title="Pinned"
          className="inline-flex text-zinc-500"
        >
          <Pin className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
        </span>
      ) : null}
    </span>
  );
}

function TimeOrWaiting({
  state,
  timeLabel,
  timeTitle,
}: {
  state: SessionRowState;
  timeLabel: string;
  timeTitle: string;
}) {
  return state.kind === "waiting" ? (
    <span
      className="shrink-0 rounded px-1 text-[11px] leading-4 font-medium text-amber-400"
      title={state.title}
    >
      {state.label}
    </span>
  ) : (
    <span
      className="shrink-0 text-[11px] text-zinc-500 tabular-nums"
      title={timeTitle}
    >
      {timeLabel}
    </span>
  );
}

function RenameInput({
  initialValue,
  onSubmit,
  onCancel,
}: {
  initialValue: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);
  const finish = (submit: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    const next = value.trim();
    if (submit && next && next !== initialValue.trim()) onSubmit(next);
    else onCancel();
  };
  return (
    <input
      ref={inputRef}
      value={value}
      aria-label="Session name"
      maxLength={200}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      }}
      className="h-6 min-w-0 flex-1 rounded border border-cyan-500/60 bg-zinc-900 px-1.5 text-[13px] text-zinc-100 outline-none pointer-coarse:text-base"
    />
  );
}

export interface SessionRowProps {
  kind?: SessionListKind;
  session: SessionListItem;
  state: SessionRowState;
  selected: boolean;
  density: SessionListDensity;
  showProject: boolean;
  timeLabel: string;
  timeTitle: string;
  pinned: boolean;
  extensions: SessionRowExtension[];
  renaming: boolean;
  menuOpen: boolean;
  hasMenu: boolean;
  /** What a row is, for labels: "session", "terminal" or "workflow". */
  noun?: string;
  /** Set when plugins of the `session-list.status` slot draw the status mark. */
  statusOrigin?: SessionStatusOrigin;
  /** A multi-home list can supply a mark bound to the row's own process. */
  statusControl?: ReactNode;
  /** Decorations registered for the current home cannot target other homes. */
  foreignHome?: boolean;
  disabled?: boolean;
  onSelect: (sessionId: string) => void;
  onOpenMenu: (
    sessionId: string,
    anchor: PopoverAnchor,
    trigger: HTMLElement | null,
  ) => void;
  onRequestRename?: (sessionId: string) => void;
  onSubmitRename: (sessionId: string, name: string) => void;
  onCancelRename: () => void;
  onHoverStart: (sessionId: string, element: HTMLElement) => void;
  onHoverEnd: () => void;
}

export const SessionRow = memo(function SessionRow({
  kind = "session",
  session,
  state,
  selected,
  density,
  showProject,
  timeLabel,
  timeTitle,
  pinned,
  extensions,
  renaming,
  menuOpen,
  hasMenu,
  noun = "session",
  statusOrigin,
  statusControl,
  foreignHome,
  disabled,
  onSelect,
  onOpenMenu,
  onRequestRename,
  onSubmitRename,
  onCancelRename,
  onHoverStart,
  onHoverEnd,
}: SessionRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  // A plugin draws a session's status mark; workflow rows keep the list's.
  const pluginStatus =
    Boolean(statusControl || statusOrigin) && !session.rowState;
  const leading =
    state.kind === "idle" && !pluginStatus
      ? extensions.find(
          (extension) => extension.active && extension.indicator === "leading",
        )
      : undefined;
  const trailing = trailingExtensions(extensions, pluginStatus);
  const unreadMark = pluginStatus && state.kind === "unread";
  const statusMark = pluginStatus ? (
    <span className="inline-flex h-4 w-4 shrink-0" aria-hidden="true" />
  ) : (
    <StatusSlot
      state={state}
      leading={leading}
      showRunning={Boolean(session.rowState)}
    />
  );
  const emphasized = state.kind === "unread" || state.kind === "waiting";
  const titleClass = `${emphasized ? "font-medium text-zinc-100" : selected ? "text-zinc-100" : "text-zinc-200"}`;
  const surfaceClass = selected
    ? "bg-zinc-800"
    : menuOpen
      ? "bg-zinc-800/45"
      : "group-hover:bg-zinc-800/45";

  const openContextMenu = (event: MouseEvent) => {
    if (!hasMenu || renaming) return;
    event.preventDefault();
    onOpenMenu(
      session.id,
      { x: event.clientX, y: event.clientY, flipY: event.clientY },
      rowRef.current?.querySelector<HTMLButtonElement>("[data-row-main]") ??
        null,
    );
  };

  const titleNode = renaming ? (
    <RenameInput
      initialValue={session.display}
      onSubmit={(name) => onSubmitRename(session.id, name)}
      onCancel={onCancelRename}
    />
  ) : (
    <span
      className={`min-w-0 flex-1 ${density === "compact" ? "truncate" : "line-clamp-2 break-words"} text-[13px] leading-[18px] ${titleClass}`}
      onDoubleClick={
        onRequestRename
          ? (event) => {
              event.stopPropagation();
              onRequestRename(session.id);
            }
          : undefined
      }
    >
      <DraftMark kind={kind} id={session.id} />
      {session.display}
    </span>
  );

  const rowBadgeEntries = useSlotEntries(
    "session-list.row-badges",
    foreignHome ? null : undefined,
  );
  const hasRowBadges = rowBadgeEntries.length > 0;
  const deckContext = useDeckContext(
    hasRowBadges && !statusOrigin ? undefined : null,
  );
  const rowBadgeProps = useMemo(
    () =>
      hasRowBadges
        ? {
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
            state: state.kind,
            pinned,
            selected,
            density,
          }
        : undefined,
    [
      hasRowBadges,
      statusOrigin,
      deckContext?.homeKind,
      deckContext?.homeId,
      session.id,
      session.display,
      session.project,
      state.kind,
      pinned,
      selected,
      density,
    ],
  );
  const hasMeta = Boolean(
    session.workflowRoleLabel ||
    session.badge ||
    (showProject && session.projectName) ||
    session.organizationLabel,
  );
  const hasTrailingMarks =
    pinned || trailing.length > 0 || unreadMark || hasRowBadges;
  // The actions button covers the time while the row is hovered or has
  // keyboard focus; a mouse click leaves the time in place.
  const hideOnHover = hasMenu
    ? "min-w-5 justify-end pointer-coarse:pr-6 pointer-fine:group-hover:invisible pointer-fine:group-has-[:focus-visible]:invisible"
    : "";
  const meta =
    density === "comfortable" && hasMeta ? (
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-zinc-500 @max-[13rem]:hidden">
        {session.workflowRoleLabel ? (
          <RoleChip label={session.workflowRoleLabel} />
        ) : null}
        {session.badge ? (
          <RoleChip label={session.badge.label} title={session.badge.title} />
        ) : null}
        {showProject ? (
          <span className="truncate" title={session.project}>
            {session.projectName}
          </span>
        ) : null}
        {session.organizationLabel ? (
          <span
            className="max-w-[60%] shrink-0 truncate rounded bg-zinc-800 px-1 leading-4 text-zinc-400"
            title={`Codex project: ${session.organizationLabel}`}
          >
            {session.organizationLabel}
          </span>
        ) : null}
      </span>
    ) : null;

  const content =
    density === "compact" ? (
      <>
        {statusMark}
        <SessionTypeIcon type={session.sessionType} />
        {session.workflowRoleLabel ? (
          <span className="@max-[13rem]:hidden">
            <RoleChip label={session.workflowRoleLabel} />
          </span>
        ) : null}
        {titleNode}
        {!renaming && session.badge ? (
          <span className="tabular-nums @max-[13rem]:hidden">
            <RoleChip label={session.badge.label} title={session.badge.title} />
          </span>
        ) : null}
        {!renaming && showProject && session.projectName ? (
          <span
            className="max-w-[35%] shrink truncate text-[11px] text-zinc-500 @max-[17rem]:hidden"
            title={session.project}
          >
            {session.projectName}
          </span>
        ) : null}
        {!renaming ? (
          <span className="flex shrink-0 items-center gap-1.5 @max-[9rem]:hidden">
            {hasRowBadges ? (
              <span className="flex shrink-0 items-center gap-1">
                <DeckSlot
                  name="session-list.row-badges"
                  props={rowBadgeProps}
                  className="contents"
                />
              </span>
            ) : null}
            <TrailingMarks
              pinned={pinned}
              extensions={trailing}
              unread={unreadMark}
            />
            <span
              className={`flex items-center ${hideOnHover} ${menuOpen ? "invisible" : ""}`}
            >
              <TimeOrWaiting
                state={state}
                timeLabel={timeLabel}
                timeTitle={timeTitle}
              />
            </span>
          </span>
        ) : null}
      </>
    ) : (
      <>
        <span className="flex h-[18px] items-center">{statusMark}</span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-start gap-1.5">
            <SessionTypeIcon type={session.sessionType} />
            {titleNode}
            {!renaming ? (
              <span
                className={`flex h-[18px] shrink-0 items-center @max-[9rem]:hidden ${hideOnHover} ${menuOpen ? "invisible" : ""}`}
              >
                <TimeOrWaiting
                  state={state}
                  timeLabel={timeLabel}
                  timeTitle={timeTitle}
                />
              </span>
            ) : null}
          </span>
          {!renaming && (meta || hasTrailingMarks) ? (
            <span className="flex min-w-0 items-center gap-2">
              {meta}
              <span className="ml-auto flex shrink-0 items-center gap-1">
                {hasRowBadges ? (
                  <DeckSlot
                    name="session-list.row-badges"
                    props={rowBadgeProps}
                    className="contents"
                  />
                ) : null}
                <TrailingMarks
                  pinned={pinned}
                  extensions={trailing}
                  unread={unreadMark}
                />
              </span>
            </span>
          ) : null}
        </span>
      </>
    );

  const mainClass =
    density === "compact"
      ? "flex h-8 w-full items-center gap-1.5 pointer-coarse:h-10"
      : "grid w-full grid-cols-[16px_minmax(0,1fr)] gap-x-1.5 py-1.5";

  return (
    <div
      ref={rowRef}
      className="group relative"
      onContextMenu={openContextMenu}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse" && rowRef.current)
          onHoverStart(session.id, rowRef.current);
      }}
      onPointerLeave={onHoverEnd}
    >
      {statusControl ? (
        <span className={ROW_STATUS_BOX[density]}>{statusControl}</span>
      ) : pluginStatus && statusOrigin ? (
        <RowStatusSlot
          origin={statusOrigin}
          sessionId={session.id}
          cwd={session.project ?? ""}
          held={session.held}
          state={state}
          density={density}
        />
      ) : null}
      {renaming ? (
        <div
          className={`${mainClass} rounded-md bg-zinc-800 px-2`}
          data-row-main
        >
          {content}
        </div>
      ) : (
        <button
          type="button"
          data-row-main
          data-session-id={session.id}
          disabled={disabled}
          onClick={() => onSelect(session.id)}
          aria-current={selected ? "page" : undefined}
          className={`${mainClass} rounded-md px-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400/50 disabled:cursor-not-allowed disabled:opacity-50 ${hasMenu ? "@max-[9rem]:pr-7" : ""} ${surfaceClass}`}
        >
          {content}
        </button>
      )}
      {hasMenu && !renaming ? (
        <button
          ref={menuButtonRef}
          type="button"
          aria-label={`${capitalize(noun)} actions ${session.id}`}
          title="More actions"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            event.stopPropagation();
            onOpenMenu(
              session.id,
              anchorBelow(event.currentTarget, "end"),
              menuButtonRef.current,
            );
          }}
          className={`absolute right-1 inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-opacity hover:bg-zinc-700/60 hover:text-zinc-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 ${
            density === "compact" ? "top-1 pointer-coarse:top-2" : "top-1"
          } ${menuOpen ? "bg-zinc-700/60 opacity-100" : "opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 pointer-coarse:opacity-100"}`}
        >
          <Ellipsis className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
});

export interface GroupAggregate {
  running: number;
  waiting: number;
  unread: number;
  failed: number;
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export function SessionGroupHeader({
  group,
  collapsed,
  count,
  aggregate,
  timeLabel,
  timeTitle,
  noun = "session",
  onToggle,
  onCreateSession,
  onOpenMenu,
}: {
  group: SessionListGroup<SessionListItem>;
  collapsed: boolean;
  count: number;
  aggregate: GroupAggregate;
  /** What the group holds, for labels: "session", "terminal" or "workflow". */
  noun?: string;
  timeLabel: string;
  timeTitle: string;
  onToggle: (key: string) => void;
  onCreateSession?: (project: string) => void;
  onOpenMenu?: (
    group: SessionListGroup<SessionListItem>,
    anchor: PopoverAnchor,
    trigger: HTMLElement | null,
  ) => void;
}) {
  const isWorktree = Boolean(group.parentProject);
  const Icon =
    group.kind === "pinned"
      ? Pin
      : group.kind === "date"
        ? CalendarDays
        : isWorktree
          ? GitFork
          : Folder;
  const project = group.project;
  const hasActions = Boolean(project && (onCreateSession || onOpenMenu));
  // The buttons replace the time. Reserve their width even when a home
  // has no timestamps. Narrow projects also offer New in their menu.
  const timeSpace = hasActions
    ? `pointer-fine:group-hover/header:invisible pointer-fine:group-has-[:focus-visible]/header:invisible pointer-coarse:invisible @max-[10rem]:invisible @max-[10rem]:w-5 ${onCreateSession && onOpenMenu ? "min-w-12 @max-[13rem]:min-w-5" : "min-w-5"}`
    : "@max-[10rem]:hidden";
  return (
    <div
      className="group/header relative flex h-7 items-center rounded-md hover:bg-zinc-800/30"
      onContextMenu={(event) => {
        if (!onOpenMenu || !project) return;
        event.preventDefault();
        onOpenMenu(
          group,
          { x: event.clientX, y: event.clientY, flipY: event.clientY },
          null,
        );
      }}
    >
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-label={`${group.label}${isWorktree ? " worktree" : ""}, ${count} ${count === 1 ? noun : `${noun}s`}`}
        onClick={() => onToggle(group.key)}
        title={
          project
            ? isWorktree
              ? `${project} (Git worktree)`
              : project
            : group.label
        }
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md pr-2 pl-1 text-left text-[12px] font-medium text-zinc-400 transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400/50 @max-[10rem]:gap-1"
      >
        <ChevronRight
          className={`h-3 w-3 shrink-0 text-zinc-500 transition-transform motion-reduce:transition-none ${collapsed ? "" : "rotate-90"}`}
          aria-hidden="true"
        />
        <Icon
          className="h-3.5 w-3.5 shrink-0 text-zinc-500 @max-[10rem]:hidden"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span className="min-w-0 truncate">{group.label}</span>
        <span className="shrink-0 text-[11px] font-normal text-zinc-600 tabular-nums">
          {count}
        </span>
        {collapsed ? (
          <span className="flex shrink-0 items-center gap-1.5 pl-0.5 @max-[10rem]:gap-0.5">
            {aggregate.waiting ? (
              <span
                role="img"
                aria-label={`${aggregate.waiting} waiting for you`}
                title={`${aggregate.waiting} waiting for you`}
                className="h-2 w-2 rounded-full bg-amber-400"
              />
            ) : null}
            {aggregate.failed ? (
              <span
                role="img"
                aria-label={`${aggregate.failed} failed`}
                title={`${aggregate.failed} failed`}
                className="h-2 w-2 rounded-full bg-red-400"
              />
            ) : null}
            {aggregate.running ? (
              <span
                role="img"
                aria-label={`${aggregate.running} running`}
                title={`${aggregate.running} running`}
                className="inline-flex text-cyan-400"
              >
                <Spinner className="h-2.5 w-2.5" />
              </span>
            ) : null}
            {aggregate.unread ? (
              <span
                role="img"
                aria-label={`${aggregate.unread} unread`}
                title={`${aggregate.unread} unread`}
                className="h-1.5 w-1.5 rounded-full bg-cyan-400"
              />
            ) : null}
          </span>
        ) : null}
        <span
          className={`ml-auto shrink-0 text-right text-[11px] font-normal text-zinc-500 tabular-nums ${timeSpace}`}
          title={timeTitle}
        >
          {timeLabel}
        </span>
      </button>
      {hasActions ? (
        <span className="absolute right-1 flex items-center gap-0.5 opacity-0 transition-opacity group-hover/header:opacity-100 group-has-[:focus-visible]/header:opacity-100 pointer-coarse:opacity-100">
          {onOpenMenu ? (
            <button
              type="button"
              aria-label={`Project actions ${group.label}`}
              title="Project actions"
              aria-haspopup="menu"
              onClick={(event) =>
                onOpenMenu(
                  group,
                  anchorBelow(event.currentTarget, "end"),
                  event.currentTarget,
                )
              }
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-700/60 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
            >
              <Ellipsis className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
          {onCreateSession && project ? (
            <button
              type="button"
              aria-label={`New ${noun} in ${group.label}`}
              title={`New ${noun} in ${project}`}
              onClick={() => onCreateSession(project)}
              className={`inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-700/60 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 ${onOpenMenu ? "@max-[13rem]:hidden" : ""}`}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

export function ShowMoreRow({
  remaining,
  canShowLess,
  onShowMore,
  onShowLess,
}: {
  remaining: number;
  canShowLess: boolean;
  onShowMore: () => void;
  onShowLess: () => void;
}) {
  return (
    <div className="flex h-7 items-center gap-3 overflow-hidden pl-[30px] text-[12px] whitespace-nowrap">
      {remaining > 0 ? (
        <button
          type="button"
          onClick={onShowMore}
          className="rounded text-zinc-500 transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50"
        >
          Show more ({remaining})
        </button>
      ) : null}
      {canShowLess ? (
        <button
          type="button"
          onClick={onShowLess}
          className="rounded text-zinc-500 transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50"
        >
          Show less
        </button>
      ) : null}
    </div>
  );
}
