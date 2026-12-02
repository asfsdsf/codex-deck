import {
  memo,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  Building2,
  ChevronRight,
  DoorOpen,
  Ellipsis,
  Eye,
  Folder,
  GitBranch,
  Inbox,
  MessageSquare,
  Pin,
  SlidersHorizontal,
} from "lucide-react";
import {
  abbreviateHomePath,
  formatAbsoluteSessionTime,
  formatCompactRelativeTime,
} from "../../web/session-list-model";
import {
  anchorBelow,
  FloatingPanel,
  type PopoverAnchor,
} from "../sessions/popover";
import { Spinner } from "../sessions/session-row";
import { Segmented } from "../sessions/view-options";
import {
  AGENT_STATUS_LABEL,
  DEFAULT_AGENT_LIST_VIEW_OPTIONS,
  agentSubtitle,
  labelHue,
  labelKey,
  type AgentListDensity,
  type AgentListGroup,
  type AgentListViewOptions,
  type AgentStatus,
  type AgentStatusCounts,
} from "./agents-model";
import type { OfficeAgent } from "./types";

/**
 * The pieces of the SpriteCubby agent list. They follow the Codex pane's
 * session list (`builtin-plugins/sessions/`) mark for mark, so both lists
 * read the same in either theme.
 */

/** Status mark: like a Codex row's, with a mark for errors and starting agents. */
export function AgentStatusMark({
  status,
  className = "",
}: {
  status: AgentStatus;
  className?: string;
}) {
  const label = status === "idle" ? null : AGENT_STATUS_LABEL[status];
  return (
    <span
      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center ${className}`}
      role={label ? "img" : undefined}
      aria-label={label ?? undefined}
      title={label ?? undefined}
    >
      {status === "busy" ? (
        <Spinner className="h-3 w-3 text-cyan-400" />
      ) : status === "waiting" ? (
        <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400/60 motion-reduce:animate-none" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-amber-400" />
        </span>
      ) : status === "error" ? (
        <span className="h-2 w-2 rounded-full bg-rose-400" aria-hidden="true" />
      ) : status === "starting" ? (
        <span
          className="h-2 w-2 animate-pulse rounded-full bg-amber-400 motion-reduce:animate-none"
          aria-hidden="true"
        />
      ) : null}
    </span>
  );
}

function ProviderChip({ label }: { label: string }) {
  return (
    <span className="shrink-0 rounded border border-zinc-700 px-1 text-[10px] leading-4 font-medium text-zinc-400">
      {label}
    </span>
  );
}

/**
 * An agent's labels as small chips, each in the colour SpriteCubby gives it
 * (`deck-label-chip` in web/index.css, light and dark). With `max`, the rest
 * are counted in a last "+N" chip whose tooltip names them.
 */
export function AgentLabelChips({
  labels,
  max,
  className = "",
}: {
  labels: readonly string[];
  max?: number;
  className?: string;
}) {
  if (!labels.length) return null;
  const shown = max === undefined ? labels : labels.slice(0, max);
  const hidden = labels.slice(shown.length);
  return (
    <span
      className={`flex min-w-0 flex-wrap items-center gap-1 ${className}`}
      aria-label={`Labels: ${labels.join(", ")}`}
    >
      {shown.map((label) => (
        <span
          key={labelKey(label)}
          className="deck-label-chip max-w-full truncate rounded px-1 text-[10px] leading-4 font-medium"
          style={{ "--label-hue": String(labelHue(label)) } as CSSProperties}
          title={label}
          aria-hidden="true"
        >
          {label}
        </span>
      ))}
      {hidden.length ? (
        <span
          className="shrink-0 rounded border border-zinc-700 px-1 text-[10px] leading-4 text-zinc-500"
          title={hidden.join(", ")}
          aria-hidden="true"
        >
          +{hidden.length}
        </span>
      ) : null}
    </span>
  );
}

/** Where to read an agent's time: the status label when it needs the user. */
function TimeOrStatus({
  agent,
  timeLabel,
  timeTitle,
}: {
  agent: OfficeAgent;
  timeLabel: string;
  timeTitle: string;
}) {
  if (agent.status === "waiting" || agent.status === "error")
    return (
      <span
        className={`shrink-0 rounded px-1 text-[11px] leading-4 font-medium ${agent.status === "waiting" ? "text-amber-400" : "text-rose-400"}`}
        title={
          agent.question || agent.activity || AGENT_STATUS_LABEL[agent.status]
        }
      >
        {agent.status === "waiting" ? "Waiting" : "Error"}
      </span>
    );
  return (
    <span
      className="shrink-0 text-[11px] text-zinc-500 tabular-nums"
      title={timeTitle}
    >
      {timeLabel}
    </span>
  );
}

function TrailingMarks({
  agent,
  pinned,
}: {
  agent: OfficeAgent;
  pinned: boolean;
}) {
  if (!pinned && !agent.pendingMessages && !agent.worktreeBranch) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-zinc-500">
      {agent.pendingMessages ? (
        <span
          role="img"
          aria-label={`${agent.pendingMessages} queued`}
          title={`${agent.pendingMessages} message${agent.pendingMessages === 1 ? "" : "s"} queued for the next turn`}
          className="inline-flex items-center gap-0.5 text-[10px] tabular-nums"
        >
          <Inbox className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
          {agent.pendingMessages}
        </span>
      ) : null}
      {agent.worktreeBranch ? (
        <span
          role="img"
          aria-label={`Worktree ${agent.worktreeBranch}`}
          title={`Works in its own worktree on ${agent.worktreeBranch}`}
          className="inline-flex"
        >
          <GitBranch
            className="h-3 w-3"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </span>
      ) : null}
      {pinned ? (
        <span
          role="img"
          aria-label="Pinned"
          title="Pinned"
          className="inline-flex"
        >
          <Pin className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
        </span>
      ) : null}
    </span>
  );
}

export interface AgentRowProps {
  agent: OfficeAgent;
  /** Stable key (`town/id`) the callbacks get back. */
  agentKey: string;
  selected: boolean;
  density: AgentListDensity;
  /** Where the agent is, when its group header does not already say. */
  location: string;
  timeLabel: string;
  timeTitle: string;
  pinned: boolean;
  menuOpen: boolean;
  canOpenSession: boolean;
  onSelect: (key: string) => void;
  onOpenSession: (key: string) => void;
  onOpenMenu: (
    key: string,
    anchor: PopoverAnchor,
    trigger: HTMLElement | null,
  ) => void;
  onHoverStart: (key: string, element: HTMLElement) => void;
  onHoverEnd: () => void;
}

const ACTION_BUTTON =
  "inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-700/60 hover:text-zinc-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60";

export const AgentRow = memo(function AgentRow({
  agent,
  agentKey,
  selected,
  density,
  location,
  timeLabel,
  timeTitle,
  pinned,
  menuOpen,
  canOpenSession,
  onSelect,
  onOpenSession,
  onOpenMenu,
  onHoverStart,
  onHoverEnd,
}: AgentRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const emphasized = agent.status === "waiting" || agent.status === "error";
  const titleClass = emphasized
    ? "font-medium text-zinc-100"
    : selected
      ? "text-zinc-100"
      : "text-zinc-200";
  const surfaceClass = selected
    ? "bg-zinc-800"
    : menuOpen
      ? "bg-zinc-800/45"
      : "hover:bg-zinc-800/45";
  // The hover actions cover the time while the row is hovered or focused; on
  // touch screens they always show, so the time moves left of them.
  const hideOnHover = `${canOpenSession ? "pointer-coarse:pr-[3.25rem]" : "pointer-coarse:pr-6"} pointer-fine:group-hover:invisible pointer-fine:group-has-[:focus-visible]:invisible`;
  const subtitle = agentSubtitle(agent);
  const subtitleClass =
    agent.status === "waiting"
      ? "text-amber-400/90"
      : agent.status === "error"
        ? "text-rose-400/90"
        : "text-zinc-500";

  const openContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    onOpenMenu(
      agentKey,
      { x: event.clientX, y: event.clientY, flipY: event.clientY },
      rowRef.current?.querySelector<HTMLButtonElement>("[data-row-main]") ??
        null,
    );
  };

  const name = (
    <span
      className={`min-w-0 truncate text-[13px] leading-[18px] ${titleClass}`}
    >
      {agent.name || agent.id}
    </span>
  );
  const time = (
    <span
      className={`flex shrink-0 items-center @max-[9rem]:hidden ${hideOnHover} ${menuOpen ? "invisible" : ""}`}
    >
      <TimeOrStatus agent={agent} timeLabel={timeLabel} timeTitle={timeTitle} />
    </span>
  );

  const content =
    density === "compact" ? (
      <>
        <AgentStatusMark status={agent.status} />
        <span className="flex min-w-0 flex-1 items-center">{name}</span>
        {location ? (
          <span
            className="max-w-[35%] shrink truncate text-[11px] text-zinc-500 @max-[17rem]:hidden"
            title={location}
          >
            {location}
          </span>
        ) : null}
        <span className="@max-[13rem]:hidden">
          <TrailingMarks agent={agent} pinned={pinned} />
        </span>
        {time}
      </>
    ) : (
      <>
        <span className="flex h-[18px] items-center">
          <AgentStatusMark status={agent.status} />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            {name}
            {agent.providerName ? (
              <span className="flex min-w-0 shrink-0 @max-[13rem]:hidden">
                <ProviderChip label={agent.providerName} />
              </span>
            ) : null}
            <span className="ml-auto flex shrink-0 items-center">{time}</span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-[11px]">
            {location ? (
              <span
                className="max-w-[45%] shrink-0 truncate text-zinc-500 @max-[13rem]:hidden"
                title={location}
              >
                {location}
              </span>
            ) : null}
            {location ? (
              <span
                className="text-zinc-600 @max-[13rem]:hidden"
                aria-hidden="true"
              >
                ·
              </span>
            ) : null}
            <span className={`min-w-0 flex-1 truncate ${subtitleClass}`}>
              {subtitle}
            </span>
            <TrailingMarks agent={agent} pinned={pinned} />
          </span>
          {agent.labels?.length ? (
            <AgentLabelChips
              labels={agent.labels}
              max={3}
              className="!flex-nowrap overflow-hidden @max-[11rem]:hidden"
            />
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
      data-agent-key={agentKey}
      onContextMenu={openContextMenu}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse" && rowRef.current)
          onHoverStart(agentKey, rowRef.current);
      }}
      onPointerLeave={onHoverEnd}
    >
      <button
        type="button"
        data-row-main
        onClick={() => onSelect(agentKey)}
        aria-current={selected ? "true" : undefined}
        title={`Show ${agent.name || agent.id} in the office`}
        className={`${mainClass} rounded-md px-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400/50 ${surfaceClass}`}
      >
        {content}
      </button>
      <span
        className={`absolute right-1 flex items-center gap-0.5 transition-opacity ${
          density === "compact" ? "top-1 pointer-coarse:top-2" : "top-1"
        } ${menuOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 pointer-coarse:opacity-100"}`}
      >
        {canOpenSession ? (
          <button
            type="button"
            aria-label={`Open ${agent.name}'s session in the Codex pane`}
            title="Open its session in the Codex pane"
            onClick={(event) => {
              event.stopPropagation();
              onOpenSession(agentKey);
            }}
            className={`${ACTION_BUTTON} hover:text-cyan-300`}
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
        <button
          ref={menuButtonRef}
          type="button"
          aria-label={`Agent actions ${agent.name}`}
          title="More actions"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            event.stopPropagation();
            onOpenMenu(
              agentKey,
              anchorBelow(event.currentTarget, "end"),
              menuButtonRef.current,
            );
          }}
          className={`${ACTION_BUTTON} ${menuOpen ? "bg-zinc-700/60" : ""}`}
        >
          <Ellipsis className="h-4 w-4" aria-hidden="true" />
        </button>
      </span>
    </div>
  );
});

