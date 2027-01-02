import assert from "node:assert/strict";
import test from "node:test";
import { emptyHomeActivity } from "../../api/home-activity";
import type { CodexHomeDescriptor } from "../../api/storage";
import {
  persistPinnedSessionIds,
  readPinnedSessionIds,
} from "../../web/session-list-model";
import { buildRunningGroups } from "../../builtin-plugins/running-sessions/group-model";
import {
  createRunningViews,
  defaultView,
  filterSessions,
  openSessions,
  type SessionView,
  type RunningSessionsState,
} from "../../builtin-plugins/running-sessions/sessions";

function home(
  id: string,
  label: string,
  kind?: CodexHomeDescriptor["kind"],
): CodexHomeDescriptor {
  return {
    id,
    label,
    kind,
    isMain: id === "main",
    available: true,
    unavailableReason: null,
  };
}

const state: RunningSessionsState = {
  views: createRunningViews(),
  connectionScope: "local",
  homes: [
    home("main", "Main"),
    home("other", "Work"),
    home("idle", "No active turns"),
    home("constructor", "No runtime"),
    { ...home("agent:demo", "Demo", "agent"), agentId: "demo" },
    home("llm:studio", "Studio", "llm"),
  ],
  incomplete: false,
  homeId: "main",
  threadId: "same",
  sessions: [
    {
      id: "same",
      display: "Rename helpers",
      project: "/src/tools",
      projectName: "tools",
      timestamp: 1000,
    },
  ],
  refresh() {},
  activity: {
    main: {
      ...emptyHomeActivity("up"),
      open: 3,
      idle: 1,
      running: ["same"],
      waiting: ["pending"],
    },
    other: {
      ...emptyHomeActivity("up"),
      open: 2,
      running: ["same", "unindexed"],
      runningDetails: [
        { id: "same", title: "Deploy release", cwd: "/src/service" },
        { id: "stale", title: "Finished" },
      ],
    },
    idle: { ...emptyHomeActivity("up"), open: 1, idle: 1 },
    "agent:demo": {
      ...emptyHomeActivity("up"),
      open: 1,
      running: ["foo/bar 1"],
    },
    "llm:studio": { ...emptyHomeActivity(), open: 1, running: ["same"] },
    removed: { ...emptyHomeActivity(), open: 1, running: ["unknown"] },
  },
};

function list(patch: Partial<SessionView> = {}, input = state) {
  return filterSessions(openSessions(input), { ...defaultView, ...patch });
}

test("Running groups live ids in home order and highlights only the full selection", () => {
  const { groups, counts } = list();
  assert.deepEqual(
    Array.from(groups, ([id, rows]) => [id, rows.map((row) => row.threadId)]),
    [
      ["main", ["same"]],
      ["other", ["same", "unindexed"]],
      ["agent:demo", ["demo/foo%2Fbar%201"]],
      ["llm:studio", ["llm:studio/same"]],
    ],
  );
  // An older snapshot can list waiting sessions, but idle counts and stale
  // title hints alone never materialize a row.
  assert.deepEqual(counts, { running: 5, open: 6, waiting: 1, idle: 0 });
  const rows = Array.from(groups.values()).flat();
  assert.deepEqual(
    rows.filter((row) => row.current).map((row) => row.title),
    ["Rename helpers"],
  );
  assert.equal(rows[1].title, "Deploy release");
  assert.equal(rows[2].title, "unindexed");
  for (const { home, threadId } of rows.slice(-2)) {
    const selected = openSessions({ ...state, homeId: home.id, threadId });
    assert.deepEqual(
      selected.filter((row) => row.current).map((row) => row.home.id),
      [home.id],
    );
  }
  assert.deepEqual(openSessions({ ...state, activity: null }), []);
});

test("search covers home, project, title and both local and navigable ids", () => {
  assert.equal(list({ query: " work " }).counts.running, 2);
  assert.equal(
    list({ query: "SERVICE" }).groups.get("other")?.[0].title,
    "Deploy release",
  );
  assert.equal(list({ query: "rename" }).groups.get("main")?.length, 1);
  for (const query of ["foo/bar", "demo/foo%2Fbar%201"])
    assert.equal(list({ query }).groups.get("agent:demo")?.length, 1);
  assert.equal(list({ query: "pending" }).groups.size, 0);
  assert.equal(
    list({ query: "pending", show: "waiting" }).groups.get("main")?.[0].id,
    "pending",
  );
  assert.equal(list().groups.size, 4);
});

test("Running restores pins only on the same connection and leaves the source lists alone", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
  const keys = openSessions(state)
    .filter((row) => row.id === "same")
    .map((row) => row.key);
  persistPinnedSessionIds(["source"], storage, "main");
  persistPinnedSessionIds(keys, storage, "local", "running");
  assert.deepEqual(readPinnedSessionIds(storage, "local", "running"), keys);
  assert.deepEqual(readPinnedSessionIds(storage, "remote", "running"), []);
  assert.deepEqual(readPinnedSessionIds(storage, "main"), ["source"]);
  assert.deepEqual(
    readPinnedSessionIds(storage, "llm:studio", "conversation"),
    [],
  );
});

