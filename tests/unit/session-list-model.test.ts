import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SESSION_LIST_VIEW_OPTIONS,
  SESSION_LIST_KINDS,
  SESSION_LIST_VIEW_STORAGE_KEY,
  abbreviateHomePath,
  applyPendingRequestChange,
  buildSessionListGroups,
  countGroupSessions,
  countPendingRequests,
  formatCompactRelativeTime,
  getDefaultSessionListViewOptions,
  getGroupVisibleCount,
  getProjectGroupLabels,
  getSessionDateBucket,
  getSessionPinsStorageKey,
  getSessionRowState,
  matchesSessionListShow,
  matchesSessionProjectFilter,
  readCollapsedSessionGroups,
  readPinnedSessionIds,
  readSessionListViewOptions,
  togglePinnedSessionId,
  withoutBrowserContext,
  type SessionListModelItem,
} from "../../web/session-list-model";

test("session titles drop the side panel's page context", () => {
  assert.equal(
    withoutBrowserContext(
      'Summarize this page\n\n<browser_context>\nThe user is chatting from the Codex Deck side panel, looking at tab 7: "Docs".\n</browser_context>',
    ),
    "Summarize this page",
  );
  // A preview cut off inside the block.
  assert.equal(
    withoutBrowserContext("Fill the form <browser_context> The user is chat"),
    "Fill the form",
  );
  assert.equal(withoutBrowserContext("  plain   title "), "plain title");
});

function session(
  id: string,
  project: string,
  activity: number,
  created = activity,
): SessionListModelItem {
  return {
    id,
    display: id,
    project,
    projectName: project.split("/").at(-1) ?? project,
    createdAt: created,
    lastUserMessageAt: activity,
    timestamp: activity,
  };
}

const sessions = [
  session("a1", "/w/alpha", 100, 10),
  session("a2", "/w/alpha", 300, 20),
  session("b1", "/w/beta", 200, 90),
  session("b2", "/w/beta", 150, 80),
  session("c1", "/w/gamma", 50, 50),
];

test("project groups sort by their newest last activity", () => {
  const groups = buildSessionListGroups(sessions, {
    groupBy: "project",
    sortBy: "activity",
  });
  assert.deepEqual(
    groups.map((group) => [group.label, group.time]),
    [
      ["alpha", 300],
      ["beta", 200],
      ["gamma", 50],
    ],
  );
  assert.deepEqual(
    groups[0].sessions.map((item) => item.id),
    ["a2", "a1"],
  );
  assert.deepEqual(
    groups[1].sessions.map((item) => item.id),
    ["b1", "b2"],
  );
});

test("sorting by created time reorders groups, their times and members", () => {
  const groups = buildSessionListGroups(sessions, {
    groupBy: "project",
    sortBy: "created",
  });
  assert.deepEqual(
    groups.map((group) => [group.label, group.time]),
    [
      ["beta", 90],
      ["gamma", 50],
      ["alpha", 20],
    ],
  );
  assert.deepEqual(
    groups[0].sessions.map((item) => item.id),
    ["b1", "b2"],
  );
  assert.deepEqual(
    groups[2].sessions.map((item) => item.id),
    ["a2", "a1"],
  );
});

test("pinned sessions lead in their own group and leave their project", () => {
  const groups = buildSessionListGroups(sessions, {
    groupBy: "project",
    sortBy: "activity",
    pinnedIds: new Set(["a2", "c1"]),
  });
  assert.equal(groups[0].kind, "pinned");
  assert.deepEqual(
    groups[0].sessions.map((item) => item.id),
    ["a2", "c1"],
  );
  assert.deepEqual(
    groups.slice(1).map((group) => [group.label, group.time]),
    [
      ["beta", 200],
      ["alpha", 100],
    ],
  );
});

test("an ungrouped list is one newest-first group", () => {
  const groups = buildSessionListGroups(sessions, {
    groupBy: "none",
    sortBy: "activity",
  });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "");
  assert.deepEqual(
    groups[0].sessions.map((item) => item.id),
    ["a2", "b1", "b2", "a1", "c1"],
  );
});

