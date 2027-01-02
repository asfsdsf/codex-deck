import type { SessionStatus } from "./session-status";

export type SessionListGroupBy = "project" | "date" | "none";
export type SessionListSortBy = "activity" | "created";
export type SessionListShow =
  | "all"
  | "unread"
  | "running"
  | "waiting"
  | "draft"
  | "failed";
export type SessionListDensity = "compact" | "comfortable";
/** Which left-pane list: Codex sessions, chat conversations, terminals or workflows. */
export type SessionListKind =
  | "session"
  | "conversation"
  | "terminal"
  | "workflow";

export interface SessionListViewOptions {
  groupBy: SessionListGroupBy;
  sortBy: SessionListSortBy;
  show: SessionListShow;
  density: SessionListDensity;
  /** Also list side chats that live inside their parent conversation. */
  includeSideChats: boolean;
}

export const DEFAULT_SESSION_LIST_VIEW_OPTIONS: SessionListViewOptions = {
  groupBy: "project",
  sortBy: "activity",
  show: "all",
  density: "compact",
  includeSideChats: false,
};

export const SESSION_LIST_VIEW_STORAGE_KEY = "codex-deck:session-list-view:v1";
export const SESSION_LIST_COLLAPSED_STORAGE_KEY =
  "codex-deck:session-list-collapsed:v1";
export const SESSION_PINS_STORAGE_KEY = "codex-deck:session-pins:v1";
const MAIN_CODEX_HOME_ID = "main";

export interface SessionListKindSpec {
  viewStorageKey: string;
  collapsedStorageKey: string;
  pinsStorageKey: string;
  defaultGroupBy?: SessionListGroupBy;
  /** Sort choices, the default first; with one the choice is not offered. */
  sortBy: readonly SessionListSortBy[];
  /** Show filters, "all" first; with only "all" the filter is not offered. */
  show: readonly SessionListShow[];
  /** Whether rows can be side chats that live inside another conversation. */
  sideChats: boolean;
}

export const SESSION_LIST_KINDS: Record<SessionListKind, SessionListKindSpec> =
  {
    session: {
      viewStorageKey: SESSION_LIST_VIEW_STORAGE_KEY,
      collapsedStorageKey: SESSION_LIST_COLLAPSED_STORAGE_KEY,
      pinsStorageKey: SESSION_PINS_STORAGE_KEY,
      sortBy: ["activity", "created"],
      show: ["all", "unread", "running", "waiting"],
      sideChats: true,
    },
    conversation: {
      viewStorageKey: "codex-deck:conversation-list-view:v1",
      collapsedStorageKey: "codex-deck:conversation-list-collapsed:v1",
      pinsStorageKey: "codex-deck:conversation-pins:v1",
      defaultGroupBy: "none",
      sortBy: ["activity"],
      show: ["all", "running"],
      sideChats: false,
    },
    // A terminal only knows when it started.
    terminal: {
      viewStorageKey: "codex-deck:terminal-list-view:v1",
      collapsedStorageKey: "codex-deck:terminal-list-collapsed:v1",
      pinsStorageKey: "codex-deck:terminal-pins:v1",
      sortBy: ["created"],
      show: ["all"],
      sideChats: false,
    },
    workflow: {
      viewStorageKey: "codex-deck:workflow-list-view:v1",
      collapsedStorageKey: "codex-deck:workflow-list-collapsed:v1",
      pinsStorageKey: "codex-deck:workflow-pins:v1",
      sortBy: ["activity", "created"],
      show: ["all", "running", "draft", "failed"],
      sideChats: false,
    },
  };

export const SESSION_LIST_SHOW_LABELS: Record<SessionListShow, string> = {
  all: "All",
  unread: "Unread",
  running: "Running",
  waiting: "Waiting",
  draft: "Draft",
  failed: "Failed",
};

/** The defaults a kind starts from, before anything is stored. */
export function getDefaultSessionListViewOptions(
  kind: SessionListKind = "session",
): SessionListViewOptions {
  return {
    ...DEFAULT_SESSION_LIST_VIEW_OPTIONS,
    groupBy: SESSION_LIST_KINDS[kind].defaultGroupBy ?? "project",
    sortBy: SESSION_LIST_KINDS[kind].sortBy[0],
  };
}

/** Sessions a project group shows before "Show more". */
/**
 * A session title without the page context the browser side panel appends
 * to its messages (`<browser_context>…`, possibly cut off by truncation).
 * Matches normalizeDisplayText in api/storage/runtime.ts.
 */