test("mixed groups keep pins, plugins, requests and selection scoped to the owning home", () => {
  const calls: string[] = [];
  const input: RunningSessionsState = {
    ...state,
    pendingRequests: { pending: { approvals: 2, questions: 0 } },
    codexActions: (row) => ({
      rename: async () => true,
      onArchiveSession: (id) => calls.push(row.home.id + ":" + id),
    }),
    getRowExtensions(id) {
      calls.push(id);
      return [];
    },
  };
  const view: SessionView = { ...defaultView, show: "open", groupBy: "status" };
  const { groups, projects } = list(view, input);
  const { sections, visible } = buildRunningGroups(
    input,
    view,
    groups,
    projects,
    new Set([JSON.stringify(["other", "same"])]),
    (agentId) => new Set([agentId + "/foo%2Fbar%201"]),
  );
  const running = sections.find(({ group }) => group.label === "Running")!;
  assert.equal(running.aggregate.running, 5);
  assert.equal(running.shown[0].session.display, "Deploy release");
  assert.deepEqual(
    [...visible.values()]
      .filter(({ session }) => session.id === "same")
      .map(({ row, pinned, actions, selected }) => [
        row.home.id,
        pinned,
        Boolean(actions),
        selected,
      ]),
    [
      ["other", true, true, false],
      ["main", false, true, true],
      ["llm:studio", false, false, false],
    ],
  );
  const agent = running.shown.find((item) => item.origin?.kind === "agent")!;
  assert.equal(agent.session.readReceipt, "unread");
  assert.equal(agent.actions, undefined);
  running.shown[0].actions?.onArchiveSession?.("same");
  assert.deepEqual(calls, ["same", "pending", "other:same"]);
  assert.deepEqual(sections[1].shown[0].state, {
    kind: "waiting",
    title: "Waiting for 2 approvals",
    label: "Approval",
  });
});

test("project groups show recent sessions, keep the selected row visible and reveal folded search results", () => {
  const openDetails = Array.from({ length: 9 }, (_, i) => ({
    id: "task-" + i,
    cwd: "/src/tools",
    lastUserMessageAt: i + 1,
    status: "idle" as const,
  }));
  const input = {
    ...state,
    threadId: "task-2",
    activity: {
      main: { ...emptyHomeActivity("up"), open: 9, idle: 9, openDetails },
    },
  };
  const groupFor = (patch: Partial<SessionView> = {}) => {
    const view: SessionView = {
      ...defaultView,
      show: "open",
      groupBy: "project",
      ...patch,
    };
    const { groups, projects } = list(view, input);
    return buildRunningGroups(input, view, groups, projects, new Set())
      .sections[0];
  };
  const initial = groupFor();
  assert.equal(initial.group.time, 9);
  assert.equal(initial.shown[0].session.id, "task-8");
  assert.equal(initial.shown.at(-1)?.selected, true);
  assert.equal(initial.remaining, 2);
  const limits = new Map([[initial.group.key, 15]]);
  assert.equal(groupFor({ limits }).shown.length, 9);
  assert.equal(groupFor({ limits }).canShowLess, true);
  const collapsed = new Set([initial.group.key]);
  assert.equal(groupFor({ collapsed }).shown.length, 0);
  assert.equal(groupFor({ collapsed, query: "tools" }).shown.length, 9);
  assert.equal(
    groupFor({ collapsedResults: collapsed, query: "tools" }).shown.length,
    0,
  );
});

test("All open includes held transitions once, with independent status, source, home and full path filters", () => {
  const input: RunningSessionsState = {
    ...state,
    activity: {
      main: {
        ...emptyHomeActivity("up"),
        open: 5,
        idle: 1,
        waiting: ["pending"],
        running: ["same"],
        openDetails: [
          { id: "same", status: "running" },
          {
            id: "pending",
            title: "Review",
            status: "waiting",
            cwd: "/lib/tools",
          },
          { id: "finished", status: "idle", cwd: "/src/tools" },
          { id: "unloading", status: "stopping" },
          { id: "failed", status: "error" },
        ],
      },
      "agent:demo": {
        ...emptyHomeActivity("up"),
        open: 2,
        openDetails: [
          { id: "loading", status: "opening" },
          { id: "queued", status: "open" },
        ],
      },
      "llm:studio": {
        ...emptyHomeActivity(),
        open: 1,
        running: ["same"],
        openDetails: [
          {
            id: "same",
            title: "Translate",
            model: "Custom-Model",
            status: "running",
          },
        ],
      },
    },
  };
  const all = (patch: Partial<SessionView> = {}) =>
    list({ show: "open", ...patch }, input);
  assert.deepEqual(all().counts, { running: 2, waiting: 1, idle: 1, open: 8 });
  assert.equal(all({ source: "agent" }).counts.open, 2);
  assert.equal(
    all({ source: "codex", show: "idle" }).groups.get("main")?.[0].id,
    "finished",
  );
  assert.equal(
    all({ homeId: "llm:studio", query: "custom-model" }).counts.open,
    1,
  );
  assert.equal(all({ groupBy: "status" }).groups.get("running")?.length, 2);
  assert.deepEqual([...all().projects.values()], ["/lib/tools", "/src/tools"]);
  assert.equal(all({ groupBy: "project" }).groups.get("/src/tools")?.length, 2);
  assert.deepEqual(all({ homeId: "main", project: "/lib/tools" }).counts, {
    running: 0,
    waiting: 1,
    idle: 0,
    open: 1,
  });
  assert.equal(
    all({ project: "/removed/path" }).projects.has("/removed/path"),
    true,
  );
  assert.equal(all({ project: "/removed/path" }).groups.size, 0);
  assert.equal(all({ query: "unmatched" }).projects.size, 2);
});
