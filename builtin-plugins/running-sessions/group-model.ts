import { getPathBaseName } from "../../web/path-utils";
import {
  getSessionRowState,
  getGroupVisibleCount,
  SESSION_GROUP_INITIAL_LIMIT,
  type SessionRowState,
  type SessionListGroup,
} from "../../web/session-list-model";
import type { SessionListItem, SessionStatusOrigin } from "../sessions/types";
import {
  sources,
  statusLabels,
  type RunningSessionsState,
  type SessionRow as OpenRow,
  type SessionView,
} from "./sessions";

function describeRow(
  row: OpenRow,
  view: SessionView,
  state: RunningSessionsState,
  agentUnread?: (agentId: string) => ReadonlySet<string>,
) {
  const { home, status, id, cwd } = row;
  const local = state.homeId === home.id;
  const actions =
    !home.kind && home.available ? state.codexActions?.(row) : undefined;
  const origin: SessionStatusOrigin | undefined =
    home.kind === "llm"
      ? undefined
      : home.kind === "agent"
        ? {
            kind: "agent",
            homeId: home.id,
            agentId: home.agentId ?? home.id.slice("agent:".length),
          }
        : { kind: "codex", homeId: home.id };
  const details = [
    view.show === "open" && view.groupBy !== "status" && statusLabels[status],
    view.groupBy !== "home" && home.label,
    cwd ? view.groupBy !== "project" && getPathBaseName(cwd) : row.model,
  ]
    .filter(Boolean)
    .join(" · ");
  const session: SessionListItem = {
    ...row.session,
    id,
    display: row.title,
    project: cwd,
    projectName: details,
    createdAt: row.createdAt,
    timestamp: row.timestamp,
    held: true,
    hoverDetails: [
      ...(row.session?.hoverDetails ?? []),
      home.label + " · " + sources[home.kind ?? "codex"],
      ...(status === "running" || status === "waiting"
        ? []
        : [statusLabels[status]]),
      ...(row.model ? ["Model: " + row.model] : []),
      ...(home.unavailableReason ? [home.unavailableReason] : []),
    ],
  };
  if (origin?.kind === "agent") {
    const unread = agentUnread?.(origin.agentId).has(row.threadId);
    session.readReceipt = unread ? "unread" : "read";
    if (unread) session.status = "unreviewed";
  }
  const pending = local && !home.kind ? state.pendingRequests?.[id] : undefined;
  const rowState: SessionRowState =
    status === "waiting"
      ? pending?.approvals || pending?.questions
        ? getSessionRowState(undefined, pending)
        : {
            kind: "waiting",
            label: home.kind === "agent" ? "Approval" : "Answer",
            title: "Waiting for you",
          }
      : status === "error"
        ? { kind: "failed" }
        : getSessionRowState(
            status === "running"
              ? "running"
              : session.status === "unreviewed"
                ? "unreviewed"
                : undefined,
            undefined,
          );
  return {
    row,
    session,
    state: rowState,
    origin,
    local,
    actions,
    selected: row.current,
    extensions:
      local && origin ? (state.getRowExtensions?.(row.threadId) ?? []) : [],
    kind:
      home.kind === "llm" ? ("conversation" as const) : ("session" as const),
  };
}

export type ListRow = ReturnType<typeof describeRow> & { pinned: boolean };

/** Adapt the filtered activity feed to the Codex list's headers and rows. */
export function buildRunningGroups(
  state: RunningSessionsState,
  view: SessionView,
  groups: ReadonlyMap<string, OpenRow[]>,
  projects: ReadonlyMap<string, string>,
  pinnedKeys: ReadonlySet<string>,
  agentUnread?: (agentId: string) => ReadonlySet<string>,
) {
  const folds = view.query.trim() ? "collapsedResults" : "collapsed";
  // Keep handlers and previews tied to the full home/session pair. Only the
  // source home's list, clipboard and plugin calls use a local session ID.
  const visible = new Map<string, ListRow>();
  const sections = Array.from(groups, ([id, items]) => {
    const first = items[0];
    const byProject = view.groupBy === "project";
    const key = JSON.stringify([view.groupBy, id]);
    const collapsed = view[folds].has(key);
    const label = byProject
      ? projects.get(id) || "No project"
      : view.groupBy === "home"
        ? first.home.label
        : statusLabels[first.status];
    const aggregate = {
      running: 0,
      waiting: 0,
      failed: 0,
      unread: 0,
    };
    const rows = items.map((item): ListRow => {
      const data = describeRow(item, view, state, agentUnread);
      const kind = data.state.kind;
      if (kind !== "idle" && kind !== "draft") aggregate[kind]++;
      return {
        ...data,
        pinned: pinnedKeys.has(item.key),
      };
    });
    rows.sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        b.row.timestamp - a.row.timestamp,
    );
    const group: SessionListGroup<SessionListItem> = {
      key,
      kind: byProject && id ? "project" : "all",
      label,
      project: byProject && id ? id : undefined,
      time: rows.reduce((time, item) => Math.max(time, item.row.timestamp), 0),
      sessions: rows.map((item) => item.session),
    };
    const localProject =
      !!group.project && rows.every((item) => item.local && !!item.actions);
    const limit = view.limits.get(key) ?? SESSION_GROUP_INITIAL_LIMIT;
    const limitGroup =
      Boolean(group.project) && view.show === "open" && !view.query.trim();
    const count = limitGroup
      ? Math.max(
          getGroupVisibleCount(
            rows,
            limit,
            (item) =>
              item.pinned ||
              item.state.kind !== "idle" ||
              item.row.status !== "idle",
          ),
          rows.findIndex((item) => item.selected) + 1,
        )
      : rows.length;
    const shown = collapsed ? [] : rows.slice(0, count);
    for (const item of shown) visible.set(item.row.key, item);
    return {
      group,
      aggregate,
      collapsed,
      localProject,
      shown,
      limit,
      remaining: rows.length - count,
      canShowLess: limitGroup && limit > SESSION_GROUP_INITIAL_LIMIT,
    };
  });
  return { sections, visible, folds } as const;
}
