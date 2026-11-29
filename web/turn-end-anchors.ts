import type { ConversationMessage } from "@codex-deck/api";
import { isVisibleConversationMessage } from "../api/conversation-pagination";

export interface TurnEndAnchor {
  turnId: string;
  status: "completed" | "interrupted";
}

/**
 * The last visible message of every turn that ended, with that turn: the
 * `session.turn-end` slot renders after it. A completed turn ends at its
 * `task_complete`; an interrupted one at its (visible) `turn_aborted`.
 */
export function getTurnEndAnchors(
  messages: readonly ConversationMessage[],
): Map<ConversationMessage, TurnEndAnchor> {
  const anchors = new Map<ConversationMessage, TurnEndAnchor>();
  let lastMessage: ConversationMessage | undefined;
  const sameTurn = (end: ConversationMessage, last: ConversationMessage) =>
    !end.turnId || !last.turnId || end.turnId === last.turnId;
  for (const message of messages) {
    if (message.type === "task_complete" || message.type === "turn_aborted") {
      const interrupted = message.type === "turn_aborted";
      const anchor =
        interrupted && isVisibleConversationMessage(message)
          ? message
          : lastMessage && sameTurn(message, lastMessage)
            ? lastMessage
            : undefined;
      const turnId = message.turnId || lastMessage?.turnId;
      if (anchor && turnId)
        anchors.set(anchor, {
          turnId,
          status: interrupted ? "interrupted" : "completed",
        });
      lastMessage = undefined;
    } else if (message.type === "task_started" || message.type === "user") {
      lastMessage = undefined;
    } else if (isVisibleConversationMessage(message)) {
      lastMessage = message;
    }
  }
  return anchors;
}
