import type { Dispatch, SetStateAction } from "react";
import type { WorkflowSummary } from "@codex-deck/api";
import CenteredConfirmDialog from "../../web/components/centered-confirm-dialog";

export interface DeleteWorkflowDialogProps {
  deleteWorkflowTargetData: WorkflowSummary | null;
  deleteWorkflowTargetId: string;
  setDeleteWorkflowTargetId: Dispatch<SetStateAction<string | null>>;
  deletingWorkflow: boolean;
  workflowActionBusy: boolean;
  handleConfirmDeleteWorkflow: (
    options?: { deleteSessions?: boolean | undefined } | undefined,
  ) => Promise<void>;
  workflowDeleteMode: "workflow" | "workflow-and-sessions" | null;
}

export default function DeleteWorkflowDialog({
  deleteWorkflowTargetData,
  deleteWorkflowTargetId,
  setDeleteWorkflowTargetId,
  deletingWorkflow,
  workflowActionBusy,
  handleConfirmDeleteWorkflow,
  workflowDeleteMode,
}: DeleteWorkflowDialogProps) {
  return (
    <CenteredConfirmDialog
      tone="danger"
      title="Delete this workflow?"
      message="This will delete the workflow file, remove mirrored registry and session-index entries, and clean up related codex-deck task worktrees and branches when they belong to this workflow. You can also delete the bound session, scheduler session, and task sessions in the same action."
    >
      <p className="mt-2 break-all text-[11px] text-zinc-500">
        {deleteWorkflowTargetData?.title ?? deleteWorkflowTargetId}
      </p>
      <div className="mt-3 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => setDeleteWorkflowTargetId(null)}
          disabled={deletingWorkflow || workflowActionBusy}
          className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            void handleConfirmDeleteWorkflow();
          }}
          disabled={deletingWorkflow || workflowActionBusy}
          className="h-8 rounded border border-red-600/70 bg-red-700/25 px-3 text-xs text-red-100 transition-colors hover:bg-red-700/35 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {workflowDeleteMode === "workflow"
            ? "Deleting..."
            : "Delete workflow only"}
        </button>
        <button
          type="button"
          onClick={() => {
            void handleConfirmDeleteWorkflow({ deleteSessions: true });
          }}
          disabled={deletingWorkflow || workflowActionBusy}
          className="h-8 rounded border border-red-600/70 bg-red-700/25 px-3 text-xs text-red-100 transition-colors hover:bg-red-700/35 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {workflowDeleteMode === "workflow-and-sessions"
            ? "Deleting..."
            : "Delete workflow + sessions"}
        </button>
      </div>
    </CenteredConfirmDialog>
  );
}