const STATUS_GROUP_DOT: Record<AgentStatus, string> = {
  waiting: "bg-amber-400",
  error: "bg-rose-400",
  busy: "bg-cyan-400",
  starting: "bg-amber-400/70",
  idle: "bg-zinc-500",
};

export function AgentGroupHeader({
  group,
  collapsed,
  counts,
  shownInOffice,
  timeLabel,
  timeTitle,
  onToggle,
  onOpenMenu,
}: {
  group: AgentListGroup;
  collapsed: boolean;
  counts: AgentStatusCounts;
  /** The office shows this group's town now. */
  shownInOffice: boolean;
  timeLabel: string;
  timeTitle: string;
  onToggle: (key: string) => void;
  onOpenMenu?: (
    group: AgentListGroup,
    anchor: PopoverAnchor,
    trigger: HTMLElement | null,
  ) => void;
}) {
  const Icon =
    group.kind === "pinned"
      ? Pin
      : group.kind === "room"
        ? DoorOpen
        : Building2;
  const count = group.agents.length;
  const hasMenu = Boolean(onOpenMenu && group.town);
  return (
    <div
      className="group/header relative flex h-7 items-center rounded-md hover:bg-zinc-800/30"
      onContextMenu={(event) => {
        if (!hasMenu) return;
        event.preventDefault();
        onOpenMenu!(
          group,
          { x: event.clientX, y: event.clientY, flipY: event.clientY },
          null,
        );
      }}
    >
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-label={`${group.label}, ${count} ${count === 1 ? "agent" : "agents"}`}
        onClick={() => onToggle(group.key)}
        title={group.label}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md pr-2 pl-1 text-left text-[12px] font-medium text-zinc-400 transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400/50"
      >
        <ChevronRight
          className={`h-3 w-3 shrink-0 text-zinc-500 transition-transform motion-reduce:transition-none ${collapsed ? "" : "rotate-90"}`}
          aria-hidden="true"
        />
        {group.kind === "status" && group.status ? (
          <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
            <span
              className={`h-2 w-2 rounded-full ${STATUS_GROUP_DOT[group.status]}`}
              aria-hidden="true"
            />
          </span>
        ) : (
          <Icon
            className="h-3.5 w-3.5 shrink-0 text-zinc-500"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        )}
        <span className="min-w-0 truncate">{group.label}</span>
        <span className="shrink-0 text-[11px] font-normal text-zinc-600 tabular-nums">
          {count}
        </span>
        {shownInOffice ? (
          <span
            role="img"
            aria-label="Shown in the office"
            title="The office shows this town"
            className="inline-flex shrink-0 text-cyan-400/80"
          >
            <Eye className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
          </span>
        ) : null}
        {collapsed && group.kind !== "status" ? (
          <span className="flex shrink-0 items-center gap-1.5 pl-0.5">
            {counts.waiting ? (
              <span
                role="img"
                aria-label={`${counts.waiting} waiting for you`}
                title={`${counts.waiting} waiting for you`}
                className="h-2 w-2 rounded-full bg-amber-400"
              />
            ) : null}
            {counts.error ? (
              <span
                role="img"
                aria-label={`${counts.error} with an error`}
                title={`${counts.error} with an error`}
                className="h-2 w-2 rounded-full bg-rose-400"
              />
            ) : null}
            {counts.working ? (
              <span
                role="img"
                aria-label={`${counts.working} working`}
                title={`${counts.working} working`}
                className="inline-flex text-cyan-400"
              >
                <Spinner className="h-2.5 w-2.5" />
              </span>
            ) : null}
          </span>
        ) : null}
        <span
          className={`ml-auto shrink-0 text-[11px] font-normal text-zinc-500 tabular-nums @max-[10rem]:hidden ${hasMenu ? "pointer-fine:group-hover/header:invisible pointer-fine:group-has-[:focus-visible]/header:invisible pointer-coarse:hidden" : ""}`}
          title={timeTitle}
        >
          {timeLabel}
        </span>
      </button>
      {hasMenu ? (
        <span className="absolute right-1 flex items-center opacity-0 transition-opacity group-hover/header:opacity-100 group-has-[:focus-visible]/header:opacity-100 pointer-coarse:opacity-100">
          <button
            type="button"
            aria-label={`${group.kind === "room" ? "Room" : "Town"} actions ${group.label}`}
            title={group.kind === "room" ? "Room actions" : "Town actions"}
            aria-haspopup="menu"
            onClick={(event) =>
              onOpenMenu!(
                group,
                anchorBelow(event.currentTarget, "end"),
                event.currentTarget,
              )
            }
            className={ACTION_BUTTON}
          >
            <Ellipsis className="h-4 w-4" aria-hidden="true" />
          </button>
        </span>
      ) : null}
    </div>
  );
}

