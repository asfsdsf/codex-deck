import { useContext, useMemo, useState } from "react";
import {
  Activity,
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  Folder,
  House,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { ViewProps } from "../../plugin-sdk";
import { getPathBaseName } from "../../web/path-utils";
import { usePluginCtx } from "../../web/plugin-host/react";
import { RunningSessionsContext, runningGroups } from "./sessions";

const iconButton =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-[var(--deck-fg-muted)] hover:bg-[var(--deck-surface-subtle)] hover:text-[var(--deck-fg)] focus-visible:outline-2 focus-visible:outline-[var(--deck-accent)]";

export default function RunningSessions({
  fullscreen,
  onToggleFullscreen,
}: ViewProps & { fullscreen?: boolean; onToggleFullscreen?(): void }) {
  const ctx = usePluginCtx();
  const state = useContext(RunningSessionsContext);
  const [query, setQuery] = useState("");
  const groups = useMemo(
    () => (state ? runningGroups(state, query) : []),
    [state, query],
  );
  const count = groups.reduce((n, group) => n + group.rows.length, 0);
  const failed = state?.activity === null;
  const loading = !failed && (!state?.activity || !state.homes.length);
  const incomplete = !failed && !loading && state?.incomplete;
  const filtered = Boolean(query.trim());
  const EmptyIcon = failed
    ? CircleAlert
    : loading
      ? LoaderCircle
      : filtered
        ? Search
        : Activity;

  return (
    <section
      aria-label="Running sessions"
      className="@container flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-[var(--deck-fg)]"
    >
      <div className="shrink-0 px-3 pt-2 pb-2 @max-[13rem]:px-1.5">
        <div className="flex min-h-9 items-center gap-2">
          <h2 className="min-w-0 truncate text-[13px] font-semibold @max-[13rem]:hidden">
            All homes
          </h2>
          {!loading && !failed && !incomplete && (
            <span
              role="status"
              className="inline-flex min-w-0 items-center gap-1.5 text-xs tabular-nums text-[var(--deck-fg-muted)]"
            >
              {count > 0 && (
                <span className="size-1.5 shrink-0 rounded-full bg-[var(--deck-accent)]" />
              )}
              <span className="truncate">
                {count}{" "}
                {filtered ? (count === 1 ? "match" : "matches") : "running"}
              </span>
            </span>
          )}
          <button
            type="button"
            className={iconButton + " ml-auto"}
            title="Refresh running sessions"
            aria-label="Refresh running sessions"
            onClick={state?.refresh}
          >
            <RefreshCw size={14} />
          </button>
        </div>
        {incomplete && (
          <p role="alert" className="py-1 text-xs text-[var(--deck-fg-muted)]">
            Some homes are unavailable. Retrying…
          </p>
        )}
        {!loading && !failed && (count > 0 || query) && (
          <div className="mt-1 flex items-center gap-2 rounded-lg border border-[var(--deck-border)] bg-[var(--deck-bg)] px-2.5 text-[var(--deck-fg-muted)] focus-within:border-[var(--deck-accent)]">
            <Search
              aria-hidden="true"
              size={14}
              className="shrink-0 @max-[11rem]:hidden"
            />
            <input
              aria-label="Search running sessions"
              placeholder="Search sessions, homes or projects"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.stopPropagation();
                  setQuery("");
                }
              }}
              className="h-8 min-w-0 flex-1 bg-transparent text-xs text-[var(--deck-fg)] outline-none placeholder:text-[var(--deck-fg-muted)]"
            />
            {query && (
              <button
                type="button"
                className={iconButton + " -mr-2"}
                aria-label="Clear search"
                onClick={() => setQuery("")}
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 @max-[13rem]:px-1">
        {groups.map(({ home, kind, rows }) => {
          const Icon =
            home.kind === "agent"
              ? Bot
              : home.kind === "llm"
                ? MessageSquare
                : House;
          return (
            <section
              key={home.id}
              aria-label={home.label}
              className="mb-2 last:mb-0"
            >
              <h3
                className="flex items-center gap-2 px-2 py-2 text-xs text-[var(--deck-fg-muted)]"
                title={home.label + " · " + kind}
              >
                <Icon size={14} aria-hidden="true" className="shrink-0" />
                <span className="truncate font-semibold text-[var(--deck-fg)]">
                  {home.label}
                </span>
                <span className="text-[11px] @max-[13rem]:sr-only">{kind}</span>
                <span className="ml-auto text-[11px] tabular-nums">
                  {rows.length}
                </span>
              </h3>
              <ul className="space-y-0.5">
                {rows.map((row) => {
                  const detail = row.cwd ? getPathBaseName(row.cwd) : row.model;
                  return (
                    <li key={row.id}>
                      <button
                        type="button"
                        aria-current={row.current || undefined}
                        disabled={!home.available}
                        title={[
                          row.title,
                          row.cwd,
                          row.title !== row.id && row.id,
                          home.unavailableReason,
                        ]
                          .filter(Boolean)
                          .join("\n")}
                        onClick={() => {
                          if (fullscreen) onToggleFullscreen?.();
                          ctx?.navigate.session(row.threadId, {
                            homeId: home.id,
                            cwd: row.cwd,
                          });
                        }}
                        className="group flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-[var(--deck-surface-subtle)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--deck-accent)] disabled:cursor-not-allowed disabled:opacity-60 aria-current:bg-[color-mix(in_srgb,var(--deck-accent)_12%,transparent)]"
                      >
                        <LoaderCircle
                          aria-hidden="true"
                          size={14}
                          className="shrink-0 text-[var(--deck-accent)] motion-safe:animate-spin"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="line-clamp-2 text-[13px] leading-5 [overflow-wrap:anywhere]">
                            {row.title}
                          </span>
                          {detail && (
                            <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--deck-fg-muted)]">
                              {row.cwd && (
                                <Folder
                                  aria-hidden="true"
                                  size={12}
                                  className="shrink-0"
                                />
                              )}
                              <span className="truncate">{detail}</span>
                            </span>
                          )}
                        </span>
                        {row.current ? (
                          <Check
                            aria-hidden="true"
                            className="shrink-0 text-[var(--deck-accent)]"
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
                    </li>
                  );
                })}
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
                    : "No running sessions"}
            </p>
            {failed ? (
              <button
                type="button"
                className="mt-2 text-[var(--deck-accent)] hover:underline"
                onClick={state?.refresh}
              >
                Try again
              </button>
            ) : (
              !loading && (
                <p className="mt-1">
                  {filtered
                    ? "Try a different title, home or project."
                    : "Active turns and chat replies will appear here automatically."}
                </p>
              )
            )}
          </div>
        )}
      </div>
    </section>
  );
}
