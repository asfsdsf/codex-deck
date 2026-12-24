import type { Dispatch, SetStateAction } from "react";
import type { TerminalSummary } from "@codex-deck/api";
import CenteredConfirmDialog from "../../web/components/centered-confirm-dialog";

export interface DeleteTerminalDialogProps {
  deleteTerminalTargetData: TerminalSummary | null;
  deleteTerminalTargetId: string;
  setDeleteTerminalTargetId: Dispatch<SetStateAction<string | null>>;
  deletingTerminal: boolean;
  handleConfirmDeleteTerminal: (
    options?: { deleteBoundSession?: boolean | undefined } | undefined,
  ) => Promise<void>;
  terminalDeleteMode: "terminal" | "terminal-and-session" | null;
}

export default function DeleteTerminalDialog({
  deleteTerminalTargetData,
  deleteTerminalTargetId,
  setDeleteTerminalTargetId,
  deletingTerminal,
  handleConfirmDeleteTerminal,
  terminalDeleteMode,
}: DeleteTerminalDialogProps) {
  return (
    <CenteredConfirmDialog
      tone="danger"
      title="Terminate this terminal?"
      message={
        deleteTerminalTargetData?.boundSessionId?.trim()
          ? "This will terminate the terminal process and remove it from the shared terminal list. You can also delete its bound session in the same action."
          : "This will terminate the terminal process and remove it from the shared terminal list."
      }
    >
      <p className="mt-2 break-all text-[11px] text-zinc-500">
        {deleteTerminalTargetData?.cwd ?? deleteTerminalTargetId}
      </p>
      {deleteTerminalTargetData?.boundSessionId?.trim() ? (
        <p className="mt-2 break-all text-[11px] text-zinc-500">
          Bound session: {deleteTerminalTargetData.boundSessionId.trim()}
        </p>
      ) : null}
      <div className="mt-3 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => setDeleteTerminalTargetId(null)}
          disabled={deletingTerminal}
          className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            void handleConfirmDeleteTerminal();
          }}
          disabled={deletingTerminal}
          className="h-8 rounded border border-red-600/70 bg-red-700/25 px-3 text-xs text-red-100 transition-colors hover:bg-red-700/35 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {terminalDeleteMode === "terminal"
            ? "Terminating..."
            : deleteTerminalTargetData?.boundSessionId?.trim()
              ? "Terminate only"
              : "Terminate"}
        </button>
        {deleteTerminalTargetData?.boundSessionId?.trim() ? (
          <button
            type="button"
            onClick={() => {
              void handleConfirmDeleteTerminal({
                deleteBoundSession: true,
              });
            }}
            disabled={deletingTerminal}
            className="h-8 rounded border border-red-600/70 bg-red-700/25 px-3 text-xs text-red-100 transition-colors hover:bg-red-700/35 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {terminalDeleteMode === "terminal-and-session"
              ? "Terminating..."
              : "Terminate + delete bound session"}
          </button>
        ) : null}
      </div>
    </CenteredConfirmDialog>
  );
}
