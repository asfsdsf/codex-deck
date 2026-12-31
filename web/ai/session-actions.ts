import type { ComponentProps } from "react";
import type { AiSessionView } from "../../plugin-sdk";
import {
  agentPendingMessages,
  imageOf,
} from "../../builtin-plugins/agents/controls";
import { callAgents } from "../../builtin-plugins/agents/store";
import {
  addCodexThreadQueueMessage,
  deleteCodexThreadQueueMessage,
  interruptCodexThread,
  moveCodexThreadQueueMessage,
  sendCodexMessage,
  startCodexThreadQueueMessage,
  updateCodexThreadQueueMessage,
} from "../api";
import {
  codexMessageInput,
  waitForInterruptedTurn,
} from "../codex-composer-input";
import type { MessageComposerSubmitPayload } from "../components/message-composer";
import type SessionView from "../components/session-view";
import { newIdempotencyKey } from "../codex-projects-view";
import {
  mergeSharedQueueIntoPending,
  sharedQueueItemIdFromPendingId,
} from "../shared-message-queue";
import { isNonSteerableTurnError } from "../running-turn-send";
import type { AssistantStore } from "./assistant-store";

export type SendAction = "send" | "queue" | "interrupt";

async function interrupt(view: AiSessionView) {
  await interruptCodexThread(view.session, view.homeId);
  await waitForInterruptedTurn(view.session, view.homeId);
}

/** Normal turns, including the first preset, go through ai.send. Active
 * turns use the same steer and shared queues as the full conversation. */
export async function handleRunningTurn(
  view: AiSessionView,
  message: MessageComposerSubmitPayload,
  action: SendAction,
) {
  const { session, homeId } = view;
  if (view.kind === "agent") {
    const { queued } = await callAgents<{ queued: string | null }>(
      action === "send" ? "steer" : "prompt",
      {
        key: session,
        text: message.text,
        images: message.images.map(imageOf).filter((image) => image !== null),
      },
    );
    if (action === "interrupt" && queued)
      await callAgents("sendQueuedNow", { key: session, id: queued });
    return true;
  }
  if (view.kind !== "codex") throw new Error("Wait for the current reply.");
  if (action === "interrupt") {
    await interrupt(view);
    return false;
  }
  const input = codexMessageInput(message.text.trim(), message.images);
  if (action === "send") {
    try {
      await sendCodexMessage(
        session,
        {
          input,
          steerActiveTurn: true,
          expectedTurnId: view.activeTurnId || undefined,
        },
        homeId,
      );
      return true;
    } catch (error) {
      if (!(error instanceof Error && isNonSteerableTurnError(error.message)))
        throw error;
    }
  }
  if (input.some((item) => item.type === "audio"))
    throw new Error("Audio cannot be queued. Send it after this turn.");
  const result = await addCodexThreadQueueMessage(
    session,
    input,
    newIdempotencyKey(),
    homeId,
  );
  if (!result.supported)
    throw new Error("This Codex home does not support shared queues.");
  return true;
}

export function pendingMessages(
  view: AiSessionView | null | undefined,
  outgoing: MessageComposerSubmitPayload | null,
) {
  const pending =
    view?.kind === "agent"
      ? agentPendingMessages(view.agentComposer?.queue)
      : mergeSharedQueueIntoPending([], view?.codexQueue?.items ?? []);
  if (outgoing)
    pending.unshift({ ...outgoing, pendingId: "outgoing", status: "sending" });
  return pending;
}

export function sessionActions(
  view: AiSessionView,
  mutate: (work: () => Promise<void>) => Promise<boolean>,
  refresh: () => void,
  assistant: AssistantStore,
): Partial<ComponentProps<typeof SessionView>> {
  const { session: key, homeId, kind } = view;
  if (kind === "chat") return {};
  if (kind === "agent")
    return {
      suppliedApprovalRequests: view.agentComposer?.permissions,
      onRespondSuppliedApproval: async (request, response) => {
        if (!response.decisionId)
          throw new Error("Choose one of the offered answers.");
        try {
          await callAgents("respondPermission", {
            key,
            requestId: request.requestId,
            optionId: response.decisionId,
          });
        } finally {
          refresh();
        }
      },
      onForceSendPendingUserMessage: (_, id) =>
        mutate(() => callAgents<void>("sendQueuedNow", { key, id })),
      onCancelPendingUserMessage: (_, id) =>
        void mutate(() => callAgents<void>("cancelQueued", { key, id })),
      onEditPendingUserMessage: (_, id, text) =>
        mutate(() => callAgents<void>("editQueued", { key, id, text })),
      onMovePendingUserMessage: (_, id, direction) =>
        void mutate(() =>
          callAgents<void>("moveQueued", { key, id, direction }),
        ),
    };
  const queueAction = (
    pendingId: string,
    action: (id: string) => Promise<unknown>,
  ) =>
    mutate(async () => {
      const id = sharedQueueItemIdFromPendingId(pendingId);
      if (!id || !view.codexQueue?.items.some((item) => item.id === id))
        throw new Error("This queued message has changed.");
      await action(id);
    });
  return {
    onAnswerAsyncQuestion: (_, text) =>
      mutate(() =>
        assistant.sendAnswer(view, text, () =>
          sendCodexMessage(
            key,
            {
              text,
              steerActiveTurn: true,
              expectedTurnId: view.activeTurnId || undefined,
            },
            homeId,
          ),
        ),
      ),
    onForceSendPendingUserMessage: (_, pending) =>
      queueAction(pending, async (id) => {
        if (view.running) await interrupt(view);
        await startCodexThreadQueueMessage(key, id, homeId);
      }),
    onCancelPendingUserMessage: (_, pending) =>
      void queueAction(pending, (id) =>
        deleteCodexThreadQueueMessage(key, id, homeId),
      ),
    onEditPendingUserMessage: (_, pending, text) =>
      queueAction(pending, (id) =>
        updateCodexThreadQueueMessage(key, id, text, homeId),
      ),
    onMovePendingUserMessage: (_, pending, direction) =>
      void queueAction(pending, (id) =>
        moveCodexThreadQueueMessage(key, id, direction, homeId),
      ),
  };
}
