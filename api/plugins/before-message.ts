/**
 * Before-message checks: the "session/before-message" transform chain runs
 * when the user sends a message to an idle Codex session, so a plugin can
 * have the session compacted before the message goes out.
 *
 * The chain only advises. Errors, timeouts and malformed answers send the
 * message as it is, and only `compactFirst` and `reason` are read back.
 */
import type { PluginHost } from "./host";
import type { MessageSendPlan } from "./types";

export const BEFORE_MESSAGE_EVENT = "session/before-message";
/** The whole chain answers within this time, or the message goes as it is. */
export const BEFORE_MESSAGE_TIMEOUT_MS = 10_000;
const MAX_REASON_LENGTH = 500;

export interface BeforeMessageDecision {
  reason: string | null;
  /** Plugins whose listener returned a plan, in run order. */
  pluginIds: string[];
}

/** Whether any plugin listens; the send route skips the chain otherwise. */
export function hasBeforeMessageListeners(host: PluginHost): boolean {
  return host.bus.chain(BEFORE_MESSAGE_EVENT, "transform").length > 0;
}

/**
 * Run the chain for a message; returns a decision when a plugin asked to
 * compact first, and null to send the message normally.
 */
export async function planMessageSend(
  host: PluginHost,
  message: { threadId: string; text: string; imageCount: number },
  options: { timeoutMs?: number } = {},
): Promise<BeforeMessageDecision | null> {
  if (!hasBeforeMessageListeners(host)) return null;
  const plan: MessageSendPlan = {
    threadId: message.threadId,
    text: message.text,
    imageCount: message.imageCount,
    compactFirst: false,
    reason: null,
  };
  try {
    const { value, applied } = await host.bus.transform(
      BEFORE_MESSAGE_EVENT,
      plan,
      {
        signal: AbortSignal.timeout(
          options.timeoutMs ?? BEFORE_MESSAGE_TIMEOUT_MS,
        ),
      },
    );
    const result = value as Partial<MessageSendPlan> | null;
    if (!result || typeof result !== "object" || result.compactFirst !== true)
      return null;
    const reason =
      typeof result.reason === "string" && result.reason.trim()
        ? result.reason.trim().slice(0, MAX_REASON_LENGTH)
        : null;
    return { reason, pluginIds: applied };
  } catch {
    return null;
  }
}
