import type { ConversationMessage } from "./storage";
import type { LlmTurn } from "./llm-types";

/** Providers receive pasted files only, never a URL for them to fetch. */
export function isChatImage(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[a-z0-9+/]+=*$/i.test(
      value,
    )
  );
}

/** The same native blocks for a provider conversation in either workspace. */
export function llmConversationMessages(
  id: string,
  turns: readonly LlmTurn[],
  turnId?: (index: number) => string,
) {
  const result: ConversationMessage[] = [];
  for (const [index, turn] of turns.entries()) {
    const metadata = {
      sessionId: id,
      turnId: turnId?.(index) ?? turn.requestId,
      timestamp: new Date(turn.startedAt).toISOString(),
    };
    result.push({
      ...metadata,
      type: "user",
      uuid: turn.requestId + "-user",
      message: {
        role: "user",
        content: turn.images?.length
          ? [
              ...(turn.user
                ? [{ type: "text" as const, text: turn.user }]
                : []),
              ...turn.images.map((image_url) => ({
                type: "image" as const,
                image_url,
              })),
            ]
          : turn.user,
      },
    });
    if (turn.thinking)
      result.push({
        ...metadata,
        type: "reasoning",
        uuid: turn.requestId + "-thinking",
        message: {
          role: "assistant",
          model: turn.model,
          reasoningEffort: turn.reasoningEffort,
          content: [{ type: "reasoning", text: turn.thinking }],
        },
      });
    if (turn.assistant || turn.error)
      result.push({
        ...metadata,
        type: turn.error ? "system_error" : "assistant",
        uuid: turn.requestId + "-reply",
        message: {
          role: "assistant",
          content: turn.assistant ?? turn.error!,
          phase: "final_answer",
          model: turn.model,
          reasoningEffort: turn.reasoningEffort,
        },
      });
  }
  return result;
}
