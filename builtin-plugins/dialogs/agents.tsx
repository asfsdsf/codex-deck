import type { Dispatch, SetStateAction } from "react";
import { Activity } from "lucide-react";
import type {
  CodexAgentAction,
  CodexAgentWaitConfig,
  CodexThreadSummary,
} from "@codex-deck/api";
import { CircleDot } from "lucide-react";
import { Circle } from "lucide-react";
import { ExternalLink } from "lucide-react";
import { Send } from "lucide-react";
import { Clock3 } from "lucide-react";
import { OctagonX } from "lucide-react";

export interface AgentActivityEntry {
  id: string;
  timestamp: number;
  label: string;
  detail: string | null;
  tone: "info" | "success" | "warning";
}

function formatThreadStatus(status: CodexThreadSummary["status"]): string {
  switch (status) {
    case "active":
      return "active";
    case "idle":
      return "idle";
    case "systemError":
      return "system error";
    case "notLoaded":
      return "not loaded";
    default:
      return "unknown";
  }
}

export interface AgentsDialogProps {
  setShowAgentPicker: Dispatch<SetStateAction<boolean>>;
  setAgentPickerRootThreadId: Dispatch<SetStateAction<string | null>>;
  setSelectedAgentThreadId: Dispatch<SetStateAction<string | null>>;
  agentPickerRootThreadId: string | null;
  loadingAgentThreads: boolean;
  agentThreads: CodexThreadSummary[];
  agentThreadsError: string | null;
  selectedAgentThreadId: string | null;
  handleInspectAgentThread: (thread: CodexThreadSummary) => void;
  selectedAgentThread: CodexThreadSummary | null;
  handleOpenAgentTranscript: (thread: CodexThreadSummary) => void;
  agentActionDraft: string;
  setAgentActionDraft: Dispatch<SetStateAction<string>>;
  agentActionBusy: CodexAgentAction | null;
  handleAgentAction: (action: CodexAgentAction) => Promise<boolean>;
  agentWaitConfig: CodexAgentWaitConfig;
  agentWaitTimeoutMs: string;
  setAgentWaitTimeoutMs: Dispatch<SetStateAction<string>>;
  selectedAgentActivity: AgentActivityEntry[];
}

