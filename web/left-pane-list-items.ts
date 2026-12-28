import type {
  TerminalSummary,
  WorkflowStatus,
  WorkflowSummary,
} from "@codex-deck/api";
import type { SessionListItem } from "../builtin-plugins/sessions/types";
import type { SessionRowState } from "./session-list-model";

/** A terminal as a left-pane list row; a terminal only knows when it started. */
export function buildTerminalListItem(
  terminal: TerminalSummary,
): SessionListItem {
  return {
    id: terminal.id,
    display: terminal.firstCommand?.trim() || terminal.display,
    project: terminal.project,
    projectName: terminal.projectName,
    ...(terminal.worktreeParent
      ? { worktreeParent: terminal.worktreeParent }
      : {}),
    createdAt: terminal.timestamp,
    timestamp: terminal.timestamp,
    hoverDetails: [
      `Shell: ${terminal.shell}`,
      ...(terminal.boundSessionId ? ["Has a Codex chat session"] : []),
      ...(terminal.running ? [] : ["Shell not running"]),
    ],
  };
}

const WORKFLOW_STATUS_LABELS: Record<WorkflowStatus, string> = {
  draft: "Draft",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function getWorkflowRowState(status: WorkflowStatus): SessionRowState {
  switch (status) {
    case "running":
      return { kind: "running" };
    case "failed":
      return { kind: "failed" };
    case "draft":
      return { kind: "draft" };
    default:
      return { kind: "idle" };
  }
}

function parseTime(value: string | null): number | undefined {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) && time > 0 ? time : undefined;
}

/**
 * A workflow as a left-pane list row. Its last activity is its last update;
 * running, failed and draft workflows carry a row state, and a workflow with
 * tasks shows how many are done.
 */
export function buildWorkflowListItem(
  workflow: WorkflowSummary,
): SessionListItem {
  const { total, success, running, failed } = workflow.taskCounts;
  const createdAt = parseTime(workflow.createdAt);
  const display = workflow.title.trim() || workflow.id;
  const rowState = getWorkflowRowState(workflow.status);
  const tasks = [
    `${success} of ${total} done`,
    running ? `${running} running` : null,
    failed ? `${failed} failed` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    id: workflow.key,
    display,
    project: workflow.projectRoot,
    projectName: workflow.projectName,
    ...(workflow.worktreeParent
      ? { worktreeParent: workflow.worktreeParent }
      : {}),
    timestamp: parseTime(workflow.updatedAt) ?? createdAt ?? 0,
    ...(createdAt ? { createdAt } : {}),
    rowState,
    ...(total > 0
      ? { badge: { label: `${success}/${total}`, title: `Tasks: ${tasks}` } }
      : {}),
    hoverDetails: [
      // The hover card already names running, failed and draft states.
      ...(rowState.kind === "idle"
        ? [
            `Status: ${WORKFLOW_STATUS_LABELS[workflow.status] ?? workflow.status}`,
          ]
        : []),
      ...(workflow.id !== display ? [`Workflow ID: ${workflow.id}`] : []),
      total > 0 ? `Tasks: ${tasks}` : "No tasks yet",
      ...(workflow.targetBranch
        ? [`Target branch: ${workflow.targetBranch}`]
        : []),
    ],
  };
}

/**
 * The project filter after opening a row in `project`: kept when it already
 * shows that row, cleared when it would hide it.
 */
export function projectFilterShowing(
  filter: string | null,
  project: string | null | undefined,
  worktreeParent?: string | null,
): string | null {
  return filter && project && filter !== project && filter !== worktreeParent
    ? null
    : filter;
}

/** Distinct projects, the one used most recently first. */
export function getProjectsByActivity(
  entries: Iterable<{ project: string | null | undefined; time: number }>,
): string[] {
  const latest = new Map<string, number>();
  for (const { project, time } of entries) {
    const path = project?.trim();
    if (!path) continue;
    const at = Number.isFinite(time) ? time : 0;
    if (at > (latest.get(path) ?? -1)) latest.set(path, at);
  }
  return [...latest].sort((a, b) => b[1] - a[1]).map(([project]) => project);
}
