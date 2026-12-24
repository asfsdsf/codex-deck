import type { Dispatch, SetStateAction } from "react";
import CenteredConfirmDialog from "../../web/components/centered-confirm-dialog";

export interface WorkflowConfirmDialogProps {
  showWorkflowDangerConfirm: {
    action: "merge-apply" | "daemon-stop";
    title: string;
    message: string;
    onConfirm: () => void;
  };
  setShowWorkflowDangerConfirm: Dispatch<
    SetStateAction<{
      action: "merge-apply" | "daemon-stop";
      title: string;
      message: string;
      onConfirm: () => void;
    } | null>
  >;
  workflowActionBusy: boolean;
}

export default function WorkflowConfirmDialog({
  showWorkflowDangerConfirm,
  setShowWorkflowDangerConfirm,
  workflowActionBusy,
}: WorkflowConfirmDialogProps) {
  return (
    <CenteredConfirmDialog
      tone="danger"
      title={showWorkflowDangerConfirm.title}
      message={showWorkflowDangerConfirm.message}
    >
      <div className="mt-3 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => setShowWorkflowDangerConfirm(null)}
          disabled={workflowActionBusy}
          className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            const confirm = showWorkflowDangerConfirm;
            setShowWorkflowDangerConfirm(null);
            confirm?.onConfirm();
          }}
          disabled={workflowActionBusy}
          className="h-8 rounded border border-red-600/70 bg-red-700/25 px-3 text-xs text-red-100 transition-colors hover:bg-red-700/35 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {workflowActionBusy ? "Working..." : "Proceed"}
        </button>
      </div>
    </CenteredConfirmDialog>
  );
}