test("date groups follow the chosen sort time", () => {
  const now = new Date(2026, 10, 27, 15, 0).getTime();
  const today = new Date(2026, 10, 27, 9, 0).getTime();
  const yesterday = new Date(2026, 10, 26, 22, 0).getTime();
  const lastWeek = new Date(2026, 10, 22, 12, 0).getTime();
  const old = new Date(2026, 5, 1).getTime();
  const groups = buildSessionListGroups(
    [
      session("x", "/w/a", today, old),
      session("y", "/w/a", yesterday, yesterday),
      session("z", "/w/b", lastWeek, lastWeek),
    ],
    { groupBy: "date", sortBy: "activity", now },
  );
  assert.deepEqual(
    groups.map((group) => [group.label, group.sessions.map((s) => s.id)]),
    [
      ["Today", ["x"]],
      ["Yesterday", ["y"]],
      ["Previous 7 days", ["z"]],
    ],
  );
  const byCreated = buildSessionListGroups([session("x", "/w/a", today, old)], {
    groupBy: "date",
    sortBy: "created",
    now,
  });
  assert.equal(byCreated[0].label, "Older");
  assert.equal(getSessionDateBucket(now + 1000, now), "today");
});

test("a large date group preserves the source list and the order of tied sessions", () => {
  const now = new Date(2026, 10, 27, 15, 0).getTime();
  const rows = Array.from({ length: 2000 }, (_, listOrder) => ({
    ...session(String(listOrder), "/work", now),
    listOrder,
  }));
  const source = Object.freeze([...rows].reverse());
  const groups = buildSessionListGroups(source, {
    groupBy: "date",
    sortBy: "activity",
    now,
  });
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].sessions, rows);
  assert.equal(groups[0].sessions[0], rows[0]);
});

test("projects sharing a folder name are told apart by parent folders", () => {
  const labels = getProjectGroupLabels([
    { project: "/a/one/app", projectName: "app" },
    { project: "/b/two/app", projectName: "app" },
    { project: "/c/site", projectName: "site" },
  ]);
  assert.equal(labels.get("/a/one/app"), "one/app");
  assert.equal(labels.get("/b/two/app"), "two/app");
  assert.equal(labels.get("/c/site"), "site");
});

test("a limited group extends to its last prominent row", () => {
  const rows = Array.from({ length: 60 }, (_, index) => index);
  assert.equal(
    getGroupVisibleCount(rows, 5, () => false),
    5,
  );
  assert.equal(
    getGroupVisibleCount(rows, 5, (row) => row === 12),
    13,
  );
  assert.equal(
    getGroupVisibleCount(rows, 5, (row) => row === 55),
    5,
  );
  assert.equal(
    getGroupVisibleCount([1, 2], 5, () => false),
    2,
  );
});

test("waiting outranks running, which outranks unread", () => {
  assert.deepEqual(
    getSessionRowState("running", { approvals: 1, questions: 2 }),
    { kind: "waiting", label: "Approval", title: "Waiting for approval" },
  );
  assert.equal(
    getSessionRowState("running", { approvals: 0, questions: 2 }).kind,
    "waiting",
  );
  assert.equal(getSessionRowState("running", undefined).kind, "running");
  assert.equal(getSessionRowState("unreviewed", undefined).kind, "unread");
  assert.equal(getSessionRowState("completed", undefined).kind, "idle");
  assert.equal(
    matchesSessionListShow(
      getSessionRowState("unreviewed", undefined),
      "unread",
    ),
    true,
  );
  assert.equal(
    matchesSessionListShow(
      getSessionRowState("completed", undefined),
      "running",
    ),
    false,
  );
});