const CARD_WIDTH = 300;
const GAP = 8;
const EDGE = 8;

function TimeLine({
  label,
  time,
  now,
}: {
  label: string;
  time: number;
  now: number;
}) {
  if (!time) return null;
  const relative = formatCompactRelativeTime(time, now);
  return (
    <div className="flex gap-2">
      <dt className="w-[5.5rem] shrink-0 text-zinc-500">{label}</dt>
      <dd className="min-w-0 text-zinc-300">
        {formatAbsoluteSessionTime(time)}
        {relative ? (
          <span className="whitespace-nowrap text-zinc-500">
            {" "}
            · {relative === "now" ? "just now" : `${relative} ago`}
          </span>
        ) : null}
      </dd>
    </div>
  );
}

function DetailLine({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <div className="flex gap-2">
      <dt className="w-[5.5rem] shrink-0 text-zinc-500">{label}</dt>
      <dd className="min-w-0 break-words text-zinc-300">{value}</dd>
    </div>
  );
}

/**
 * Read-only details for the hovered agent, beside the left pane; not shown
 * when the viewport has no room for it there.
 */
export function AgentHoverCard({
  agent,
  anchor,
  pinned,
  now,
}: {
  agent: OfficeAgent;
  anchor: DOMRect;
  pinned: boolean;
  now: number;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(anchor.top);
  const left = anchor.right + GAP;
  const fits = left + CARD_WIDTH + EDGE <= window.innerWidth;

  useLayoutEffect(() => {
    const height = cardRef.current?.getBoundingClientRect().height ?? 0;
    setTop(
      Math.max(
        EDGE,
        Math.min(anchor.top - 6, window.innerHeight - height - EDGE),
      ),
    );
  }, [anchor, agent]);

  if (!fits) return null;
  const where = [agent.townName, agent.roomName].filter(Boolean).join(" · ");
  const runsOn = [agent.providerName, agent.model].filter(Boolean).join(" · ");
  const last = agent.lastMessage;
  return createPortal(
    <div
      ref={cardRef}
      role="tooltip"
      className="pointer-events-none fixed z-[900] rounded-lg border border-[var(--app-border-composer)] bg-[var(--app-surface-composer)] p-3 text-[12px] leading-[18px] text-zinc-300 shadow-lg shadow-black/20"
      style={{ left, top, width: CARD_WIDTH }}
    >
      <p className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-zinc-100">
        <span className="min-w-0 truncate">{agent.name || agent.id}</span>
        {pinned ? (
          <Pin
            className="h-3 w-3 shrink-0 text-zinc-500"
            strokeWidth={2}
            aria-label="Pinned"
          />
        ) : null}
      </p>
      <p
        className={`mt-0.5 flex items-center gap-1.5 text-[11px] ${agent.status === "waiting" ? "text-amber-400" : agent.status === "error" ? "text-rose-400" : "text-zinc-400"}`}
      >
        <AgentStatusMark status={agent.status} className="-ml-0.5" />
        {agent.status === "idle"
          ? AGENT_STATUS_LABEL.idle
          : agent.activity && agent.status !== "waiting"
            ? `${AGENT_STATUS_LABEL[agent.status]} · ${agent.activity}`
            : AGENT_STATUS_LABEL[agent.status]}
      </p>
      {agent.description ? (
        <p className="mt-1.5 line-clamp-3 text-[11px] break-words text-zinc-400">
          {agent.description}
        </p>
      ) : null}
      {agent.labels?.length ? (
        <AgentLabelChips labels={agent.labels} className="mt-1.5" />
      ) : null}
      {agent.cwd ? (
        <p className="mt-1.5 flex min-w-0 items-start gap-1.5 font-mono text-[11px] break-all text-zinc-400">
          <Folder
            className="mt-[3px] h-3 w-3 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          {abbreviateHomePath(agent.cwd)}
        </p>
      ) : null}
      <dl className="mt-2 space-y-0.5 text-[11px]">
        <DetailLine label="Where" value={where} />
        <DetailLine label="Runs on" value={runsOn} />
        <DetailLine label="Worktree" value={agent.worktreeBranch ?? ""} />
        <DetailLine label="Team" value={agent.ownerPluginId ?? ""} />
        <TimeLine label="Last activity" time={agent.lastActivityAt} now={now} />
        <TimeLine label="Created" time={agent.createdAt} now={now} />
      </dl>
      {agent.question || last || agent.pendingMessages ? (
        <div className="mt-2 space-y-1 border-t border-[var(--app-border-subtle)] pt-2 text-[11px]">
          {agent.status === "waiting" && agent.question ? (
            <p className="line-clamp-4 break-words text-amber-400">
              Asks: {agent.question}
            </p>
          ) : null}
          {last ? (
            <p className="line-clamp-4 break-words text-zinc-400">
              <span className="text-zinc-500">
                {last.direction === "out"
                  ? `${agent.name || "It"} said`
                  : `${last.fromName || "Someone"} said`}
                :{" "}
              </span>
              {last.text}
            </p>
          ) : null}
          {agent.pendingMessages ? (
            <p className="text-zinc-400">
              {agent.pendingMessages} message
              {agent.pendingMessages === 1 ? "" : "s"} queued for the next turn
            </p>
          ) : null}
        </div>
      ) : null}
    </div>,
    document.body,
  );
}

export function AgentListViewOptionsButton({
  options,
  onChange,
  towns,
  labels,
}: {
  options: AgentListViewOptions;
  onChange: (options: AgentListViewOptions) => void;
  /** Every town the office has agents in, by name. */
  towns: ReadonlyArray<{ id: string; name: string }>;
  /** Every label the office's agents have, each once. */
  labels: readonly string[];
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const selectId = useId();
  const labelSelectId = useId();
  const defaults = DEFAULT_AGENT_LIST_VIEW_OPTIONS;
  const customized =
    options.groupBy !== defaults.groupBy ||
    options.sortBy !== defaults.sortBy ||
    options.show !== "all" ||
    Boolean(options.town) ||
    Boolean(options.label);
  const update = (patch: Partial<AgentListViewOptions>) =>
    onChange({ ...options, ...patch });

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label="View options"
        title="View options"
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        onClick={() =>
          setAnchor((current) =>
            current ? null : anchorBelow(triggerRef.current!, "end"),
          )
        }
        className={`relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-zinc-800/70 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 pointer-coarse:h-9 pointer-coarse:w-9 ${anchor ? "bg-zinc-800/70 text-zinc-100" : "text-zinc-400"}`}
      >
        <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
        {customized ? (
          <span
            aria-hidden="true"
            className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-cyan-400"
          />
        ) : null}
      </button>
      {anchor ? (
        <FloatingPanel
          anchor={anchor}
          role="dialog"
          label="Agent list view options"
          triggerRef={triggerRef}
          onClose={() => setAnchor(null)}
          className="w-[288px] space-y-3 p-2.5"
        >
          <Segmented
            label="Group by"
            value={options.groupBy}
            options={[
              { value: "town", label: "Town" },
              { value: "room", label: "Room" },
              { value: "status", label: "Status" },
              { value: "none", label: "None" },
            ]}
            onChange={(groupBy) => update({ groupBy })}
          />
          <Segmented
            label="Sort by"
            value={options.sortBy}
            options={[
              { value: "activity", label: "Activity" },
              { value: "created", label: "Created" },
              { value: "name", label: "Name" },
              { value: "status", label: "Status" },
            ]}
            onChange={(sortBy) => update({ sortBy })}
          />
          <Segmented
            label="Show"
            value={options.show}
            options={[
              { value: "all", label: "All" },
              { value: "working", label: "Working" },
              { value: "waiting", label: "Waiting" },
              { value: "error", label: "Errors" },
            ]}
            onChange={(show) => update({ show })}
          />
          <Segmented
            label="Density"
            value={options.density}
            options={[
              { value: "compact", label: "Compact" },
              { value: "comfortable", label: "Comfortable" },
            ]}
            onChange={(density) => update({ density })}
          />
          {towns.length > 1 || options.town ? (
            <div className="space-y-1">
              <label
                htmlFor={selectId}
                className="block px-0.5 text-[11px] font-medium text-zinc-500"
              >
                Town
              </label>
              <select
                id={selectId}
                value={options.town ?? ""}
                onChange={(event) =>
                  update({ town: event.target.value || null })
                }
                className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 text-[12px] text-zinc-200 focus:border-zinc-500 focus:outline-none pointer-coarse:h-10 pointer-coarse:text-base"
              >
                <option value="">All towns</option>
                {towns.map((town) => (
                  <option key={town.id} value={town.id}>
                    {town.name}
                  </option>
                ))}
                {options.town &&
                !towns.some((town) => town.id === options.town) ? (
                  <option value={options.town}>{options.town}</option>
                ) : null}
              </select>
            </div>
          ) : null}
          {labels.length || options.label ? (
            <div className="space-y-1">
              <label
                htmlFor={labelSelectId}
                className="block px-0.5 text-[11px] font-medium text-zinc-500"
              >
                Label
              </label>
              <select
                id={labelSelectId}
                value={options.label ?? ""}
                onChange={(event) =>
                  update({ label: event.target.value || null })
                }
                className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 text-[12px] text-zinc-200 focus:border-zinc-500 focus:outline-none pointer-coarse:h-10 pointer-coarse:text-base"
              >
                <option value="">Any label</option>
                {labels.map((label) => (
                  <option key={labelKey(label)} value={label}>
                    {label}
                  </option>
                ))}
                {options.label &&
                !labels.some(
                  (label) => labelKey(label) === labelKey(options.label!),
                ) ? (
                  <option value={options.label}>{options.label}</option>
                ) : null}
              </select>
            </div>
          ) : null}
        </FloatingPanel>
      ) : null}
    </>
  );
}
