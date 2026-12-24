import type { Dispatch, SetStateAction } from "react";
import type { CodexReasoningEffort } from "@codex-deck/api";

const TOKEN_COUNT_FORMATTER = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export interface TokenUsageSummary {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface SessionStatusDialogProps {
  setShowStatusModal: Dispatch<SetStateAction<boolean>>;
  effectiveModelLabel: string | null;
  effectiveReasoningEffort: CodexReasoningEffort | null;
  selectedModeLabel: string;
  statusFastModeLabel: string;
  statusProviderRows: { label: string; value: string }[];
  contextWindowText: string;
  contextModelWindow: number | null;
  statusTokenUsage: TokenUsageSummary | null;
  activeComposerSessionData: { project: string } | null;
  activeComposerSessionId: string | null;
}

export default function SessionStatusDialog({
  setShowStatusModal,
  effectiveModelLabel,
  effectiveReasoningEffort,
  selectedModeLabel,
  statusFastModeLabel,
  statusProviderRows,
  contextWindowText,
  contextModelWindow,
  statusTokenUsage,
  activeComposerSessionData,
  activeComposerSessionId,
}: SessionStatusDialogProps) {
  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          setShowStatusModal(false);
        }
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
        <div className="border-b border-zinc-800 px-4 py-3">
          <div className="text-sm font-semibold text-zinc-100">
            Session Status
          </div>
        </div>
        <div className="space-y-2 p-4 text-xs text-zinc-300">
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Model</span>
            <span className="text-right">
              {effectiveModelLabel || "Unavailable"}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Reasoning effort</span>
            <span className="text-right">
              {effectiveReasoningEffort || "Unavailable"}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Collaboration mode</span>
            <span className="text-right">{selectedModeLabel}</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Service tier</span>
            <span className="text-right">{statusFastModeLabel}</span>
          </div>
          {statusProviderRows.map((row) => (
            <div key={row.label} className="flex justify-between gap-3">
              <span className="text-zinc-500">{row.label}</span>
              <span className="max-w-[70%] break-all text-right">
                {row.value}
              </span>
            </div>
          ))}
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Context</span>
            <span className="text-right">{contextWindowText}</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Model context window</span>
            <span className="text-right">
              {typeof contextModelWindow === "number"
                ? TOKEN_COUNT_FORMATTER.format(contextModelWindow)
                : "Unavailable"}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Token usage</span>
            <span className="text-right">
              {statusTokenUsage
                ? `${TOKEN_COUNT_FORMATTER.format(statusTokenUsage.totalTokens)} total (${TOKEN_COUNT_FORMATTER.format(statusTokenUsage.inputTokens)} input + ${TOKEN_COUNT_FORMATTER.format(statusTokenUsage.outputTokens)} output)`
                : "Unavailable"}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Project path</span>
            <span className="max-w-[70%] break-all text-right">
              {activeComposerSessionData?.project || "Unavailable"}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Thread ID</span>
            <span className="max-w-[70%] break-all text-right">
              {activeComposerSessionId || "Unavailable"}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Session ID</span>
            <span className="max-w-[70%] break-all text-right">
              {activeComposerSessionId || "Unavailable"}
            </span>
          </div>
        </div>
        <div className="flex justify-end border-t border-zinc-800 px-4 py-3">
          <button
            type="button"
            onClick={() => setShowStatusModal(false)}
            className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
