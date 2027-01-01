import { useContext, useMemo } from "react";
import {
  Activity,
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDot,
  CirclePause,
  Folder,
  Hourglass,
  House,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { ViewProps } from "../../plugin-sdk";
import { getPathBaseName } from "../../web/path-utils";
import { usePluginCtx, useReadable } from "../../web/plugin-host/react";
import {
  RunningSessionsContext,
  filterSessions,
  openSessions,
  sources,
  type RunningSessionsState,
  type SessionRow,
  type SessionView,
  type Status,
} from "./sessions";
import ViewOptions from "./view-options";

const statuses = {
  running: { label: "Running", icon: LoaderCircle, color: "text-cyan-400" },
  waiting: {
    label: "Waiting for you",
    icon: CirclePause,
    color: "text-amber-400",
  },
  idle: { label: "Idle", icon: CircleCheck, color: "text-emerald-400" },
  opening: {
    label: "Opening",
    icon: Hourglass,
    color: "text-[var(--deck-fg-muted)]",
  },
  stopping: {
    label: "Stopping",
    icon: Hourglass,
    color: "text-[var(--deck-fg-muted)]",
  },
  error: { label: "Error", icon: CircleAlert, color: "text-rose-400" },
  open: {
    label: "Open",
    icon: CircleDot,
    color: "text-[var(--deck-fg-muted)]",
  },
} satisfies Record<
  Status,
  { label: string; icon: typeof Activity; color: string }
>;

const empty = {
  running: [
    "No running sessions",
    "Active turns and chat replies will appear here automatically.",
  ],
  open: [
    "No open sessions",
    "Start a session or send a chat message to see it here.",
  ],
  waiting: [
    "Nothing waiting for you",
    "Requests for approval or input will appear here.",
  ],
  idle: [
    "No idle sessions",
    "Sessions appear here when they finish work and stay open.",
  ],
};

function groupHeading(
  row: SessionRow,
  groupBy: SessionView["groupBy"],
  project?: string,
) {
  if (groupBy === "status") return statuses[row.status];
  if (groupBy === "project")
    return { icon: Folder, label: project || "No project" };
  const { home } = row;
  return {
    icon:
      home.kind === "agent" ? Bot : home.kind === "llm" ? MessageSquare : House,
    label: home.label,
  };
}

function SessionButton({
  row,
  view,
  onOpen,
}: {
  row: SessionRow;
  view: SessionView;
  onOpen(): void;
}) {
  const { home, status } = row;
  const { icon: Icon, label, color } = statuses[status];
  const showStatus = view.show === "open" && view.groupBy !== "status";
  const folder =
    row.cwd && view.groupBy !== "project" ? getPathBaseName(row.cwd) : "";
  const detail = [
    showStatus && label,
    view.groupBy !== "home" && home.label,
    folder || row.model,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      aria-current={row.current || undefined}
      disabled={!home.available}
      title={[
        row.title,
        home.label + " · " + label,
        row.cwd,
        row.model,
        row.title !== row.id && row.id,
        home.unavailableReason,
      ]
        .filter(Boolean)
        .join("\n")}
      onClick={onOpen}
      className={`group flex w-full items-center gap-2 rounded-lg px-2 text-left transition-colors hover:bg-zinc-800/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400 disabled:cursor-not-allowed disabled:opacity-60 aria-current:bg-cyan-400/10 pointer-coarse:min-h-11 ${view.density === "compact" ? "py-1" : "min-h-11 py-2"}`}
    >
      <Icon
        aria-hidden="true"
        size={14}
        className={`shrink-0 ${color} ${status === "running" ? "motion-safe:animate-spin" : ""}`}
      />
      <span className="min-w-0 flex-1">
        <span
          className={`text-[13px] leading-5 ${view.density === "compact" ? "block truncate" : "line-clamp-2 [overflow-wrap:anywhere]"}`}
        >
          {row.title}
        </span>
        {detail && (
          <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--deck-fg-muted)]">
            {folder && !showStatus && (
              <Folder aria-hidden="true" size={12} className="shrink-0" />
            )}
            <span className="truncate">{detail}</span>
          </span>
        )}
      </span>
      {row.current ? (
        <Check
          aria-hidden="true"
          className="shrink-0 text-cyan-400"
          size={15}
        />
      ) : (
        <ChevronRight
          aria-hidden="true"
          className="shrink-0 text-[var(--deck-fg-muted)] opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 @max-[13rem]:hidden"
          size={15}
        />
      )}
    </button>
  );
}