test("view options fall back to defaults for unknown stored values", () => {
  const storage = {
    getItem: (key: string) =>
      key === SESSION_LIST_VIEW_STORAGE_KEY
        ? JSON.stringify({ groupBy: "date", sortBy: "bogus", density: 3 })
        : null,
  };
  assert.deepEqual(readSessionListViewOptions(storage), {
    ...DEFAULT_SESSION_LIST_VIEW_OPTIONS,
    groupBy: "date",
  });
  assert.deepEqual(
    readSessionListViewOptions({ getItem: () => "not json" }),
    DEFAULT_SESSION_LIST_VIEW_OPTIONS,
  );
});

test("pins are stored per Codex home and toggled to the front", () => {
  assert.notEqual(getSessionPinsStorageKey(), getSessionPinsStorageKey("work"));
  const storage = {
    getItem: (key: string) =>
      key === getSessionPinsStorageKey("work")
        ? JSON.stringify(["a", "a", 3, " b "])
        : null,
  };
  assert.deepEqual(readPinnedSessionIds(storage, "work"), ["a", "b"]);
  assert.deepEqual(readPinnedSessionIds(storage), []);
  assert.deepEqual(togglePinnedSessionId(["a"], "b"), ["b", "a"]);
  assert.deepEqual(togglePinnedSessionId(["a", "b"], "a"), ["b"]);
});

test("terminal and workflow lists keep their own view options, groups and pins", () => {
  const stored = new Map<string, string>([
    [
      SESSION_LIST_VIEW_STORAGE_KEY,
      JSON.stringify({ groupBy: "date", show: "unread" }),
    ],
    [
      SESSION_LIST_KINDS.workflow.viewStorageKey,
      JSON.stringify({ groupBy: "none", show: "failed", sortBy: "created" }),
    ],
    [
      SESSION_LIST_KINDS.terminal.viewStorageKey,
      JSON.stringify({
        show: "running",
        sortBy: "activity",
        includeSideChats: true,
      }),
    ],
    [SESSION_LIST_KINDS.terminal.collapsedStorageKey, JSON.stringify(["x"])],
  ]);
  const storage = { getItem: (key: string) => stored.get(key) ?? null };

  assert.deepEqual(readSessionListViewOptions(storage), {
    ...DEFAULT_SESSION_LIST_VIEW_OPTIONS,
    groupBy: "date",
    show: "unread",
  });
  assert.deepEqual(readSessionListViewOptions(storage, "workflow"), {
    ...DEFAULT_SESSION_LIST_VIEW_OPTIONS,
    groupBy: "none",
    sortBy: "created",
    show: "failed",
  });
  // Terminals only know when they started and have no status filters.
  assert.deepEqual(readSessionListViewOptions(storage, "terminal"), {
    ...DEFAULT_SESSION_LIST_VIEW_OPTIONS,
    sortBy: "created",
  });
  // A Codex-only filter does not carry over to workflows.
  assert.equal(
    readSessionListViewOptions(
      {
        getItem: (key) =>
          key === SESSION_LIST_KINDS.workflow.viewStorageKey
            ? JSON.stringify({ show: "unread" })
            : null,
      },
      "workflow",
    ).show,
    "all",
  );
  assert.deepEqual(readCollapsedSessionGroups(storage, "terminal"), ["x"]);
  assert.deepEqual(readCollapsedSessionGroups(storage), []);
  assert.notEqual(
    getSessionPinsStorageKey("main", "terminal"),
    getSessionPinsStorageKey("main", "workflow"),
  );
  assert.equal(getSessionPinsStorageKey("main"), getSessionPinsStorageKey());
  assert.match(getSessionPinsStorageKey("work", "workflow"), /:work$/);
});

test("chat conversation lists have independent settings and default to no grouping", () => {
  assert.deepEqual(getDefaultSessionListViewOptions("conversation"), {
    ...DEFAULT_SESSION_LIST_VIEW_OPTIONS,
    groupBy: "none",
    sortBy: "activity",
  });
  assert.notEqual(
    SESSION_LIST_KINDS.conversation.viewStorageKey,
    SESSION_LIST_KINDS.session.viewStorageKey,
  );
  assert.notEqual(
    getSessionPinsStorageKey("llm:provider", "conversation"),
    getSessionPinsStorageKey("llm:provider", "session"),
  );
});

