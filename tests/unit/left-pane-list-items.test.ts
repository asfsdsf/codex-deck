import assert from "node:assert/strict";
import test from "node:test";
import type { TerminalSummary, WorkflowSummary } from "@codex-deck/api";
import {
  buildTerminalListItem,
  buildWorkflowListItem,
  getProjectsByActivity,
  projectFilterShowing,
} from "../../web/left-pane-list-items";

function terminal(overrides: Partial<TerminalSummary> = {}): TerminalSummary {
  return {
    id: "terminal-a",
    terminalId: "terminal-a",
    boundSessionId: null,
    display: "repo",
    firstCommand: null,
    timestamp: 1_000,
    project: "/work/repo",
    projectName: "repo",
    cwd: "/work/repo",
    shell: "/bin/zsh",
    running: true,
    ...overrides,
  };
}

function workflow(overrides: Partial<WorkflowSummary> = {}): WorkflowSummary {
  return {
    key: "abc--ship-it",
    workflowPath: "/work/repo/.codex-deck/ship-it.json",
    id: "ship-it",
    title: "ship-it",
    status: "draft",
    projectRoot: "/work/repo",
    projectName: "repo",
    targetBranch: "main",
    updatedAt: "2026-12-05T10:00:00.000Z",
    createdAt: "2026-12-04T10:00:00.000Z",
    request: null,
    boundSessionId: null,
    schedulerRunning: false,
    schedulerPendingTrigger: false,
    schedulerLastSessionId: null,
    schedulerThreadId: null,
    schedulerLastReason: null,
    schedulerLastRunAt: null,
    schedulerLastTurnStatus: null,
    maxParallel: 1,
    mergePolicy: null,
    taskCounts: {
      total: 0,
      cancelled: 0,
      failed: 0,
      pending: 0,
      running: 0,
      success: 0,
    },
    recentOutcomes: [],
    ...overrides,
  };
}

test("a terminal row is titled by its first command and dated by its start", () => {
  const item = buildTerminalListItem(
    terminal({ firstCommand: "  pnpm dev ", boundSessionId: "s1" }),
  );
  assert.equal(item.display, "pnpm dev");
  assert.equal(item.project, "/work/repo");
  assert.equal(item.createdAt, 1_000);
  assert.equal(item.timestamp, 1_000);
  assert.equal(item.rowState, undefined);
  assert.deepEqual(item.hoverDetails, [
    "Shell: /bin/zsh",
    "Has a Codex chat session",
  ]);
  assert.equal(
    buildTerminalListItem(terminal({ running: false })).hoverDetails?.at(-1),
    "Shell not running",
  );
  assert.equal(buildTerminalListItem(terminal()).display, "repo");
});

test("a workflow row carries its status, task progress and times", () => {
  const draft = buildWorkflowListItem(workflow());
  assert.equal(draft.id, "abc--ship-it");
  assert.equal(draft.display, "ship-it");
  assert.deepEqual(draft.rowState, { kind: "draft" });
  assert.equal(draft.badge, undefined);
  assert.equal(draft.timestamp, Date.parse("2026-12-05T10:00:00.000Z"));
  assert.equal(draft.createdAt, Date.parse("2026-12-04T10:00:00.000Z"));
  assert.deepEqual(draft.hoverDetails, ["No tasks yet", "Target branch: main"]);

  const failed = buildWorkflowListItem(
    workflow({
      status: "failed",
      title: "Ship it",
      targetBranch: null,
      taskCounts: {
        total: 3,
        cancelled: 0,
        failed: 1,
        pending: 0,
        running: 0,
        success: 2,
      },
    }),
  );
  assert.deepEqual(failed.rowState, { kind: "failed" });
  assert.deepEqual(failed.badge, {
    label: "2/3",
    title: "Tasks: 2 of 3 done · 1 failed",
  });
  assert.deepEqual(failed.hoverDetails, [
    "Workflow ID: ship-it",
    "Tasks: 2 of 3 done · 1 failed",
  ]);

  assert.deepEqual(
    buildWorkflowListItem(workflow({ status: "running" })).rowState,
    { kind: "running" },
  );
  const done = buildWorkflowListItem(
    workflow({ status: "completed", updatedAt: null }),
  );
  assert.deepEqual(done.rowState, { kind: "idle" });
  assert.equal(done.hoverDetails?.[0], "Status: Completed");
  // Without an update time the row falls back to when it was created.
  assert.equal(done.timestamp, Date.parse("2026-12-04T10:00:00.000Z"));
});

test("recent projects are distinct and newest first", () => {
  assert.deepEqual(
    getProjectsByActivity([
      { project: "/a", time: 1 },
      { project: "/b", time: 5 },
      { project: " /a ", time: 9 },
      { project: "", time: 10 },
      { project: undefined, time: 11 },
      { project: "/c", time: Number.NaN },
    ]),
    ["/a", "/b", "/c"],
  );
});

test("opening a row keeps a project filter that shows it and clears one that hides it", () => {
  assert.equal(projectFilterShowing(null, "/a"), null);
  assert.equal(projectFilterShowing("/a", "/a"), "/a");
  assert.equal(projectFilterShowing("/a", "/b"), null);
  assert.equal(projectFilterShowing("/a", "/b", "/a"), "/a");
  assert.equal(projectFilterShowing("/a", null), "/a");
});

test("terminal and workflow rows preserve linked git worktree parents", () => {
  const wtTerminal = buildTerminalListItem(
    terminal({ project: "/work/repo-wt", worktreeParent: "/work/repo" }),
  );
  assert.equal(wtTerminal.worktreeParent, "/work/repo");

  const wtWorkflow = buildWorkflowListItem(
    workflow({ projectRoot: "/work/repo-wt", worktreeParent: "/work/repo" }),
  );
  assert.equal(wtWorkflow.worktreeParent, "/work/repo");
});
