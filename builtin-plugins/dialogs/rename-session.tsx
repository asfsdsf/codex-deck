import { AiInputButton } from "../../web/ai/ai-button";
import type { Dispatch, SetStateAction } from "react";

export interface RenameSessionDialogProps {
  renamingSession: boolean;
  setShowRenameModal: Dispatch<SetStateAction<boolean>>;
  renameDraft: string;
  setRenameDraft: Dispatch<SetStateAction<string>>;
  handleConfirmRename: () => Promise<void>;
}

export default function RenameSessionDialog({
  renamingSession,
  setShowRenameModal,
  renameDraft,
  setRenameDraft,
  handleConfirmRename,
}: RenameSessionDialogProps) {
  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
      onClick={(event) => {
        if (event.target !== event.currentTarget || renamingSession) {
          return;
        }
        setShowRenameModal(false);
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
        <div className="border-b border-zinc-800 px-4 py-3">
          <div className="text-sm font-semibold text-zinc-100">
            Rename Thread
          </div>
        </div>
        <div className="p-4">
          <div className="relative">
            <input
              aria-label="Thread name"
              value={renameDraft}
              onChange={(event) => {
                setRenameDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || renamingSession) {
                  return;
                }
                event.preventDefault();
                void handleConfirmRename();
              }}
              disabled={renamingSession}
              autoFocus
              placeholder="Enter a new thread name"
              className="w-full rounded border border-zinc-700 bg-zinc-900/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none"
            />
            <AiInputButton field="thread-name" replace={setRenameDraft} />
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-zinc-800 px-4 py-3">
          <button
            type="button"
            onClick={() => {
              setShowRenameModal(false);
            }}
            disabled={renamingSession}
            className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              void handleConfirmRename();
            }}
            disabled={renamingSession}
            className="h-8 rounded border border-blue-600/70 bg-blue-600/30 px-3 text-xs text-blue-100 transition-colors hover:bg-blue-600/40 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {renamingSession ? "Renaming..." : "Rename"}
          </button>
        </div>
      </div>
    </div>
  );
}
