import { createContext } from "react";
import type {
  CodexHomeDescriptor,
  HomeActivity,
  HomeActivityResponse,
  OpenSessionDetail,
} from "@codex-deck/api";
import { activityForHome } from "../../web/home-activity";
import { getPathBaseName } from "../../web/path-utils";
import type { PluginClientRegistry } from "../../web/plugin-host/registry";
import { ValueStore } from "../../web/plugin-host/store";
import { sessionKey } from "../agents/types";
import type {
  SessionActions,
  SessionListItem,
  SessionRowExtension,
} from "../sessions/types";
import {
  DEFAULT_SESSION_LIST_VIEW_OPTIONS,
  type SessionListDensity,
  type SessionPendingRequests,
} from "../../web/session-list-model";

export const RUNNING_PANE = "running";

export type Status = OpenSessionDetail["status"];
export type Show = "running" | "open" | "waiting" | "idle";
export const sources = { codex: "Codex", agent: "Agent", llm: "Chat" };
export const statusLabels = {
  running: "Running",
  waiting: "Waiting for you",
  idle: "Idle",
  opening: "Opening",
  stopping: "Stopping",
  error: "Error",
  open: "Open",
} satisfies Record<Status, string>;

export interface SessionView {
  query: string;
  show: Show;
  source: "all" | keyof typeof sources;
  homeId: string;
  project: string;
  groupBy: "home" | "status" | "project";
  density: SessionListDensity;
  collapsed: ReadonlySet<string>;
  limits: ReadonlyMap<string, number>;
  /** Folds made while searching last only for that search. */
  collapsedResults: ReadonlySet<string>;
}

export const defaultView: SessionView = {
  query: "",
  show: "running",
  source: "all",
  homeId: "",
  project: "",
  groupBy: "home",
  density: DEFAULT_SESSION_LIST_VIEW_OPTIONS.density,
  collapsed: new Set(),
  limits: new Map(),
  collapsedResults: new Set(),
};

export type RunningDock = "left" | "primary" | "secondary";

// A home switch remounts the panes. Keep their searches and filters in the
// page's connection scope without writing queries or paths to browser storage.
export function createRunningViews() {
  return {
    left: new ValueStore(defaultView),
    primary: new ValueStore(defaultView),
    secondary: new ValueStore(defaultView),
    stopping: new ValueStore<ReadonlySet<string>>(new Set()),
  };
}

/** A plugin view can outlive the menu and still need its home's services. */
export interface RunningPluginView {
  key: string;
  args?: string;
  scope: { registry: PluginClientRegistry; release(): void };
}

/** Shared with the home picker and both docks, including a split right pane. */
export interface RunningSessionsState {
  homes: readonly CodexHomeDescriptor[];
  activity: HomeActivityResponse["activity"] | null | undefined;
  /** The catalog lookup failed for a home with open sessions. */
  incomplete: boolean;
  homeId: string;
  threadId: string | null;
  sessions: readonly SessionListItem[];
  connectionScope: string;
  /** Bind mutations to the row. Only the selected home has live request counts. */
  codexActions?(row: SessionRow): SessionActions & {
    rename(id: string, name: string): Promise<boolean>;
  };
  pendingRequests?: Readonly<Record<string, SessionPendingRequests>>;
  openPluginView?(view: RunningPluginView): void;
  getRowExtensions?(threadId: string): SessionRowExtension[];
  views: ReturnType<typeof createRunningViews>;
  refresh(): void;
}

export const RunningSessionsContext =
  createContext<RunningSessionsState | null>(null);

function openDetails(summary: HomeActivity): OpenSessionDetail[] {
  if (summary.openDetails) return summary.openDetails;
  // The picker snapshot and older servers only identify running and waiting
  // sessions. Labels can be stale, and an idle count cannot identify a row.
  const hints = new Map(summary.runningDetails?.map((item) => [item.id, item]));
  const waiting = new Set(summary.waiting);
  return [...new Set([...summary.running, ...waiting])].map((id) => ({
    ...hints.get(id),
    id,
    status: waiting.has(id) ? "waiting" : "running",
  }));
}

export function openSessions(state: RunningSessionsState) {
  return state.homes.flatMap((home) => {
    const summary = activityForHome(state.activity, home.id);
    if (!summary?.open) return [];
    const local =
      !home.kind && home.id === state.homeId
        ? new Map(state.sessions.map((item) => [item.id, item]))
        : undefined;
    return openDetails(summary).map(
      ({ id, title, cwd, model, status, createdAt, lastUserMessageAt }) => {
        // The activity feed uses local ids. Navigation and selection use the
        // same keys as the bridge, even when two homes have identical ids.
        const threadId =
          home.kind === "agent"
            ? sessionKey(home.agentId ?? home.id.slice("agent:".length), id)
            : home.kind === "llm"
              ? home.id + "/" + id
              : id;
        const session = local?.get(id);
        // A newly selected home can initially show a placeholder in its list.
        // Keep its indexed title searchable through the switch.
        const display = [session?.display.trim(), title?.trim()].find(
          (text) => text && text !== "(no prompt text)",
        );
        return {
          key: JSON.stringify([home.id, id]),
          session,
          createdAt: session?.createdAt || createdAt,
          timestamp:
            session?.lastUserMessageAt ||
            session?.timestamp ||
            lastUserMessageAt ||
            createdAt ||
            0,
          home,
          id,
          threadId,
          status,
          title: display || id,
          cwd: session?.project || cwd,
          model: model ?? home.model,
          current: state.homeId === home.id && state.threadId === threadId,
        };
      },
    );
  });
}

export type SessionRow = ReturnType<typeof openSessions>[number];

export function filterSessions(rows: readonly SessionRow[], view: SessionView) {
  const query = view.query.trim().toLowerCase();
  const groups = new Map<string, SessionRow[]>();
  const counts = { running: 0, open: 0, waiting: 0, idle: 0 };
  const paths = new Set<string>();
  for (const row of rows) {
    const { home, cwd, status } = row;
    const source = home.kind ?? "codex";
    if (view.source !== "all" && source !== view.source) continue;
    if (view.homeId && home.id !== view.homeId) continue;
    // Keep the project picker stable as a search narrows or a turn ends.
    if (cwd) paths.add(cwd);
    if (view.project && view.project !== cwd) continue;
    if (
      query &&
      ![
        row.title,
        row.id,
        row.threadId,
        cwd,
        row.model,
        home.label,
        home.id,
        sources[source],
      ].some((text) => text?.toLowerCase().includes(query))
    )
      continue;
    counts.open++;
    if (status === "running" || status === "waiting" || status === "idle")
      counts[status]++;
    if (view.show !== "open" && view.show !== status) continue;
    const key =
      view.groupBy === "home"
        ? home.id
        : view.groupBy === "status"
          ? status
          : (cwd ?? "");
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  // A project can temporarily lose its last session. Keep it selectable
  // until the user clears it, and disambiguate equal folder names by path.
  if (view.project) paths.add(view.project);
  const names = new Map<string, number>();
  for (const path of paths) {
    const name = getPathBaseName(path);
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  const projects = new Map(
    [...paths]
      .map((path) => {
        const name = getPathBaseName(path);
        return [path, names.get(name) === 1 ? name : path] as const;
      })
      .sort((a, b) => a[1].localeCompare(b[1])),
  );
  return { groups, counts, projects };
}