export function withoutBrowserContext(text: string): string {
  return text
    .replace(/<browser_context>[\s\S]*?(?:<\/browser_context>|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export const SESSION_GROUP_INITIAL_LIMIT = 5;
export const SESSION_GROUP_SHOW_MORE_STEP = 10;
/** Running, waiting, unread and selected rows this deep stay visible. */
export const SESSION_GROUP_PROMINENT_SCAN_LIMIT = 50;

type ReadableStorage = Pick<Storage, "getItem">;
type WritableStorage = Pick<Storage, "setItem">;

function defaultStorage(): Storage | null {
  return typeof window === "undefined" ? null : window.localStorage;
}

function pickOption<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === "string" &&
    (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function readSessionListViewOptions(
  storage?: ReadableStorage | null,
  kind: SessionListKind = "session",
): SessionListViewOptions {
  const target = storage ?? defaultStorage();
  const spec = SESSION_LIST_KINDS[kind];
  const defaults = getDefaultSessionListViewOptions(kind);
  try {
    const raw = target?.getItem(spec.viewStorageKey);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ...defaults };
    }
    const value = parsed as Record<string, unknown>;
    return {
      groupBy: pickOption(
        value.groupBy,
        ["project", "date", "none"],
        defaults.groupBy,
      ),
      sortBy: pickOption(value.sortBy, spec.sortBy, defaults.sortBy),
      show: pickOption(value.show, spec.show, defaults.show),
      density: pickOption(
        value.density,
        ["compact", "comfortable"],
        defaults.density,
      ),
      includeSideChats:
        spec.sideChats && typeof value.includeSideChats === "boolean"
          ? value.includeSideChats
          : defaults.includeSideChats,
    };
  } catch {
    return { ...defaults };
  }
}

export function persistSessionListViewOptions(
  options: SessionListViewOptions,
  storage?: WritableStorage | null,
  kind: SessionListKind = "session",
): void {
  try {
    (storage ?? defaultStorage())?.setItem(
      SESSION_LIST_KINDS[kind].viewStorageKey,
      JSON.stringify(options),
    );
  } catch {
    // Storage can be full or disabled; the options still apply in memory.
  }
}

function readStringList(
  storage: ReadableStorage | null | undefined,
  key: string,
): string[] {
  try {
    const raw = (storage ?? defaultStorage())?.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? [
          ...new Set(
            parsed
              .filter((item): item is string => typeof item === "string")
              .map((item) => item.trim())
              .filter(Boolean),
          ),
        ]
      : [];
  } catch {
    return [];
  }
}

function writeStringList(
  storage: WritableStorage | null | undefined,
  key: string,
  values: readonly string[],
): void {
  try {
    (storage ?? defaultStorage())?.setItem(key, JSON.stringify(values));
  } catch {
    // Storage can be full or disabled; the state still applies in memory.
  }
}

export function readCollapsedSessionGroups(
  storage?: ReadableStorage | null,
  kind: SessionListKind = "session",
): string[] {
  return readStringList(storage, SESSION_LIST_KINDS[kind].collapsedStorageKey);
}

export function persistCollapsedSessionGroups(
  keys: readonly string[],
  storage?: WritableStorage | null,
  kind: SessionListKind = "session",
): void {
  writeStringList(storage, SESSION_LIST_KINDS[kind].collapsedStorageKey, keys);
}

export type PinnedListKind = SessionListKind | "running";

export function getSessionPinsStorageKey(
  homeId = MAIN_CODEX_HOME_ID,
  kind: PinnedListKind = "session",
): string {
  const base =
    kind === "running"
      ? "codex-deck:running-pins:v1"
      : SESSION_LIST_KINDS[kind].pinsStorageKey;
  return homeId === MAIN_CODEX_HOME_ID
    ? base
    : `${base}:${encodeURIComponent(homeId)}`;
}

export function readPinnedSessionIds(
  storage?: ReadableStorage | null,
  homeId = MAIN_CODEX_HOME_ID,
  kind: PinnedListKind = "session",
): string[] {
  return readStringList(storage, getSessionPinsStorageKey(homeId, kind));
}

export function persistPinnedSessionIds(
  ids: readonly string[],
  storage?: WritableStorage | null,
  homeId = MAIN_CODEX_HOME_ID,
  kind: PinnedListKind = "session",
): void {
  writeStringList(storage, getSessionPinsStorageKey(homeId, kind), ids);
}

export function togglePinnedSessionId(
  ids: readonly string[],
  sessionId: string,
): string[] {
  return ids.includes(sessionId)
    ? ids.filter((id) => id !== sessionId)
    : [sessionId, ...ids];
}

export interface SessionListModelItem {
  id: string;
  display: string;
  /** Absolute project path; groups fall back to projectName without it. */
  project?: string;
  projectName: string;
  /**
   * Main repository directory when `project` is inside a linked Git worktree.
   * In project group mode, this project is nested under `worktreeParent`.
   */
  worktreeParent?: string;
  createdAt?: number;
  lastUserMessageAt?: number;
  timestamp: number;
  /**
   * Position in a source that orders its sessions without giving times (an
   * agent's list, newest first): it breaks ties between equal times.
   */
  listOrder?: number;
}

function compareListOrder(a?: number, b?: number): number {
  return a === undefined || b === undefined ? 0 : a - b;
}

function finiteTime(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/** Time of the latest user message, the session's last activity. */
export function getSessionActivityTime(session: SessionListModelItem): number {
  return (
    finiteTime(session.lastUserMessageAt) ??
    finiteTime(session.timestamp) ??
    finiteTime(session.createdAt) ??
    0
  );
}

export function getSessionCreatedTime(session: SessionListModelItem): number {
  return finiteTime(session.createdAt) ?? getSessionActivityTime(session);
}

export function getSessionSortTime(
  session: SessionListModelItem,
  sortBy: SessionListSortBy,
): number {
  return sortBy === "created"
    ? getSessionCreatedTime(session)
    : getSessionActivityTime(session);
}

/** Newest first; equal times keep the source's order, then order by ID. */
export function sortSessionsForList<T extends SessionListModelItem>(
  sessions: readonly T[],
  sortBy: SessionListSortBy,
): T[] {
  return [...sessions].sort(
    (a, b) =>
      getSessionSortTime(b, sortBy) - getSessionSortTime(a, sortBy) ||
      compareListOrder(a.listOrder, b.listOrder) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export type SessionListGroupKind = "pinned" | "project" | "date" | "all";

export interface SessionListGroup<T> {
  key: string;
  kind: SessionListGroupKind;
  label: string;
  /** Absolute project path of a project group. */
  project?: string;
  /** Main repository path when this group is a nested Git worktree sub-group. */
  parentProject?: string;
  /** Newest sort time among the group's sessions (and nested children), or 0 when none. */
  time: number;
  sessions: T[];
  /** Linked Git worktree sub-groups nested under a main repository project group. */
  children?: SessionListGroup<T>[];
}

/** Total sessions in a group, including any nested Git worktree sub-groups. */
export function countGroupSessions<T>(group: SessionListGroup<T>): number {
  let total = group.sessions.length;
  if (group.children) {
    for (const child of group.children) {
      total += countGroupSessions(child);
    }
  }
  return total;
}

/** Whether a session matches `projectFilter` directly or via its main Git repository. */
export function matchesSessionProjectFilter(
  session: Pick<SessionListModelItem, "project" | "worktreeParent">,
  projectFilter: string | null | undefined,
): boolean {
  if (!projectFilter) return true;
  return (
    session.project === projectFilter ||
    session.worktreeParent === projectFilter
  );
}

export const PINNED_SESSION_GROUP_KEY = "pinned";
export const ALL_SESSIONS_GROUP_KEY = "all";

function splitPath(path: string): string[] {
  return path.split(/[\\/]+/).filter(Boolean);
}

/**
 * Labels projects by folder name, adding parent folders only where two
 * projects would otherwise share a label.
 */
export function getProjectGroupLabels(
  projects: ReadonlyArray<{ project: string; projectName: string }>,
): Map<string, string> {
  const unique = new Map<string, string>();
  for (const { project, projectName } of projects) {
    if (!unique.has(project)) unique.set(project, projectName);
  }
  const segmentsByProject = new Map(
    [...unique].map(([project, name]) => {
      const segments = splitPath(project);
      return [project, segments.length ? segments : [name || project]];
    }),
  );
  const labels = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const [project, name] of unique) {
    const base = name || segmentsByProject.get(project)!.at(-1) || project;
    labels.set(project, base);
    byName.set(base, [...(byName.get(base) ?? []), project]);
  }
  for (const projects of byName.values()) {
    if (projects.length < 2) continue;
    const longest = Math.max(
      ...projects.map((project) => segmentsByProject.get(project)!.length),
    );
    for (let depth = 2; depth <= longest; depth += 1) {
      const suffixes = projects.map((project) =>
        segmentsByProject.get(project)!.slice(-depth).join("/"),
      );
      if (new Set(suffixes).size === suffixes.length || depth === longest) {
        projects.forEach((project, index) =>
          labels.set(project, suffixes[index] || project),
        );
        break;
      }
    }
  }
  return labels;
}

export type SessionDateBucket =
  | "today"
  | "yesterday"
  | "week"
  | "month"
  | "older";

export const SESSION_DATE_BUCKET_LABELS: Record<SessionDateBucket, string> = {
  today: "Today",
  yesterday: "Yesterday",
  week: "Previous 7 days",
  month: "Previous 30 days",
  older: "Older",
};

const DAY_MS = 86_400_000;

export function getSessionDateBucket(
  time: number,
  now: number,
): SessionDateBucket {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const startOfToday = today.getTime();
  if (time >= startOfToday) return "today";
  if (time >= startOfToday - DAY_MS) return "yesterday";
  if (time >= startOfToday - 7 * DAY_MS) return "week";
  if (time >= startOfToday - 30 * DAY_MS) return "month";
  return "older";
}

export interface BuildSessionListGroupsOptions {
  groupBy: SessionListGroupBy;
  sortBy: SessionListSortBy;
  pinnedIds?: ReadonlySet<string>;
  now?: number;
}

/**
 * Splits sessions into the groups the list renders. Pinned sessions lead in
 * their own group; every group and the sessions inside it are newest first by
 * the chosen sort time, and a group's time is its newest session's time.
 */
export function buildSessionListGroups<T extends SessionListModelItem>(
  sessions: readonly T[],
  options: BuildSessionListGroupsOptions,
): SessionListGroup<T>[] {
  const { groupBy, sortBy, pinnedIds } = options;
  const sorted = sortSessionsForList(sessions, sortBy);
  const pinned = pinnedIds?.size
    ? sorted.filter((session) => pinnedIds.has(session.id))
    : [];
  const rest = pinned.length
    ? sorted.filter((session) => !pinnedIds!.has(session.id))
    : sorted;
  const groupTime = (members: readonly T[]) =>
    members.length ? getSessionSortTime(members[0], sortBy) : 0;

  const groups: SessionListGroup<T>[] = [];
  if (pinned.length) {
    groups.push({
      key: PINNED_SESSION_GROUP_KEY,
      kind: "pinned",
      label: "Pinned",
      time: groupTime(pinned),
      sessions: pinned,
    });
  }

  if (groupBy === "project") {
    const members = new Map<string, T[]>();
    const projectNames = new Map<string, string>();
    const rawParentByProject = new Map<string, string>();
    for (const session of rest) {
      const project = session.project?.trim() || session.projectName || "";
      let list = members.get(project);
      if (!list) {
        list = [];
        members.set(project, list);
        projectNames.set(project, session.projectName);
      }
      list.push(session);
      const parent = session.worktreeParent?.trim();
      if (parent && parent !== project && !rawParentByProject.has(project)) {
        rawParentByProject.set(project, parent);
      }
    }

    const resolveRootParent = (project: string): string | null => {
      let current = rawParentByProject.get(project);
      if (!current) return null;
      const visited = new Set<string>([project]);
      while (current) {
        if (visited.has(current)) return null;
        visited.add(current);
        const next = rawParentByProject.get(current);
        if (!next) return current;
        current = next;
      }
      return null;
    };

    const topProjects = new Set<string>();
    const childrenByParent = new Map<string, string[]>();
    for (const project of members.keys()) {
      const parent = resolveRootParent(project);
      if (parent) {
        topProjects.add(parent);
        const childList = childrenByParent.get(parent);
        if (childList) childList.push(project);
        else childrenByParent.set(parent, [project]);
      } else {
        topProjects.add(project);
      }
    }

    const topLabels = getProjectGroupLabels(
      [...topProjects].map((project) => ({
        project,
        projectName:
          projectNames.get(project) ?? splitPath(project).at(-1) ?? project,
      })),
    );

    const groupLeadOrder = (group: {
      time: number;
      sessions: readonly T[];
      children?: readonly SessionListGroup<T>[];
    }): number | undefined => {
      let best: number | undefined;
      const consider = (candidate: T | undefined) => {
        if (!candidate || candidate.listOrder === undefined) return;
        if (getSessionSortTime(candidate, sortBy) !== group.time) return;
        if (best === undefined || candidate.listOrder < best) {
          best = candidate.listOrder;
        }
      };
      consider(group.sessions[0]);
      if (group.children) {
        for (const child of group.children) {
          consider(child.sessions[0]);
        }
      }
      return best;
    };

    const projectGroups = [...topProjects].map(
      (project): SessionListGroup<T> => {
        const directSessions = members.get(project) ?? [];
        const childProjects = childrenByParent.get(project) ?? [];
        let children: SessionListGroup<T>[] | undefined;
        if (childProjects.length > 0) {
          const parentBaseName =
            projectNames.get(project) || splitPath(project).at(-1) || project;
          const childLabels = getProjectGroupLabels([
            { project, projectName: parentBaseName },
            ...childProjects.map((childProject) => ({
              project: childProject,
              projectName: projectNames.get(childProject) ?? "",
            })),
          ]);
          children = childProjects.map((childProject): SessionListGroup<T> => {
            const childSessions = members.get(childProject) ?? [];
            return {
              key: `project:${childProject}`,
              kind: "project",
              label: childLabels.get(childProject) || "No project",
              ...(childProject ? { project: childProject } : {}),
              ...(project ? { parentProject: project } : {}),
              time: groupTime(childSessions),
              sessions: childSessions,
            };
          });
          children.sort(
            (a, b) =>
              b.time - a.time ||
              compareListOrder(
                a.sessions[0]?.listOrder,
                b.sessions[0]?.listOrder,
              ) ||
              a.label.localeCompare(b.label) ||
              a.key.localeCompare(b.key),
          );
        }
        const time = Math.max(
          groupTime(directSessions),
          ...(children ? children.map((child) => child.time) : []),
        );
        return {
          key: `project:${project}`,
          kind: "project",
          label: topLabels.get(project) || "No project",
          ...(project ? { project } : {}),
          time,
          sessions: directSessions,
          ...(children ? { children } : {}),
        };
      },
    );
    projectGroups.sort(
      (a, b) =>
        b.time - a.time ||
        compareListOrder(groupLeadOrder(a), groupLeadOrder(b)) ||
        a.label.localeCompare(b.label) ||
        a.key.localeCompare(b.key),
    );
    groups.push(...projectGroups);
  } else if (groupBy === "date") {
    const now = options.now ?? Date.now();
    const buckets = new Map<SessionDateBucket, T[]>();
    for (const session of rest) {
      const bucket = getSessionDateBucket(
        getSessionSortTime(session, sortBy),
        now,
      );
      const list = buckets.get(bucket);
      if (list) list.push(session);
      else buckets.set(bucket, [session]);
    }
    for (const bucket of Object.keys(
      SESSION_DATE_BUCKET_LABELS,
    ) as SessionDateBucket[]) {
      const list = buckets.get(bucket);
      if (!list?.length) continue;
      groups.push({
        key: `date:${bucket}`,
        kind: "date",
        label: SESSION_DATE_BUCKET_LABELS[bucket],
        time: groupTime(list),
        sessions: list,
      });
    }
  } else if (rest.length) {
    groups.push({
      key: ALL_SESSIONS_GROUP_KEY,
      kind: "all",
      label: pinned.length ? "Sessions" : "",
      time: groupTime(rest),
      sessions: rest,
    });
  }
  return groups;
}

/**
 * Rows a limited group shows: at least `limit`, extended so that the last
 * prominent row within the scan limit stays visible.
 */
export function getGroupVisibleCount<T>(
  sessions: readonly T[],
  limit: number,
  isProminent: (session: T) => boolean,
): number {
  let needed = Math.min(limit, sessions.length);
  const scanEnd = Math.min(sessions.length, SESSION_GROUP_PROMINENT_SCAN_LIMIT);
  for (let index = scanEnd - 1; index >= needed; index -= 1) {
    if (isProminent(sessions[index])) {
      needed = index + 1;
      break;
    }
  }
  return needed;
}

export interface SessionPendingRequests {
  approvals: number;
  questions: number;
}

export type SessionRowState =
  | { kind: "waiting"; label: "Approval" | "Answer"; title: string }
  | { kind: "running" }
  | { kind: "unread" }
  /** A workflow that stopped on a failure. */
  | { kind: "failed" }
  /** A workflow that has not started yet. */
  | { kind: "draft" }
  | { kind: "idle" };

// Reuse the simple states across filters, group counts and memoized rows.
const IDLE = Object.freeze({ kind: "idle" });
const RUNNING = Object.freeze({ kind: "running" });
const UNREAD = Object.freeze({ kind: "unread" });

/** Waiting outranks running, which outranks an unread finished turn. */
export function getSessionRowState(
  status: SessionStatus | undefined,
  pending: SessionPendingRequests | undefined,
): SessionRowState {
  if (pending && pending.approvals > 0) {
    return {
      kind: "waiting",
      label: "Approval",
      title:
        pending.approvals === 1
          ? "Waiting for approval"
          : `Waiting for ${pending.approvals} approvals`,
    };
  }
  if (pending && pending.questions > 0) {
    return {
      kind: "waiting",
      label: "Answer",
      title:
        pending.questions === 1
          ? "Waiting for your answer"
          : `Waiting for ${pending.questions} answers`,
    };
  }
  if (status === "running") return RUNNING;
  if (status === "unreviewed") return UNREAD;
  return IDLE;
}

export function matchesSessionListShow(
  state: SessionRowState,
  show: SessionListShow,
): boolean {
  switch (show) {
    case "all":
      return true;
    case "unread":
      return state.kind === "unread";
    case "running":
      return state.kind === "running";
    case "waiting":
      return state.kind === "waiting";
    case "draft":
      return state.kind === "draft";
    case "failed":
      return state.kind === "failed";
  }
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Compact age such as "now", "5m", "3h", "2d", "3w", "4mo" or "2y". */
export function formatCompactRelativeTime(time: number, now: number): string {
  if (!Number.isFinite(time) || time <= 0) return "";
  const diff = Math.max(0, now - time);
  if (diff < MINUTE_MS) return "now";
  if (diff < HOUR_MS) return `${Math.floor(diff / MINUTE_MS)}m`;
  if (diff < DAY_MS) return `${Math.floor(diff / HOUR_MS)}h`;
  if (diff < 7 * DAY_MS) return `${Math.floor(diff / DAY_MS)}d`;
  if (diff < 60 * DAY_MS) return `${Math.floor(diff / (7 * DAY_MS))}w`;
  if (diff < 365 * DAY_MS) return `${Math.floor(diff / (30 * DAY_MS))}mo`;
  return `${Math.floor(diff / (365 * DAY_MS))}y`;
}

export function formatAbsoluteSessionTime(time: number): string {
  if (!Number.isFinite(time) || time <= 0) return "Unknown";
  return new Date(time).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Shortens a home-rooted path to `~`, e.g. `/Users/me/app` to `~/app`. */
export function abbreviateHomePath(path: string): string {
  return path.replace(
    /^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/,
    "~",
  );
}

export interface PendingRequestIds {
  approvals: string[];
  questions: string[];
}

export type PendingRequestIdsByThread = Record<string, PendingRequestIds>;

/** Applies one pending/resolved server request to the per-thread ID sets. */
export function applyPendingRequestChange(
  current: PendingRequestIdsByThread,
  change: {
    kind: "approval" | "question";
    threadId: string;
    requestId: string;
    pending: boolean;
  },
): PendingRequestIdsByThread {
  const field = change.kind === "approval" ? "approvals" : "questions";
  const entry = current[change.threadId] ?? { approvals: [], questions: [] };
  const present = entry[field].includes(change.requestId);
  if (present === change.pending) return current;
  const nextEntry = {
    ...entry,
    [field]: change.pending
      ? [...entry[field], change.requestId]
      : entry[field].filter((id) => id !== change.requestId),
  };
  const next = { ...current };
  if (nextEntry.approvals.length || nextEntry.questions.length) {
    next[change.threadId] = nextEntry;
  } else {
    delete next[change.threadId];
  }
  return next;
}

export function countPendingRequests(
  byThread: PendingRequestIdsByThread,
): Record<string, SessionPendingRequests> {
  return Object.fromEntries(
    Object.entries(byThread).map(([threadId, ids]) => [
      threadId,
      { approvals: ids.approvals.length, questions: ids.questions.length },
    ]),
  );
}
