import { useContext, useMemo } from "react";
import {
  Activity,
  CircleAlert,
  LoaderCircle,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { ViewProps } from "../../plugin-sdk";
import { useReadable } from "../../web/plugin-host/react";
import {
  RunningSessionsContext,
  filterSessions,
  openSessions,
  sources,
  statusLabels,
  type RunningDock,
  type RunningSessionsState,
  type SessionView,
} from "./sessions";
import { SessionGroups } from "./session-groups";
import ViewOptions from "./view-options";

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

export default function RunningSessions({
  dock = "left",
  fullscreen,
  onToggleFullscreen,
}: ViewProps & {
  dock?: RunningDock;
  fullscreen?: boolean;
  onToggleFullscreen?(): void;
}) {
  const state = useContext(RunningSessionsContext);
  return (
    <section
      aria-label="Running sessions"
      className="session-list-surface @container flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-[var(--deck-fg)]"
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
  dock: RunningDock;
  onOpen(): void;
}) {
  const store = state.views[dock];
  const view = useReadable(store);
  const update = (patch: Partial<SessionView>) =>
    store.update((current) => ({
      ...current,
      ...patch,
      // Reveal matches without discarding folds in the unfiltered list.
      ...(patch.query !== undefined && { collapsedResults: new Set<string>() }),
    }));
  const { query, show, source, homeId, project } = view;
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
              : statusLabels[show]}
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
      <SessionGroups
        state={state}
        view={view}
        groups={groups}
        projects={projects}
        update={update}
        onOpen={onOpen}
      >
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
      </SessionGroups>
    </>
  );
}