test("draft and failed rows match their show filters", () => {
  assert.equal(matchesSessionListShow({ kind: "failed" }, "failed"), true);
  assert.equal(matchesSessionListShow({ kind: "draft" }, "draft"), true);
  assert.equal(matchesSessionListShow({ kind: "draft" }, "failed"), false);
  assert.equal(matchesSessionListShow({ kind: "failed" }, "all"), true);
});

test("relative times stay compact", () => {
  const now = 1_000_000_000_000;
  assert.equal(formatCompactRelativeTime(now - 10_000, now), "now");
  assert.equal(formatCompactRelativeTime(now - 5 * 60_000, now), "5m");
  assert.equal(formatCompactRelativeTime(now - 3 * 3_600_000, now), "3h");
  assert.equal(formatCompactRelativeTime(now - 2 * 86_400_000, now), "2d");
  assert.equal(formatCompactRelativeTime(now - 21 * 86_400_000, now), "3w");
  assert.equal(formatCompactRelativeTime(now - 120 * 86_400_000, now), "4mo");
  assert.equal(formatCompactRelativeTime(now - 800 * 86_400_000, now), "2y");
  assert.equal(formatCompactRelativeTime(0, now), "");
});

test("pending request events add and resolve per-thread waits", () => {
  let state = applyPendingRequestChange(
    {},
    { kind: "approval", threadId: "t", requestId: "1", pending: true },
  );
  state = applyPendingRequestChange(state, {
    kind: "question",
    threadId: "t",
    requestId: "2",
    pending: true,
  });
  assert.deepEqual(countPendingRequests(state), {
    t: { approvals: 1, questions: 1 },
  });
  assert.equal(
    applyPendingRequestChange(state, {
      kind: "approval",
      threadId: "t",
      requestId: "1",
      pending: true,
    }),
    state,
  );
  state = applyPendingRequestChange(state, {
    kind: "approval",
    threadId: "t",
    requestId: "1",
    pending: false,
  });
  state = applyPendingRequestChange(state, {
    kind: "question",
    threadId: "t",
    requestId: "2",
    pending: false,
  });
  assert.deepEqual(state, {});
});

test("home-rooted paths are shortened to ~", () => {
  assert.equal(abbreviateHomePath("/Users/me/code/app"), "~/code/app");
  assert.equal(abbreviateHomePath("/home/me"), "~");
  assert.equal(abbreviateHomePath("C:\\Users\\me\\app"), "~\\app");
  assert.equal(abbreviateHomePath("/opt/app"), "/opt/app");
});

test("sessions without times keep their source's order, groups too", () => {
  const item = (id: string, project: string, listOrder: number) => ({
    id,
    display: id,
    project,
    projectName: project.split("/").at(-1) ?? project,
    timestamp: 0,
    listOrder,
  });
  const groups = buildSessionListGroups(
    [
      item("a", "/work/zeta", 0),
      item("b", "/work/alpha", 1),
      item("c", "/work/zeta", 2),
    ],
    { groupBy: "project", sortBy: "activity" },
  );
  assert.deepEqual(
    groups.map((group) => [group.label, group.sessions.map((s) => s.id)]),
    [
      ["zeta", ["a", "c"]],
      ["alpha", ["b"]],
    ],
  );
});

