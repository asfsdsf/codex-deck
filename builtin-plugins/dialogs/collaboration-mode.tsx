import type { Dispatch, SetStateAction } from "react";
import { CircleDot } from "lucide-react";
import { Circle } from "lucide-react";

export interface CollaborationModeDialogProps {
  modePickerOptions: { mode: string; label: string }[];
  selectedModeKey: string;
  handleSelectCollaborationMode: (mode: string) => void;
  setShowCollabModePicker: Dispatch<SetStateAction<boolean>>;
}

export default function CollaborationModeDialog({
  modePickerOptions,
  selectedModeKey,
  handleSelectCollaborationMode,
  setShowCollabModePicker,
}: CollaborationModeDialogProps) {
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center">
      <div className="w-full max-w-md rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
        <div className="border-b border-zinc-800 px-4 py-3">
          <div className="text-sm font-semibold text-zinc-100">
            Collaboration Mode
          </div>
          <div className="mt-1 text-xs text-zinc-400">
            Choose the mode used for the next message.
          </div>
        </div>
        <div className="max-h-72 space-y-2 overflow-y-auto p-4">
          {modePickerOptions.map((option) => {
            const isSelected = selectedModeKey === option.mode;
            return (
              <button
                key={option.mode}
                type="button"
                onClick={() => handleSelectCollaborationMode(option.mode)}
                className={`flex w-full items-center justify-between rounded border px-3 py-2 text-left text-sm transition-colors ${
                  isSelected
                    ? "border-blue-500/50 bg-blue-500/20 text-blue-100"
                    : "border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:bg-zinc-800/80"
                }`}
              >
                <span>{option.label}</span>
                {isSelected ? (
                  <CircleDot className="h-4 w-4" />
                ) : (
                  <Circle className="h-4 w-4 text-zinc-600" />
                )}
              </button>
            );
          })}
        </div>
        <div className="flex justify-end border-t border-zinc-800 px-4 py-3">
          <button
            type="button"
            onClick={() => setShowCollabModePicker(false)}
            className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
