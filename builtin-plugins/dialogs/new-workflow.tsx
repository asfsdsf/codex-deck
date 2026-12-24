import type { Dispatch, SetStateAction } from "react";
import type { ConversationMessage } from "@codex-deck/api";
import type { StrictTaskCreateImportedDraft } from "../../web/workflow-chat-session";
import LatestSessionMessageBox from "../../web/components/latest-session-message-box";

export interface NewWorkflowDialogProps {
  workflowActionBusy: boolean;
  isWorkflowCreateImportedDraftReview: boolean;
  closeWorkflowCreateModal: (
    options?: { resetFields?: boolean | undefined } | undefined,
  ) => void;
  setWorkflowCreateMode: Dispatch<SetStateAction<"chat" | "manual">>;
  workflowCreateMode: "chat" | "manual";
  isWorkflowCreateChatWaiting: boolean;
  workflowCreateWaitingDotCount: number;
  workflowCreateChatInput: string;
  setWorkflowCreateChatInput: Dispatch<SetStateAction<string>>;
  handleAbortWorkflowCreateChat: () => Promise<void>;
  handleSendWorkflowCreateChatMessage: () => Promise<boolean>;
  workflowCreateChatPreviewMessage: ConversationMessage | null;
  workflowCreateChatSessionId: string | null;
  workflowCreateChatPendingTurnId: string | null;
  handleFilePathLinkClick: (href: string) => boolean;
  workflowCreateImportedDraft: StrictTaskCreateImportedDraft | null;
  workflowCreateTitle: string;
  setWorkflowCreateTitle: Dispatch<SetStateAction<string>>;
  workflowCreateRequest: string;
  setWorkflowCreateRequest: Dispatch<SetStateAction<string>>;
  workflowCreateId: string;
  setWorkflowCreateId: Dispatch<SetStateAction<string>>;
  workflowCreateTargetBranch: string;
  setWorkflowCreateTargetBranch: Dispatch<SetStateAction<string>>;
  workflowCreateTaskCount: string;
  setWorkflowCreateTaskCount: Dispatch<SetStateAction<string>>;
  workflowCreateMaxParallel: string;
  setWorkflowCreateMaxParallel: Dispatch<SetStateAction<string>>;
  workflowCreateTasksJson: string;
  setWorkflowCreateTasksJson: Dispatch<SetStateAction<string>>;
  workflowCreateSequential: boolean;
  setWorkflowCreateSequential: Dispatch<SetStateAction<boolean>>;
  handleCreateWorkflow: () => Promise<boolean>;
}