test("linked git worktrees nest as child sub-groups under their main repository in project mode", () => {
  const worktreeSession = (
    id: string,
    project: string,
    worktreeParent: string,
    activity: number,
    created = activity,
  ): SessionListModelItem => ({
    ...session(id, project, activity, created),
    worktreeParent,
  });

  const groups = buildSessionListGroups(
    [
      session("main-old", "/w/codex-deck", 100, 10),
      worktreeSession("wt-new", "/w/codex-deck-wt", "/w/codex-deck", 500, 50),
      worktreeSession(
        "wt-managed",
        "/home/me/.codex/worktrees/aadd/codex-deck",
        "/w/codex-deck",
        250,
        40,
      ),
      session("other", "/w/other", 300, 30),
    ],
    { groupBy: "project", sortBy: "activity" },
  );

  // Main repo floats above `other` because its worktree has activity 500.
  assert.deepEqual(
    groups.map((group) => [group.label, group.project, group.time]),
    [
      ["codex-deck", "/w/codex-deck", 500],
      ["other", "/w/other", 300],
    ],
  );
  assert.deepEqual(
    groups[0].sessions.map((s) => s.id),
    ["main-old"],
  );
  assert.equal(countGroupSessions(groups[0]), 3);
  assert.deepEqual(
    groups[0].children?.map((child) => [
      child.label,
      child.project,
      child.parentProject,
      child.time,
      child.sessions.map((s) => s.id),
    ]),
    [
      ["codex-deck-wt", "/w/codex-deck-wt", "/w/codex-deck", 500, ["wt-new"]],
      [
        "aadd/codex-deck",
        "/home/me/.codex/worktrees/aadd/codex-deck",
        "/w/codex-deck",
        250,
        ["wt-managed"],
      ],
    ],
  );
});

test("a main repository with only worktree sessions synthesizes its parent project group", () => {
  const groups = buildSessionListGroups(
    [
      {
        ...session("wt1", "/w/app-feat", 200),
        worktreeParent: "/w/app",
      },
      {
        ...session("wt2", "/w/app-fix", 100),
        worktreeParent: "/w/app",
      },
    ],
    { groupBy: "project", sortBy: "activity" },
  );

  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "app");
  assert.equal(groups[0].project, "/w/app");
  assert.equal(groups[0].time, 200);
  assert.deepEqual(groups[0].sessions, []);
  assert.equal(countGroupSessions(groups[0]), 2);
  assert.deepEqual(
    groups[0].children?.map((child) => child.label),
    ["app-feat", "app-fix"],
  );
});

test("worktree grouping stays flat in date and none modes and respects pins", () => {
  const now = new Date(2026, 10, 27, 15, 0).getTime();
  const rows: SessionListModelItem[] = [
    session("m1", "/w/app", now - 10_000),
    {
      ...session("w1", "/w/app-wt", now - 5_000),
      worktreeParent: "/w/app",
    },
  ];

  const byDate = buildSessionListGroups(rows, {
    groupBy: "date",
    sortBy: "activity",
    now,
  });
  assert.equal(byDate.length, 1);
  assert.equal(byDate[0].children, undefined);
  assert.deepEqual(
    byDate[0].sessions.map((s) => s.id),
    ["w1", "m1"],
  );

  const pinned = buildSessionListGroups(rows, {
    groupBy: "project",
    sortBy: "activity",
    pinnedIds: new Set(["w1"]),
  });
  assert.equal(pinned[0].kind, "pinned");
  assert.deepEqual(
    pinned[0].sessions.map((s) => s.id),
    ["w1"],
  );
  // Once the only worktree session is pinned, no empty child group remains.
  assert.equal(pinned[1].label, "app");
  assert.equal(pinned[1].children, undefined);
});

test("matchesSessionProjectFilter includes a main repository's linked worktrees", () => {
  const main = { project: "/w/app" };
  const wt = { project: "/w/app-wt", worktreeParent: "/w/app" };
  const other = { project: "/w/other" };

  assert.equal(matchesSessionProjectFilter(main, "/w/app"), true);
  assert.equal(matchesSessionProjectFilter(wt, "/w/app"), true);
  assert.equal(matchesSessionProjectFilter(other, "/w/app"), false);

  assert.equal(matchesSessionProjectFilter(main, "/w/app-wt"), false);
  assert.equal(matchesSessionProjectFilter(wt, "/w/app-wt"), true);
  assert.equal(matchesSessionProjectFilter(other, null), true);
});