export default function RunningSessions({
  dock = "left",
  fullscreen,
  onToggleFullscreen,
}: ViewProps & {
  dock?: keyof RunningSessionsState["views"];
  fullscreen?: boolean;
  onToggleFullscreen?(): void;
}) {
  const state = useContext(RunningSessionsContext);
  return (
    <section
      aria-label="Running sessions"
      className="@container flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-[var(--deck-fg)]"
    >
      {state && (
        <SessionList
          state={state}
          dock={dock}
          onOpen={() => {
            if (fullscreen) onToggleFullscreen?.();
          }}
        />
      )}
    </section>
  );
}

function SessionList({
  state,
  dock,
  onOpen,
}: {
  state: RunningSessionsState;
  dock: keyof RunningSessionsState["views"];
  onOpen(): void;
}) {
  const ctx = usePluginCtx();
  const store = state.views[dock];
  const view = useReadable(store);
  const update = (patch: Partial<SessionView>) =>
    store.update((current) => ({ ...current, ...patch }));
  const { query, show, source, homeId, project, groupBy } = view;
  const rows = useMemo(() => openSessions(state), [state]);
  const { groups, counts, projects } = useMemo(
    () => filterSessions(rows, view),
    [rows, view],
  );
  const count = counts[show];
  const failed = state.activity === null;
  const loading = !failed && (!state.activity || !state.homes.length);
  const incomplete = !failed && !loading && state.incomplete;
  const filters: { name: string; label: string; clear(): void }[] = [];
  if (source !== "all")
    filters.push({
      name: "source",
      label: sources[source],
      clear: () => update({ source: "all" }),
    });
  if (homeId)
    filters.push({
      name: "home",
      label: state.homes.find((home) => home.id === homeId)?.label || homeId,
      clear: () => update({ homeId: "" }),
    });
  if (project)
    filters.push({
      name: "project",
      label: projects.get(project) || project,
      clear: () => update({ project: "" }),
    });
  const filtered = Boolean(query.trim() || filters.length);
  const EmptyIcon = failed
    ? CircleAlert
    : loading
      ? LoaderCircle
      : filtered
        ? Search
        : Activity;
  const shortcut = show === "open" ? "running" : "open";
  return (
    <>
      <div className="max-h-[60%] shrink-0 space-y-1.5 overflow-y-auto px-2 pb-1.5 pt-1.5 @max-[13rem]:px-1">
        <div className="flex min-w-0 items-center gap-1">
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-zinc-800/40 px-2 text-zinc-500 transition-colors focus-within:bg-zinc-800/70 hover:bg-zinc-800/60 pointer-coarse:h-9">
            <Search
              size={14}
              aria-hidden="true"
              className="shrink-0 @max-[11rem]:hidden"
            />
            <input
              aria-label="Search running sessions"
              placeholder="Search..."
              value={query}
              onChange={(event) => update({ query: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  update({ query: "" });
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-zinc-200 placeholder:text-[var(--deck-fg-muted)] focus:outline-none pointer-coarse:text-base"
            />
            {query && (
              <button
                type="button"
                className="shrink-0 hover:text-zinc-300"
                aria-label="Clear search"
                onClick={() => update({ query: "" })}
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <ViewOptions
            view={view}
            update={update}
            counts={counts}
            homes={state.homes}
            projects={projects}
          />
          <button
            type="button"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--deck-fg-muted)] hover:bg-zinc-800/70 hover:text-[var(--deck-fg)] focus-visible:outline-2 focus-visible:outline-cyan-400/60 pointer-coarse:size-9"
            title="Refresh running sessions"
            aria-label="Refresh running sessions"
            onClick={state.refresh}
          >
            <RefreshCw size={14} />
          </button>
        </div>
        {filters.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {filters.map(({ name, label, clear }) => (
              <button
                key={name}
                type="button"
                title={name === "project" ? project : label}
                aria-label={`Clear ${name} filter, ${label}`}
                onClick={clear}
                className="inline-flex h-6 max-w-full items-center gap-1 rounded-full border border-zinc-700 pr-1.5 pl-2 text-[11px] text-zinc-300 hover:border-zinc-500 hover:text-[var(--deck-fg)]"
              >
                <span className="truncate">{label}</span>
                <X size={12} aria-hidden="true" className="shrink-0" />
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-1 px-1 text-xs">
          <span
            role="status"
            className="flex items-center gap-1.5 tabular-nums text-zinc-300"
          >
            <span
              className={`size-1.5 rounded-full ${count ? "bg-cyan-400" : "bg-zinc-600"}`}
            />
            {!loading && !failed && !incomplete
              ? count + " " + show
              : statuses[show].label}
          </span>
          <button
            type="button"
            className="inline-flex min-h-6 items-center gap-1.5 rounded-md px-1.5 font-medium text-cyan-400 hover:bg-cyan-400/10 pointer-coarse:min-h-8"
            onClick={() => update({ show: shortcut })}
          >
            {shortcut === "open" ? "All open" : "Running"}
            {!loading && !failed && !incomplete && (
              <span className="rounded bg-zinc-800/60 px-1 text-[11px] tabular-nums text-[var(--deck-fg-muted)]">
                {counts[shortcut]}
              </span>
            )}
          </button>
        </div>
        {incomplete && (
          <p role="alert" className="py-1 text-xs text-[var(--deck-fg-muted)]">
            Some homes are unavailable. Retrying…
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 @max-[13rem]:px-1">
        {Array.from(groups, ([key, items]) => {
          const first = items[0];
          const { icon: Icon, label } = groupHeading(
            first,
            groupBy,
            projects.get(key),
          );
          return (
            <section key={key} aria-label={label} className="mb-2 last:mb-0">
              <h3
                className="flex items-center gap-2 px-2 py-1.5 text-xs text-[var(--deck-fg-muted)]"
                title={label}
              >
                <Icon size={14} aria-hidden="true" className="shrink-0" />
                <span className="truncate font-semibold text-[var(--deck-fg)]">
                  {label}
                </span>
                {groupBy === "home" && (
                  <span className="text-[11px] @max-[13rem]:sr-only">
                    {sources[first.home.kind ?? "codex"]}
                  </span>
                )}
                <span className="ml-auto text-[11px] tabular-nums">
                  {items.length}
                </span>
              </h3>
              <ul className="space-y-0.5">
                {items.map((row) => (
                  <li key={JSON.stringify([row.home.id, row.id])}>
                    <SessionButton
                      row={row}
                      view={view}
                      onOpen={() => {
                        onOpen();
                        ctx?.navigate.session(row.threadId, {
                          homeId: row.home.id,
                          cwd: row.cwd,
                        });
                      }}
                    />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {!count && !incomplete && (
          <div
            role={failed ? "alert" : "status"}
            className="mx-auto flex max-w-64 flex-col items-center px-2 pt-10 text-center text-xs leading-5 text-[var(--deck-fg-muted)]"
          >
            <EmptyIcon
              aria-hidden="true"
              size={26}
              className={loading ? "motion-safe:animate-spin" : ""}
            />
            <p className="mt-3 text-[13px] font-medium text-[var(--deck-fg)]">
              {failed
                ? "Activity unavailable"
                : loading
                  ? "Checking activity…"
                  : filtered
                    ? "No matching sessions"
                    : empty[show][0]}
            </p>
            {failed ? (
              <button
                type="button"
                className="mt-2 text-cyan-400 hover:underline"
                onClick={state.refresh}
              >
                Try again
              </button>
            ) : (
              !loading &&
              (filtered ? (
                <button
                  type="button"
                  className="mt-2 text-cyan-400 hover:underline"
                  onClick={() =>
                    update({
                      query: "",
                      source: "all",
                      homeId: "",
                      project: "",
                    })
                  }
                >
                  Clear search and filters
                </button>
              ) : (
                <p className="mt-1">{empty[show][1]}</p>
              ))
            )}
          </div>
        )}
      </div>
    </>
  );
}