export default function NewWorkflowDialog({
  workflowActionBusy,
  isWorkflowCreateImportedDraftReview,
  closeWorkflowCreateModal,
  setWorkflowCreateMode,
  workflowCreateMode,
  isWorkflowCreateChatWaiting,
  workflowCreateWaitingDotCount,
  workflowCreateChatInput,
  setWorkflowCreateChatInput,
  handleAbortWorkflowCreateChat,
  handleSendWorkflowCreateChatMessage,
  workflowCreateChatPreviewMessage,
  workflowCreateChatSessionId,
  workflowCreateChatPendingTurnId,
  handleFilePathLinkClick,
  workflowCreateImportedDraft,
  workflowCreateTitle,
  setWorkflowCreateTitle,
  workflowCreateRequest,
  setWorkflowCreateRequest,
  workflowCreateId,
  setWorkflowCreateId,
  workflowCreateTargetBranch,
  setWorkflowCreateTargetBranch,
  workflowCreateTaskCount,
  setWorkflowCreateTaskCount,
  workflowCreateMaxParallel,
  setWorkflowCreateMaxParallel,
  workflowCreateTasksJson,
  setWorkflowCreateTasksJson,
  workflowCreateSequential,
  setWorkflowCreateSequential,
  handleCreateWorkflow,
}: NewWorkflowDialogProps) {
  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/55 p-4 sm:items-center"
      onClick={(event) => {
        if (
          event.target !== event.currentTarget ||
          workflowActionBusy ||
          isWorkflowCreateImportedDraftReview
        ) {
          return;
        }
        closeWorkflowCreateModal({ resetFields: true });
      }}
    >
      <div className="flex h-[min(40rem,calc(100vh-2rem))] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900/95 shadow-2xl backdrop-blur">
        <div className="border-b border-zinc-800 px-4 py-3">
          <div className="text-sm font-semibold text-zinc-100">
            New Workflow
          </div>
          <div className="mt-1 text-xs text-zinc-400">
            Create a codex-deck-flow workflow in the current repository.
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setWorkflowCreateMode("chat")}
              disabled={workflowActionBusy}
              className={`rounded border px-3 py-1.5 text-xs transition-colors ${
                workflowCreateMode === "chat"
                  ? "border-cyan-500/70 bg-cyan-600/20 text-cyan-100"
                  : "border-zinc-700 bg-zinc-900/70 text-zinc-300 hover:bg-zinc-800/80"
              } disabled:cursor-not-allowed disabled:opacity-50`}
            >
              Chat to create workflow
            </button>
            <button
              type="button"
              onClick={() => setWorkflowCreateMode("manual")}
              disabled={workflowActionBusy}
              className={`rounded border px-3 py-1.5 text-xs transition-colors ${
                workflowCreateMode === "manual"
                  ? "border-cyan-500/70 bg-cyan-600/20 text-cyan-100"
                  : "border-zinc-700 bg-zinc-900/70 text-zinc-300 hover:bg-zinc-800/80"
              } disabled:cursor-not-allowed disabled:opacity-50`}
            >
              Manually create workflow
            </button>
          </div>
        </div>
        {workflowCreateMode === "chat" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2 text-xs leading-relaxed text-zinc-300">
              Chat with codex-deck-flow to draft a workflow.
            </div>
            <label className="space-y-1 text-xs text-zinc-400">
              <span>Message</span>
              {isWorkflowCreateChatWaiting ? (
                <div
                  aria-live="polite"
                  className="flex h-28 w-full items-start rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100"
                >
                  <div className="workflow-create-waiting-content flex items-center gap-2.5 pt-0.5">
                    <span className="thinking-dot shrink-0" />
                    <span className="text-zinc-200">
                      {`Waiting for codex-deck-flow reply and creating workflow${".".repeat(workflowCreateWaitingDotCount)}`}
                    </span>
                  </div>
                </div>
              ) : (
                <textarea
                  value={workflowCreateChatInput}
                  onChange={(event) =>
                    setWorkflowCreateChatInput(event.target.value)
                  }
                  rows={4}
                  className="h-28 w-full resize-none overflow-y-auto rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none"
                  placeholder="Describe the workflow you want codex-deck-flow to create"
                />
              )}
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  if (workflowActionBusy) {
                    void handleAbortWorkflowCreateChat();
                    return;
                  }
                  closeWorkflowCreateModal({ resetFields: true });
                }}
                className={`h-8 rounded border px-3 text-xs transition-colors ${
                  workflowActionBusy
                    ? "border-red-600/70 bg-red-700/25 text-red-100 hover:bg-red-700/35"
                    : "border-zinc-700 bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700/80"
                }`}
              >
                {workflowActionBusy ? "Abort" : "Cancel"}
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleSendWorkflowCreateChatMessage();
                }}
                disabled={workflowActionBusy || !workflowCreateChatInput.trim()}
                className="h-8 rounded border border-cyan-600/70 bg-cyan-600/20 px-3 text-xs text-cyan-100 transition-colors hover:bg-cyan-600/30 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {workflowActionBusy && workflowCreateMode === "chat"
                  ? "Sending..."
                  : "Send"}
              </button>
            </div>
            <LatestSessionMessageBox
              message={workflowCreateChatPreviewMessage}
              sessionId={workflowCreateChatSessionId}
              emptyText={
                workflowCreateChatPendingTurnId
                  ? "Waiting for codex-deck-flow reply..."
                  : workflowCreateChatSessionId
                    ? "No assistant reply matched the current workflow-creation turn yet."
                    : "No session messages yet."
              }
              onFilePathLinkClick={handleFilePathLinkClick}
            />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <div className="grid gap-3 md:grid-cols-2">
                {workflowCreateImportedDraft ? (
                  <div className="rounded-lg border border-cyan-700/40 bg-cyan-950/20 px-3 py-2 text-xs leading-relaxed text-cyan-100 md:col-span-2">
                    This workflow draft already exists at{" "}
                    {workflowCreateImportedDraft.workflowPath}. The fields below
                    are read-only for review. Create Workflow will bind the chat
                    session and approve the existing draft instead of creating
                    another workflow file.
                  </div>
                ) : null}
                <label className="space-y-1 text-xs text-zinc-400 md:col-span-2">
                  <span>Title</span>
                  <input
                    value={workflowCreateTitle}
                    onChange={(event) =>
                      setWorkflowCreateTitle(event.target.value)
                    }
                    disabled={!!workflowCreateImportedDraft}
                    className="w-full rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                    placeholder="Workflow title"
                  />
                </label>
                <label className="space-y-1 text-xs text-zinc-400 md:col-span-2">
                  <span>Request</span>
                  <textarea
                    value={workflowCreateRequest}
                    onChange={(event) =>
                      setWorkflowCreateRequest(event.target.value)
                    }
                    rows={5}
                    disabled={!!workflowCreateImportedDraft}
                    className="h-40 w-full resize-none overflow-y-auto rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                    placeholder="Describe the workflow goal"
                  />
                </label>
                <label className="space-y-1 text-xs text-zinc-400">
                  <span>Workflow ID</span>
                  <input
                    value={workflowCreateId}
                    onChange={(event) =>
                      setWorkflowCreateId(event.target.value)
                    }
                    disabled={!!workflowCreateImportedDraft}
                    className="w-full rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                    placeholder="Optional"
                  />
                </label>
                <label className="space-y-1 text-xs text-zinc-400">
                  <span>Target branch</span>
                  <input
                    value={workflowCreateTargetBranch}
                    onChange={(event) =>
                      setWorkflowCreateTargetBranch(event.target.value)
                    }
                    disabled={!!workflowCreateImportedDraft}
                    className="w-full rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                    placeholder="Optional; current branch by default"
                  />
                </label>
                <label className="space-y-1 text-xs text-zinc-400">
                  <span>Task count</span>
                  <input
                    value={workflowCreateTaskCount}
                    onChange={(event) =>
                      setWorkflowCreateTaskCount(event.target.value)
                    }
                    disabled={!!workflowCreateImportedDraft}
                    className="w-full rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                    placeholder="1"
                  />
                </label>
                <label className="space-y-1 text-xs text-zinc-400">
                  <span>Max parallel</span>
                  <input
                    value={workflowCreateMaxParallel}
                    onChange={(event) =>
                      setWorkflowCreateMaxParallel(event.target.value)
                    }
                    disabled={!!workflowCreateImportedDraft}
                    className="w-full rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 text-sm text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                    placeholder="1"
                  />
                </label>
                <label className="space-y-1 text-xs text-zinc-400 md:col-span-2">
                  <span>Authored tasks JSON</span>
                  <textarea
                    value={workflowCreateTasksJson}
                    onChange={(event) =>
                      setWorkflowCreateTasksJson(event.target.value)
                    }
                    rows={8}
                    disabled={!!workflowCreateImportedDraft}
                    className="h-52 w-full resize-none overflow-y-auto rounded border border-zinc-700 bg-zinc-950/70 px-3 py-2 font-mono text-xs text-zinc-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                    placeholder="Optional JSON array of tasks"
                  />
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-zinc-300 md:col-span-2">
                  <input
                    type="checkbox"
                    checked={workflowCreateSequential}
                    onChange={(event) =>
                      setWorkflowCreateSequential(event.target.checked)
                    }
                    disabled={!!workflowCreateImportedDraft}
                    className="h-4 w-4 rounded border-zinc-700 bg-zinc-950 disabled:cursor-not-allowed disabled:opacity-60"
                  />
                  Create default tasks as a sequential dependency chain
                </label>
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-zinc-800 px-4 py-3">
              <button
                type="button"
                onClick={() => closeWorkflowCreateModal({ resetFields: true })}
                disabled={workflowActionBusy}
                className={`h-8 rounded border px-3 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  workflowCreateImportedDraft
                    ? "border-red-600/70 bg-red-700/25 text-red-100 hover:bg-red-700/35"
                    : "border-zinc-700 bg-zinc-800/80 text-zinc-200 hover:bg-zinc-700/80"
                }`}
              >
                {workflowCreateImportedDraft ? "Abort" : "Cancel"}
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleCreateWorkflow();
                }}
                disabled={workflowActionBusy}
                className="h-8 rounded border border-cyan-600/70 bg-cyan-600/20 px-3 text-xs text-cyan-100 transition-colors hover:bg-cyan-600/30 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {workflowActionBusy ? "Creating..." : "Create workflow"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