export default function AgentsDialog({
  setShowAgentPicker,
  setAgentPickerRootThreadId,
  setSelectedAgentThreadId,
  agentPickerRootThreadId,
  loadingAgentThreads,
  agentThreads,
  agentThreadsError,
  selectedAgentThreadId,
  handleInspectAgentThread,
  selectedAgentThread,
  handleOpenAgentTranscript,
  agentActionDraft,
  setAgentActionDraft,
  agentActionBusy,
  handleAgentAction,
  agentWaitConfig,
  agentWaitTimeoutMs,
  setAgentWaitTimeoutMs,
  selectedAgentActivity,
}: AgentsDialogProps) {
  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          setShowAgentPicker(false);
          setAgentPickerRootThreadId(null);
          setSelectedAgentThreadId(null);
        }
      }}
    >
      <div className="w-full max-w-4xl rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
        <div className="border-b border-zinc-800 px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <div className="text-sm font-semibold text-zinc-100">
              Multi-agents
            </div>
            <Activity className="h-4 w-4 text-cyan-300" />
          </div>
          <div className="mt-1 text-xs text-zinc-400">
            Descendants of {agentPickerRootThreadId || "the selected thread"}.
          </div>
        </div>
        <div className="grid max-h-[min(70vh,44rem)] min-h-0 gap-4 overflow-y-auto p-4 md:grid-cols-[minmax(0,1fr)_minmax(18rem,0.85fr)]">
          <div className="min-w-0 space-y-2">
            {loadingAgentThreads ? (
              <div className="rounded border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-400">
                Loading agent threads...
              </div>
            ) : agentThreads.length === 0 ? (
              <div className="rounded border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-400">
                {agentThreadsError || "No agents available yet."}
              </div>
            ) : (
              agentThreads.map((thread) => {
                const label =
                  thread.name?.trim() ||
                  thread.agentNickname?.trim() ||
                  thread.preview.trim() ||
                  thread.threadId;
                const subtitleParts = [
                  thread.agentRole?.trim() || null,
                  thread.agentNickname?.trim() || null,
                  formatThreadStatus(thread.status),
                  thread.canAcceptDirectInput === false
                    ? "parent-controlled"
                    : null,
                ].filter((value): value is string => !!value);
                const isCurrent = selectedAgentThreadId === thread.threadId;

                return (
                  <button
                    key={thread.threadId}
                    type="button"
                    onClick={() => handleInspectAgentThread(thread)}
                    className={`w-full rounded border px-3 py-2 text-left transition-colors ${
                      isCurrent
                        ? "border-blue-500/50 bg-blue-500/20 text-blue-100"
                        : "border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:bg-zinc-800/80"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate text-sm">{label}</span>
                      {isCurrent ? (
                        <CircleDot className="h-4 w-4 shrink-0" />
                      ) : (
                        <Circle className="h-4 w-4 shrink-0 text-zinc-600" />
                      )}
                    </div>
                    <div className="mt-1 text-[11px] text-zinc-400">
                      {subtitleParts.join(" | ")}
                    </div>
                    <div className="mt-1 break-all text-[11px] text-zinc-500">
                      {thread.agentPath || thread.threadId}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className="min-w-0 rounded border border-zinc-800 bg-zinc-950/45 p-3">
            {!selectedAgentThread ? (
              <div className="flex min-h-48 items-center justify-center text-center text-xs text-zinc-500">
                Select an agent to inspect activity or send a parent-mediated
                action.
              </div>
            ) : (
              <>
                <div className="border-b border-zinc-800 pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-zinc-100">
                        {selectedAgentThread.name?.trim() ||
                          selectedAgentThread.agentNickname?.trim() ||
                          "Sub-agent"}
                      </div>
                      <div className="mt-1 break-all font-mono text-[11px] text-cyan-300">
                        {selectedAgentThread.agentPath ||
                          selectedAgentThread.threadId}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-[11px] text-zinc-400">
                        {formatThreadStatus(selectedAgentThread.status)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          handleOpenAgentTranscript(selectedAgentThread)
                        }
                        className="inline-flex h-7 items-center gap-1 rounded border border-cyan-700/60 bg-cyan-700/20 px-2 text-[11px] text-cyan-100 transition-colors hover:bg-cyan-700/30"
                        title="Open the sub-agent transcript"
                      >
                        <ExternalLink
                          aria-hidden="true"
                          className="h-3.5 w-3.5"
                        />
                        Open transcript
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 text-[11px] text-zinc-500">
                    Parent: {selectedAgentThread.parentThreadId || "unknown"}
                  </div>
                  {selectedAgentThread.canAcceptDirectInput === false && (
                    <div className="mt-2 text-[11px] text-amber-300">
                      Parent-controlled. Direct input is disabled.
                    </div>
                  )}
                </div>

                <div className="mt-3 space-y-2">
                  <textarea
                    value={agentActionDraft}
                    onChange={(event) =>
                      setAgentActionDraft(event.target.value)
                    }
                    rows={3}
                    placeholder="Message or follow-up task for this agent"
                    className="w-full resize-y rounded border border-zinc-700 bg-zinc-900 px-2.5 py-2 text-xs text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-cyan-500/70"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={agentActionBusy !== null}
                      onClick={() => void handleAgentAction("send_message")}
                      className="inline-flex h-8 items-center justify-center gap-1.5 rounded border border-cyan-700/60 bg-cyan-700/25 px-2 text-xs text-cyan-100 hover:bg-cyan-700/35 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send message
                    </button>
                    <button
                      type="button"
                      disabled={agentActionBusy !== null}
                      onClick={() => void handleAgentAction("followup_task")}
                      className="inline-flex h-8 items-center justify-center gap-1.5 rounded border border-blue-700/60 bg-blue-700/25 px-2 text-xs text-blue-100 hover:bg-blue-700/35 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Follow up
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <Clock3 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    <input
                      type="number"
                      min={agentWaitConfig.minTimeoutMs}
                      max={agentWaitConfig.maxTimeoutMs}
                      step={1000}
                      value={agentWaitTimeoutMs}
                      onChange={(event) =>
                        setAgentWaitTimeoutMs(event.target.value)
                      }
                      aria-label="Wait timeout in milliseconds"
                      className="h-8 min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 text-xs text-zinc-100 outline-none focus:border-cyan-500/70"
                    />
                    <button
                      type="button"
                      disabled={agentActionBusy !== null}
                      onClick={() => void handleAgentAction("wait")}
                      className="inline-flex h-8 items-center gap-1.5 rounded border border-zinc-700 bg-zinc-800 px-2.5 text-xs text-zinc-200 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Clock3 className="h-3.5 w-3.5" />
                      Wait
                    </button>
                    <button
                      type="button"
                      disabled={agentActionBusy !== null}
                      onClick={() => void handleAgentAction("interrupt_agent")}
                      className="inline-flex h-8 items-center gap-1.5 rounded border border-amber-700/60 bg-amber-700/20 px-2.5 text-xs text-amber-100 hover:bg-amber-700/30 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <OctagonX className="h-3.5 w-3.5" />
                      Interrupt
                    </button>
                  </div>
                </div>

                <div className="mt-4">
                  <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-500">
                    Recent activity
                  </div>
                  {selectedAgentActivity.length === 0 ? (
                    <div className="text-xs text-zinc-600">
                      No live activity received yet.
                    </div>
                  ) : (
                    <div className="max-h-36 space-y-1.5 overflow-y-auto">
                      {[...selectedAgentActivity].reverse().map((entry) => (
                        <div
                          key={entry.id}
                          className="text-[11px] text-zinc-400"
                        >
                          <span
                            className={
                              entry.tone === "warning"
                                ? "text-amber-300"
                                : entry.tone === "success"
                                  ? "text-emerald-300"
                                  : "text-cyan-300"
                            }
                          >
                            {entry.label}
                          </span>
                          {entry.detail ? ` · ${entry.detail}` : ""}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
        <div className="flex justify-end border-t border-zinc-800 px-4 py-3">
          <button
            type="button"
            onClick={() => {
              setShowAgentPicker(false);
              setAgentPickerRootThreadId(null);
              setSelectedAgentThreadId(null);
            }}
            className="h-8 rounded border border-zinc-700 bg-zinc-800/80 px-3 text-xs text-zinc-200 transition-colors hover:bg-zinc-700/80"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
