import assert from "node:assert/strict";
import test from "node:test";
import { emptyHomeActivity } from "../../api/home-activity";
import type { CodexHomeDescriptor } from "../../api/storage";
import {
  runningGroups,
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
  sessions: [{ id: "same", display: "Rename helpers", project: "/src/tools" }],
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

test("Running groups live ids in home order and highlights only the full selection", () => {
  const groups = runningGroups(state);
  assert.deepEqual(
    groups.map(({ home, rows }) => [home.id, rows.map((row) => row.threadId)]),
    [
      ["main", ["same"]],
      ["other", ["same", "unindexed"]],
      ["agent:demo", ["demo/foo%2Fbar%201"]],
      ["llm:studio", ["llm:studio/same"]],
    ],
  );
  const rows = groups.flatMap((group) => group.rows);
  assert.deepEqual(
    rows.filter((row) => row.current).map((row) => row.title),
    ["Rename helpers"],
  );
  assert.equal(rows[1].title, "Deploy release");
  assert.equal(rows[2].title, "unindexed");
  for (const { home, rows } of groups.slice(2)) {
    const selected = runningGroups({
      ...state,
      homeId: home.id,
      threadId: rows[0].threadId,
    });
    assert.equal(
      selected.find((group) => group.rows[0].current)?.home.id,
      home.id,
    );
  }
});

test("Running search includes home, project, title and session id without changing the source", () => {
  assert.deepEqual(
    runningGroups(state, " work ").map((g) => g.rows.length),
    [2],
  );
  assert.equal(
    runningGroups(state, "SERVICE")[0].rows[0].title,
    "Deploy release",
  );
  assert.equal(runningGroups(state, "rename")[0].home.id, "main");
  assert.equal(runningGroups(state, "foo/bar")[0].home.id, "agent:demo");
  assert.deepEqual(runningGroups(state, "pending"), []);
  assert.deepEqual(runningGroups({ ...state, activity: null }), []);
  assert.equal(runningGroups(state).length, 4);
});
